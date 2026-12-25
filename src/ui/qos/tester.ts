// The packet test of the QoS policy analyzer: which class a packet lands in, policy by policy.

import type { Try } from '../../lib/config-box';
import { make, makeButton } from '../../lib/dom';
import type { PolicyMap, QosConfig } from '../../lib/qos/cisco';
import { type Classification, type QosPacket, classify } from '../../lib/qos/classify';
import type { QosTry } from '../../lib/qos/examples';
import { decisionWords, unlessWords } from '../../lib/qos/words';
import { HANDED, type TypedPacket, labelled, packetForm, selectField, toPacket, trySuggestions, usesIcmp, usesPorts } from '../packet-test';
import { type Layout, linkTo } from './report';

type Inputs = ReturnType<typeof packetForm>['inputs'];

// What cannot be read of what is typed, with the fields it is about.
function problemsOf(typed: TypedPacket, inputs: Inputs): { words: string; fields: HTMLElement[] }[] {
	const { src, dst, protocol } = typed;
	const problems: { words: string; fields: HTMLElement[] }[] = [];
	const check = (wrong: boolean, words: string, ...fields: HTMLElement[]) => {
		if (wrong) problems.push({ words, fields });
	};
	check(!src, 'the source must be an IPv4 or IPv6 address', inputs.src);
	check(!dst, 'the destination must be an IPv4 or IPv6 address', inputs.dst);
	check(!!src && !!dst && src.family !== dst.family, 'the source and destination must be of one family', inputs.src, inputs.dst);
	check(protocol === null, 'the protocol number must be 0 to 255', inputs.number);
	const v4 = src?.family === 4;
	check(!!src && usesIcmp(typed) && protocol !== (v4 ? 1 : 58), v4 ? 'an IPv4 packet carries ICMP' : 'an IPv6 packet carries ICMPv6', inputs.protocol);
	if (usesPorts(typed)) {
		check(typed.sport === null, 'the source port must be 0 to 65535', inputs.sport);
		check(typed.dport === null, 'the destination port must be 0 to 65535', inputs.dport);
	}
	if (usesIcmp(typed)) {
		check(typed.icmpType === null, 'the ICMP type must be 0 to 255', inputs.icmpType);
		check(typed.icmpCode === null, 'the ICMP code must be 0 to 255', inputs.icmpCode);
	}
	check(typed.dscp === null, 'the DSCP must be 0 to 63 or a name such as ef, or left empty', inputs.dscp);
	return problems;
}

// Marks the class the packet lands in, in every policy it passes; none without a result.
function mark(layout: Layout, result?: Classification) {
	for (const row of [...layout.rows.values()].flat()) {
		row.classList.remove('current');
		row.querySelector('.tested')?.remove();
	}
	for (let r = result; r; r = r.child) {
		const row = layout.rows.get(r.policy.name)?.[r.decided];
		if (!row) continue;
		row.classList.add('current');
		row.querySelector('td.class .name')?.after(make('span', 'tested', ' tested'));
	}
}

// The class name in the answer leads to its row.
function classLink(id: string, name: string, sure: boolean) {
	const a = linkTo(name, id, `badge long ${sure ? 'ok' : ''}`);
	a.addEventListener('click', (event) => {
		event.preventDefault();
		const row = document.getElementById(id);
		row?.scrollIntoView({ block: 'center' });
		row?.focus({ preventScroll: true });
	});
	return a;
}

// The class the packet lands in at each level, why, and what its lines do. `tryCos`: for an answer
// that turns on the CoS while none is given, sets one.
function answer(result: Classification, layout: Layout, tryCos: ((value: string) => void) | null): HTMLElement[] {
	const levels: Classification[] = [];
	for (let r: Classification | undefined = result; r; r = r.child) levels.push(r);
	return decisionWords(result).flatMap((words, i) => {
		if (!words.className) return [make('p', 'hint error', `Then ${words.policy}: ${words.why}`)];
		const sure = !words.maybeClasses.length;
		const cosButton = (value: string) => makeButton('link-btn', value, () => tryCos?.(value));
		return [
			// An answer an earlier class might change leads with that, never with a sure-looking class.
			make(
				'p',
				'answer',
				i > 0 && make('span', 'muted', `Then in ${words.policy}: `),
				classLink(layout.row(words.policy, levels[i].decided), words.className, sure),
				sure ? ' ' : ` ${unlessWords(words.maybeClasses)}. `,
				make('span', sure ? '' : 'muted', words.why),
			),
			...words.maybe.map((m) => make('p', 'maybe', m)),
			...(words.needsCos && tryCos ? [make('p', 'cos-tries', 'Set the CoS: ', cosButton('untagged'), ' or ', cosButton('0'))] : []),
			...(words.does.length ? [make('p', 'does', make('span', 'muted', 'What it does: '), `${words.does.join('; ')}.`)] : []),
			...(words.note ? [make('p', 'muted', words.note)] : []),
		];
	});
}

// One packet test for the whole paste: it starts at the policy chosen (the outermost one at
// first) and goes on through each child policy, marking the class it lands in at every level.
export function packetTester(config: QosConfig, order: PolicyMap[], layout: Layout, tries: QosTry[]) {
	const id = (field: string) => `test-${field}`;
	const policy = selectField(id('policy'), order.map((p) => [p.name, p.name]));
	const form = packetForm({
		id,
		protocols: [['6', 'TCP'], ['17', 'UDP'], ['1', 'ICMP'], ['58', 'ICMPv6']],
		src: '203.0.113.5',
		dst: '192.0.2.10',
		icmpType: '8',
		dscp: '0',
	});
	const cos = selectField(id('cos'), [['', 'Not given'], ['untagged', 'Untagged'], ...Array.from({ length: 8 }, (_, n): [string, string] => [String(n), String(n)])]);
	const out = make('div', 'test-result');
	out.id = id('result');
	out.setAttribute('role', 'status');
	const inputs = [policy, cos, ...Object.values(form.inputs)];
	for (const input of inputs) input.setAttribute('aria-describedby', out.id);

	function update() {
		const typed = form.read();
		const problems = problemsOf(typed, form.inputs);
		const wrong = new Set(problems.flatMap((p) => p.fields));
		for (const input of inputs) input.setAttribute('aria-invalid', String(wrong.has(input)));
		if (problems.length) {
			mark(layout);
			out.replaceChildren(make('p', 'hint error', `Check the packet: ${problems.map((p) => p.words).join('; ')}.`));
			return;
		}
		const packet: QosPacket = toPacket(typed, typed.src!.family);
		if (cos.value) packet.cos = cos.value === 'untagged' ? 'untagged' : Number(cos.value);
		const result = classify(config, policy.value, packet);
		mark(layout, result);
		const tryCos = (value: string) => {
			cos.value = value;
			update();
		};
		out.replaceChildren(...answer(result, layout, cos.value ? null : tryCos));
	}

	form.onChange(update);
	for (const select of [policy, cos]) select.addEventListener('change', update);

	const reset = makeButton('link-btn', 'Start again with the default packet', () => {
		policy.value = order[0].name;
		form.reset();
		cos.value = '';
		update();
	});
	const packetTries = tries.map(
		(t): Try => ({
			label: t.description,
			run: () => {
				if (config.policyMaps.has(t.policy)) policy.value = t.policy;
				form.fill(t.packet);
				cos.value = t.packet.cos === undefined ? '' : String(t.packet.cos);
				update();
			},
		}),
	);
	update();
	packetTries.find((t) => t.label === HANDED)?.run();

	const heading = make('h2', '', 'Test a packet');
	heading.id = 'test';
	return make(
		'section',
		'tester',
		make('div', 'tester-head', heading, reset),
		trySuggestions(packetTries),
		make('div', 'fields', labelled('Policy-map', policy), form.fields.protocol, form.fields.src, form.fields.dst),
		...form.rows,
		make('div', 'fields', form.fields.dscp, labelled('CoS', cos)),
		out,
	);
}
