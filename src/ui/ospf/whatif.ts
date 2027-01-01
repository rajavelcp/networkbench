// "What if" on the OSPF page: links and routers taken away and costs changed, what each change
// does to the routes, and the sweep that tries every single failure.

import { $, focusableTable, make, makeButton } from '../../lib/dom';
import { sweeper } from '../../lib/ospf/client';
import { type ParsedAny, sweepRequest, sweepViewAny } from '../../lib/ospf/versions';
import type { OspfView } from '../../lib/ospf/view';
import { type Change, changeKey } from '../../lib/ospf/whatif';
import { resultOf } from '../../lib/worker-client';
import { rowHead } from './result';

// Fills a select, keeping what was chosen while it is still there. `value`: what to choose, or null
// to leave that to the visitor.
export function fillSelect(select: HTMLSelectElement, items: { value: string; label: string }[], value: string | null) {
	const same = select.options.length === items.length && items.every((it, i) => select.options[i].value === it.value && select.options[i].text === it.label);
	const was = select.value;
	if (!same) select.replaceChildren(...items.map((it) => new Option(it.label, it.value)));
	if (value !== null) select.value = value;
	else if (items.some((it) => it.value === was)) select.value = was;
}

type WhatIf = NonNullable<OspfView['whatIf']>;

function impactList(w: WhatIf): Node[] {
	const tone = w.impacts.some((i) => i.kind === 'unreachable') ? 'bad' : w.impacts.length ? 'warn' : 'ok';
	const rows = w.impacts.map((i) => make('tr', i.kind, rowHead(i.prefix, 'mono'), make('td', 'what', i.what), make('td', 'mono', i.before), make('td', 'mono', i.after)));
	return [make('p', `note ${tone}`, w.summary ?? ''), ...(rows.length ? [focusableTable('What changes', 'impacts', ['Prefix', 'What changes', 'Before', 'After'], rows)] : [])];
}

// `setChanges` replaces the changes and draws the page again.
export function whatIfPanel(setChanges: (update: (changes: Change[]) => Change[]) => void) {
	const panel = $('#whatif');
	const failSelect = $<HTMLSelectElement>('#fail');
	const failButton = $<HTMLButtonElement>('#fail-btn');
	const costSelect = $<HTMLSelectElement>('#cost-end');
	const costInput = $<HTMLInputElement>('#cost-value');
	const costButton = $<HTMLButtonElement>('#cost-btn');
	const changesBox = $('#changes');
	const impactsBox = $('#impacts');

	// A later change to the same thing replaces the earlier one.
	const apply = (change: Change) => setChanges((changes) => [...changes.filter((c) => changeKey(c) !== changeKey(change)), change]);
	const currentCost = () => /\(now (\d+)\)$/.exec(costSelect.selectedOptions[0]?.text ?? '')?.[1] ?? '';

	failButton.addEventListener('click', () => {
		if (failSelect.value) apply(JSON.parse(failSelect.value) as Change);
	});
	costSelect.addEventListener('change', () => {
		costInput.value = currentCost();
		costInput.removeAttribute('aria-invalid');
	});
	function setCost() {
		const text = costInput.value.trim();
		const metric = Number(text);
		const ok = /^\d+$/.test(text) && metric >= 1 && metric <= 65535;
		costInput.setAttribute('aria-invalid', String(!ok));
		if (!ok) costInput.focus();
		// The value is the end of the link: { from, to } and, for OSPFv3, its interface.
		else if (costSelect.value) apply({ kind: 'cost', ...(JSON.parse(costSelect.value) as { from: string; to: string; iface?: number }), metric });
	}
	costButton.addEventListener('click', setCost);
	costInput.addEventListener('keydown', (event) => {
		if (event.key === 'Enter') setCost();
	});

	function changeList(w: WhatIf): Node[] {
		const items = w.changes.map((c, i) => {
			const undo = makeButton('link-btn', 'Undo', () => {
				setChanges((changes) => changes.filter((other) => changeKey(other) !== c.key));
				// The focus goes to the change that took its place, or the first, or back to the form.
				const left = changesBox.querySelectorAll<HTMLButtonElement>('.changes button');
				(left[i] ?? left[0] ?? failSelect).focus();
			});
			undo.setAttribute('aria-label', `Undo: ${c.label}`);
			return make('li', '', make('span', '', c.label), undo);
		});
		const undoAll = makeButton('link-btn', 'Undo all', () => {
			setChanges(() => []);
			failSelect.focus();
		});
		return [make('h3', '', 'Changes'), make('ul', 'changes', ...items), ...(items.length > 1 ? [undoAll] : [])];
	}

	return {
		draw(w: OspfView['whatIf']) {
			panel.hidden = !w;
			if (!w) return;
			fillSelect(failSelect, w.fail, null);
			failSelect.disabled = failButton.disabled = !w.fail.length;
			const picked = costSelect.value;
			fillSelect(costSelect, w.costs, null);
			if (costSelect.value !== picked || !costInput.value) costInput.value = currentCost();
			costSelect.disabled = costInput.disabled = costButton.disabled = !w.costs.length;
			changesBox.replaceChildren(...(w.changes.length ? changeList(w) : []));
			impactsBox.replaceChildren(...(w.changes.length ? impactList(w) : []));
		},
		hide: () => (panel.hidden = true),
		// Shows one failure alone, chosen in the sweep's results.
		show(change: Change) {
			setChanges(() => [change]);
			panel.scrollIntoView({ block: 'start' });
			failSelect.focus({ preventScroll: true });
		},
	};
}

const ipNumber = (text: string) => text.split('.').reduce((n, part) => n * 256n + BigInt(part || 0), 0n);

// The sweep belongs to one area as pasted and one router; any of them changing clears it.
// `subject`: what to sweep now, or null when there is nothing to.
export function sweepPanel(subject: () => { parsed: ParsedAny; area: string; root: string } | null, show: (change: Change) => void) {
	const button = $<HTMLButtonElement>('#sweep-btn');
	const out = $('#sweep-out');
	const sweeps = sweeper();
	// Which run's answer is still wanted.
	let wanted: object | null = null;

	button.addEventListener('click', async () => {
		const asked = subject();
		if (!asked) return;
		const { parsed } = asked;
		const area = BigInt(asked.area);
		wanted = asked;
		button.disabled = true;
		out.replaceChildren(make('p', 'muted', 'Trying every single failure…'));
		const outcome = resultOf(await sweeps.run(sweepRequest(parsed, area, ipNumber(asked.root))), 'sweep', {
			timeout: 'The sweep took too long and was stopped. The area may be too large to try every failure in the browser.',
			failed: 'The sweep stopped unexpectedly.',
		});
		if (wanted !== asked || outcome === undefined) return;
		button.disabled = false;
		if (typeof outcome === 'string') {
			out.replaceChildren(make('p', 'note bad', outcome));
			return;
		}
		const view = sweepViewAny(parsed, outcome.sweep, area);
		if (!view) return;
		const rows = view.rows.map((r) => {
			const showIt = makeButton('link-btn', 'Show', () => show(JSON.parse(r.value) as Change));
			showIt.setAttribute('aria-label', `Show ${r.label} taken away`);
			const count = (n: number) => make('td', n ? 'num' : 'num zero', String(n));
			return make('tr', r.unreachable ? 'cut' : '', rowHead(r.label), count(r.unreachable), count(r.costUp), count(r.fewer), make('td', '', showIt));
		});
		const counted = [outcome.sweep.incomplete ? 'Not reached' : 'Unreachable', 'Cost more', 'Fewer paths'].map((text) => make('th', 'num', text));
		out.replaceChildren(
			make('p', `note ${view.rows.some((r) => r.unreachable) ? 'bad' : 'ok'}`, view.summary),
			...(rows.length
				? [
						focusableTable('Every single failure', 'sweep', ['Failure', ...counted, make('th', '', make('span', 'sr-only', 'Show it alone'))], rows),
						make('p', 'hint', 'Show replaces the changes above with that failure alone. A failure’s own subnets and its router’s own routes are not counted.'),
					]
				: []),
		);
	});

	return {
		clear() {
			wanted = null;
			out.replaceChildren();
			button.disabled = false;
		},
	};
}
