// The tests under each list of the ACL analyzer: a packet against an access list, a route against
// a prefix-list, and the line that decides it, marked in the table.

import { emptyPrefixList, pendingConditions, testPacket, testRoute } from '../../lib/acl/analyze';
import type { Acl, FilterList, PrefixList } from '../../lib/acl/cisco';
import type { SampleTry } from '../../lib/acl/examples';
import { EMPTY_LIST, seqList } from '../../lib/acl/words';
import type { Try } from '../../lib/config-box';
import { make } from '../../lib/dom';
import { formatAddress, parseAddress } from '../../lib/ip';
import { HANDED, type TypedPacket, packetForm, textField, toPacket, trySuggestions, usesIcmp, usesPorts } from '../packet-test';
import { shortText } from './words';

// What decides, in words. `rows`: the list's rows in the table; the line is marked there when
// `highlight` is set.
function verdict(list: FilterList, decided: number | null, rows: HTMLElement[], highlight: boolean) {
	unmark(rows);
	if (list.kind === 'prefix-list' && emptyPrefixList(list)) return make('p', '', make('span', 'badge ok', 'permit'), ' The list has no line the router accepts, and an empty prefix-list permits every route.');
	if (decided === null) return make('p', '', make('span', 'badge bad', 'deny'), ' No line matches, so the implicit deny at the end applies.');
	if (highlight) rows[decided]?.classList.add('current');
	const entry = list.entries[decided];
	const implicit = 'implicit' in entry && entry.implicit;
	if (implicit && entry.empty) return make('p', '', make('span', 'badge ok', 'permit'), ` ${EMPTY_LIST}`);
	return make(
		'p',
		'',
		make('span', `badge ${entry.action === 'permit' ? 'ok' : 'bad'}`, entry.action),
		implicit ? ` By the line the router adds at the end: ${entry.text}` : ` By seq ${entry.seq}: `,
		implicit ? null : make('code', '', shortText(list, entry)),
	);
}

function unmark(rows: HTMLElement[]) {
	for (const row of rows) row.classList.remove('current');
}

const notAnalyzed = (list: FilterList, unknown: number[]) =>
	unknown.length > 0 && make('p', 'muted', `${seqList(list, unknown)} ${unknown.length === 1 ? 'was' : 'were'} not analyzed and might match first.`);

// An id for a field of a list's test. A name can hold characters an id is better without.
const fieldId = (list: FilterList, field: string) => `${list.name}-${list.family}-${field}`.replace(/[^\w-]/g, '_');

// A tester under a list, open when the sample or the packet decoder has things to try with it.
function tester(summary: string, tries: Try[], ...content: Node[]) {
	const suggested = trySuggestions(tries);
	const details = make('details', 'tester', make('summary', '', summary), suggested, ...content);
	details.open = !!suggested;
	return details;
}

const problemsOf = (typed: TypedPacket, family: number) =>
	[
		typed.src?.family !== family && `the source must be an IPv${family} address`,
		typed.dst?.family !== family && `the destination must be an IPv${family} address`,
		typed.protocol === null && 'the protocol number must be 0 to 255',
		usesPorts(typed) && (typed.sport === null || typed.dport === null) && 'ports must be 0 to 65535',
		usesIcmp(typed) && (typed.icmpType === null || typed.icmpCode === null) && 'ICMP type and code must be 0 to 255',
		typed.dscp === null && 'the DSCP must be 0 to 63 or a name such as ef, or left empty',
	].filter((problem) => problem !== false);

export function packetTester(list: Acl, rows: HTMLElement[], tries: SampleTry[]) {
	const v6 = list.family === 6;
	const form = packetForm({
		id: (field) => fieldId(list, field),
		protocols: [['6', 'TCP'], ['17', 'UDP'], v6 ? ['58', 'ICMPv6'] : ['1', 'ICMP']],
		src: v6 ? '2001:db8:1::5' : '203.0.113.5',
		dst: v6 ? '2001:db8:100::10' : '192.0.2.10',
		icmpType: v6 ? '128' : '8',
		dscp: '',
	});
	// Only where a line matches by DSCP; left empty, the packet's DSCP is not known.
	form.fields.dscp.hidden = !list.entries.some((e) => e.dscp);
	const out = make('div', 'test-result');

	function update(highlight = true) {
		const typed = form.read();
		const problems = problemsOf(typed, list.family);
		form.inputs.dscp.setAttribute('aria-invalid', String(typed.dscp === null));
		if (problems.length) {
			unmark(rows);
			out.replaceChildren(make('p', 'hint error', `Check the packet: ${problems.join('; ')}.`));
			return;
		}
		const packet = toPacket(typed, list.family);
		const { decided, conditional, unknown } = testPacket(list, packet);
		const pending =
			conditional.length > 0 &&
			`${seqList(list, conditional)} would decide first while ${conditional.length === 1 ? 'its conditions hold' : 'their conditions hold'} (${conditional.map((i) => pendingConditions(list.entries[i], packet).join(', ')).join('; ')}).`;
		out.replaceChildren(...[verdict(list, decided, rows, highlight), pending && make('p', 'muted', pending), notAnalyzed(list, unknown)].filter((part) => part !== false));
	}

	form.onChange(() => update());
	const packetTries = tries.flatMap(({ description, packet }): Try[] =>
		packet
			? [
					{
						label: description,
						run: () => {
							form.fill(packet);
							update();
						},
					},
				]
			: [],
	);
	update(false);
	// The decoder's packet is tested at once, marking the line that decides it.
	packetTries.find((t) => t.label === HANDED)?.run();
	const { protocol, src, dst, dscp } = form.fields;
	return tester('Test a packet', packetTries, make('div', 'fields', protocol, src, dst, dscp), ...form.rows, out);
}

export function routeTester(list: PrefixList, rows: HTMLElement[], tries: SampleTry[]) {
	const { family } = list;
	const route = textField(fieldId(list, 'route'), 'Route', family === 6 ? '2001:db8:1000::/48' : '198.51.100.0/24');
	const out = make('div', 'test-result');
	function update(highlight = true) {
		const [address, length = ''] = route.el.value.trim().split('/');
		const parsed = parseAddress(address);
		const bits = family === 4 ? 32 : 128;
		if (parsed?.family !== family || !/^\d+$/.test(length) || Number(length) > bits) {
			unmark(rows);
			out.replaceChildren(make('p', 'hint error', `Enter an IPv${family} route with its length, such as ${family === 4 ? '10.1.0.0/16' : '2001:db8::/32'}.`));
			return;
		}
		const shift = BigInt(bits - Number(length));
		const network = (parsed.value >> shift) << shift;
		const { decided, unknown } = testRoute(list, network, Number(length));
		out.replaceChildren(
			...[
				verdict(list, decided, rows, highlight),
				network !== parsed.value && make('p', 'muted', `Read as ${formatAddress(network, family)}/${Number(length)}: a route has no host bits.`),
				notAnalyzed(list, unknown),
			].filter((part) => part !== false),
		);
	}
	route.el.addEventListener('input', () => update());
	const routeTries = tries.flatMap(({ description, route: text }): Try[] =>
		text
			? [
					{
						label: description,
						run: () => {
							route.el.value = text;
							update();
						},
					},
				]
			: [],
	);
	update(false);
	return tester('Test a route', routeTries, make('div', 'fields', route.field), out);
}
