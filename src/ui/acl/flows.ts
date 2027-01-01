// The answers for a list of flows, on the ACL analyzer's page: what the list does with each, and the line
// that decides it.
import type { Acl } from '../../lib/acl/cisco';
import { type FlowPart, type FlowResult, flowLineWords, flowsSummary, flowsText } from '../../lib/acl/flows';
import { copyButton, make, tableFrame } from '../../lib/dom';
import { curly } from '../../lib/quotes';

const TONE: Record<FlowResult['verdict'], string> = { permit: 'ok', deny: 'bad', partly: 'warn', 'cannot tell': 'warn', 'not read': '' };
// Traffic lines shown for each part of a flow.
const SHOWN = 4;

function lineOf(list: Acl, index: number): (string | Node)[] {
	const { by, text } = flowLineWords(list, index);
	return text ? [`${by}: `, make('code', '', text)] : [`${by}.`];
}

function partOf(list: Acl, { index, action, traffic }: FlowPart, mixed: boolean) {
	if (!mixed) return make('span', 'flow-part', ...lineOf(list, index));
	const more = traffic.length - SHOWN;
	return make(
		'span',
		'flow-part',
		make('span', `badge ${TONE[action]}`, action),
		' by ',
		...lineOf(list, index),
		...traffic.slice(0, SHOWN).map((text) => make('span', 'line-note', text)),
		more > 0 && make('span', 'line-note', `and ${more.toLocaleString('en')} more`),
	);
}

export function flowsView(list: Acl, results: FlowResult[]): Node[] {
	if (!results.length) return [];
	const rows = results.map(({ text, verdict, parts, pending, notes }) => {
		const cells: [string, HTMLElement][] = [
			['Flow', make('td', 'mono', text)],
			['Result', make('td', '', make('span', `badge ${TONE[verdict]}`, verdict))],
			[
				'Decided by',
				make(
					'td',
					'what',
					// One box, as the cell is a grid on a phone.
					make(
						'div',
						'',
						...pending.map(({ index, why }) => make('span', 'flow-part', 'Could decide first: ', ...lineOf(list, index), `. It ${why}.`)),
						pending.length > 0 && parts.length > 0 && make('span', 'flow-part', 'Otherwise:'),
						...parts.map((part) => partOf(list, part, new Set(parts.map((p) => p.action)).size > 1)),
						...notes.map((note) => make('span', 'flow-part', curly(note))),
					),
				),
			],
		];
		for (const [label, cell] of cells) cell.dataset.label = label;
		return make('tr', '', ...cells.map(([, cell]) => cell));
	});
	return [
		make('div', 'head-row', make('p', 'muted', flowsSummary(results)), copyButton(() => flowsText(list, results), 'Copy as text')),
		tableFrame('stack flow-table', ['Flow', 'Result', 'Decided by'], rows),
	];
}
