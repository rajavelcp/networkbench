// The table of the BGP best path tool: a column for each path and a row for each step, whose
// values can be changed.

import { focusableTable, make, makeButton } from '../../lib/dom';
import type { Column, EditField, Row, View } from '../../lib/bestpath/view';

export interface TableActions {
	// The rows that can be changed show inputs.
	editing: boolean;
	// A value typed for a path.
	edit: (path: string, field: EditField, text: string) => void;
	// The path asked about in "How could it win?".
	asked: string | null;
	ask: (path: string) => void;
}

const PLACEHOLDERS: Partial<Record<EditField, string>> = { med: 'not set', localPref: 'default' };

// A value cell as an input, for the rows the visitor can change.
function editor(field: EditField, path: string, value: string, label: string, edit: TableActions['edit']) {
	let input: HTMLInputElement | HTMLSelectElement;
	if (field === 'origin') {
		input = make('select', 'cell-input');
		input.append(...[['igp', 'IGP'], ['egp', 'EGP'], ['incomplete', 'incomplete']].map(([origin, text]) => Object.assign(make('option', '', text), { value: origin })));
	} else {
		input = make('input', 'cell-input mono-input');
		if (field !== 'asPath') input.inputMode = 'numeric';
		input.placeholder = PLACEHOLDERS[field] ?? '';
		input.spellcheck = false;
		input.autocomplete = 'off';
	}
	input.value = value;
	// Known by this once the table is drawn again, to give the focus back.
	input.dataset.key = `${path}:${field}`;
	input.setAttribute('aria-label', `Path ${path}, ${label}`);
	input.addEventListener('change', () => edit(path, field, input.value));
	return input;
}

const BADGE = { best: 'ok', invalid: 'bad', 'not-best': '' };
const bestClass = (c: Column) => (c.state === 'best' ? 'best' : '');

function columnHead(c: Column) {
	const badge = c.result && make('span', `badge ${BADGE[c.state]}`, c.result);
	if (badge && c.state === 'not-best') badge.title = `Loses to the best path at ${c.result}`;
	return make('th', bestClass(c), `Path ${c.id}`, make('span', 'from', c.from), badge);
}

function rowLabel(text: string) {
	const th = make('th', 'label', text);
	th.scope = 'row';
	return th;
}

const valueRow = (row: Row, columns: Column[], { editing, edit }: TableActions) =>
	make(
		'tr',
		'',
		rowLabel(row.label),
		...row.cells.map((cell, i) =>
			make(
				'td',
				[bestClass(columns[i]), cell.mark, cell.changed && 'changed'].filter(Boolean).join(' '),
				editing && row.field && cell.raw !== undefined ? editor(row.field, columns[i].id, cell.raw, row.label, edit) : cell.text,
			),
		),
	);

// "How could it win?" in a last row, next to the panel it opens below the table.
function askRow(columns: Column[], { asked, ask }: TableActions) {
	return make(
		'tr',
		'ask-row',
		rowLabel('What if'),
		...columns.map((c) => {
			if (c.state !== 'not-best') return make('td', bestClass(c));
			const shown = asked === c.id;
			const button = makeButton('btn-quiet ask', shown ? 'Shown below' : 'How could it win?', () => ask(c.id));
			button.setAttribute('aria-pressed', String(shown));
			button.setAttribute('aria-label', shown ? `Shown below: path ${c.id}` : `How could it win? Path ${c.id}`);
			return make('td', '', button);
		}),
	);
}

// Which sides of the table have more columns past the edge, for the fade there.
function markEdges(box: HTMLElement) {
	const left = box.scrollLeft > 1;
	const right = box.scrollLeft < box.scrollWidth - box.clientWidth - 1;
	box.dataset.more = left && right ? 'both' : left ? 'left' : right ? 'right' : '';
}

// Marks the edges of the table in `result` once it is on the page, and whenever its room changes.
export function watchEdges(result: HTMLElement) {
	const mark = () => {
		const box = result.querySelector<HTMLElement>('.paths-box');
		if (box) markEdges(box);
	};
	new ResizeObserver(mark).observe(result);
	return mark;
}

export function pathsTable(v: View, actions: TableActions): HTMLElement {
	const rows = v.rows.map((row) => valueRow(row, v.columns, actions));
	if (v.decision?.status === 'decided' && v.columns.some((c) => c.state === 'not-best')) rows.push(askRow(v.columns, actions));
	// Focusable, so the columns past the edge can be reached with the arrow keys.
	const box = focusableTable('The paths, one column each', 'paths', [make('th', 'label', make('span', 'sr-only', 'Attribute')), ...v.columns.map(columnHead)], rows);
	box.classList.add('paths-box');
	box.addEventListener('scroll', () => markEdges(box), { passive: true });
	return box;
}
