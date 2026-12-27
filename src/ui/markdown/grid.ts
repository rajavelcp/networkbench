// The table of the Markdown table editor as cells to type in, with the buttons for the row and
// column of the cell the visitor was last in. It keeps the place; the page keeps the text.
import { make, makeButton } from '../../lib/dom';
import type { Align } from '../../lib/markdown/cells';
import { addColumn, addRow, columnIsCode, fillCells, findTables, moveColumn, moveRow, readClipboard, removeColumn, removeRow, setAlign, setCell, type Table, toggleCode } from '../../lib/markdown/table';

// Beyond this a page of text boxes is slow; the text itself can still be edited.
const MAX_CELLS = 3000;

type Edit = (table: Table) => Table;

export interface Grid {
	element: HTMLElement;
	draw: (table: Table) => void;
	focus: (row: number, column: number) => void;
}

// `change` puts an edit in the text and gives the table back; edits with the same `key` in a row undo as one.
export function tableGrid(change: (edit: Edit, key?: string) => Table): Grid {
	let table: Table;
	let row = 0;
	let column = 0;
	const frame = make('div', 'scroll grid');
	const where = { row: make('span', 'where'), column: make('span', 'where') };
	const cells = () => [...frame.querySelectorAll<HTMLTextAreaElement>('textarea')];
	const cellAt = (r: number, c: number) => frame.querySelector<HTMLTextAreaElement>(`textarea[data-row="${r}"][data-column="${c}"]`);

	const buttons: { button: HTMLButtonElement; may: () => boolean }[] = [];
	const action = (label: string, name: string, may: () => boolean, run: () => void) => {
		// Kept in the tab order while it cannot act, so the focus is not lost under the pointer.
		const button = makeButton('btn-quiet', label, () => may() && run());
		button.setAttribute('aria-label', name);
		buttons.push({ button, may });
		return button;
	};
	const apply = (edit: Edit, to = { row, column }) => {
		({ row, column } = to);
		draw(change(edit));
	};
	const rows = () => table.rows.length;
	const columns = () => table.aligns.length;
	const align = make('select');
	align.append(...(['', 'left', 'center', 'right'] as Align[]).map((value) => new Option(value ? value[0].toUpperCase() + value.slice(1) : 'Not set', value)));
	align.addEventListener('change', () => apply(setAlign(column, align.value as Align)));
	const code = makeButton('btn-quiet', 'Code', () => apply(toggleCode(column)));
	code.setAttribute('aria-label', 'Show the column as code');

	const group = (name: string, ...parts: Node[]) => {
		const el = make('div', 'group', ...parts);
		el.setAttribute('role', 'group');
		el.setAttribute('aria-label', name);
		return el;
	};
	const tools = make(
		'div',
		'grid-tools',
		group(
			'Row',
			where.row,
			action('Add below', 'Add below this row', () => true, () => apply(addRow(row), { row: row + 1, column })),
			action('Up', 'Move the row up', () => row > 1, () => apply(moveRow(row, row - 1), { row: row - 1, column })),
			action('Down', 'Move the row down', () => row > 0 && row < rows() - 1, () => apply(moveRow(row, row + 1), { row: row + 1, column })),
			action('Delete', 'Delete the row', () => row > 0, () => apply(removeRow(row), { row: Math.min(row, rows() - 2), column })),
		),
		group(
			'Column',
			where.column,
			action('Add right', 'Add right of this column', () => true, () => apply(addColumn(column), { row, column: column + 1 })),
			action('Left', 'Move the column left', () => column > 0, () => apply(moveColumn(column, column - 1), { row, column: column - 1 })),
			action('Right', 'Move the column right', () => column < columns() - 1, () => apply(moveColumn(column, column + 1), { row, column: column + 1 })),
			action('Delete', 'Delete the column', () => columns() > 1, () => apply(removeColumn(column), { row, column: Math.min(column, columns() - 2) })),
			code,
			make('label', 'align', 'Align ', align),
		),
	);

	const place = () => {
		row = Math.min(row, rows() - 1);
		column = Math.min(column, columns() - 1);
		where.row.textContent = row ? `Row ${row}` : 'Heading';
		where.column.textContent = `Column ${column + 1}`;
		for (const { button, may } of buttons) button.setAttribute('aria-disabled', String(!may()));
		align.value = table.aligns[column];
		code.setAttribute('aria-pressed', String(columnIsCode(table, column)));
		for (const cell of cells()) {
			const box = cell.closest('td, th')!;
			box.classList.toggle('in-row', Number(cell.dataset.row) === row);
			box.classList.toggle('in-column', Number(cell.dataset.column) === column);
		}
	};
	const name = (cell: HTMLTextAreaElement) => {
		const [r, c] = [Number(cell.dataset.row), Number(cell.dataset.column)];
		cell.setAttribute('aria-label', r ? `Row ${r}, ${table.rows[0][c] || `column ${c + 1}`}` : `Heading of column ${c + 1}`);
	};

	function draw(next: Table) {
		table = next;
		const many = rows() * columns() > MAX_CELLS;
		tools.hidden = many;
		if (many) return frame.replaceChildren(make('p', 'note', 'This table is too large to edit here. Change it in the text.'));
		const line = (cellsOf: string[], r: number) =>
			make(
				'tr',
				'',
				...table.aligns.map((a, c) => {
					const box = make('textarea');
					box.rows = 1;
					box.spellcheck = false;
					box.autocomplete = 'off';
					box.value = cellsOf[c] ?? '';
					box.dataset.row = String(r);
					box.dataset.column = String(c);
					name(box);
					// The style sheet draws this text behind the box, which gives the box its size.
					const sizer = make('div', 'cell', box);
					sizer.dataset.text = box.value;
					return make(r ? 'td' : 'th', a, sizer);
				}),
			);
		const [head, ...body] = table.rows;
		const scrolled = frame.scrollLeft;
		const focused = frame.contains(document.activeElement);
		frame.replaceChildren(make('table', '', make('thead', '', line(head, 0)), make('tbody', '', ...body.map((cellsOf, i) => line(cellsOf, i + 1)))));
		frame.scrollLeft = scrolled;
		place();
		if (focused) focus(row, column);
	}

	const focus = (r: number, c: number) => cellAt(r, c)?.focus();

	frame.addEventListener('focusin', ({ target }) => {
		if (!(target instanceof HTMLTextAreaElement)) return;
		row = Number(target.dataset.row);
		column = Number(target.dataset.column);
		place();
	});
	frame.addEventListener('input', ({ target }) => {
		if (!(target instanceof HTMLTextAreaElement)) return;
		target.parentElement!.dataset.text = target.value;
		table = change(setCell(row, column, target.value), `${row} ${column}`);
		code.setAttribute('aria-pressed', String(columnIsCode(table, column)));
		if (row === 0) for (const cell of cells()) name(cell);
	});
	frame.addEventListener('keydown', (event) => {
		if (event.key !== 'Enter' || event.isComposing || !(event.target instanceof HTMLTextAreaElement)) return;
		event.preventDefault();
		if (event.shiftKey) document.execCommand('insertText', false, '<br>');
		else {
			if (row === rows() - 1) apply(addRow(row));
			focus(row + 1, column);
		}
	});
	frame.addEventListener('paste', (event) => {
		const clip = (event.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n').replace(/\n+$/, '');
		if (!/[\t\n]/.test(clip)) return;
		event.preventDefault();
		const [first] = findTables(clip);
		apply(fillCells(row, column, readClipboard(clip) ?? first?.rows ?? clip.split('\n').map((line) => [line.trim()])));
		focus(row, column);
	});

	return { element: make('div', '', tools, frame), draw, focus };
}
