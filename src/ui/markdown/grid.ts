// The table of the Markdown table editor as cells to type in, with the buttons for the row and
// column of the cell the visitor chose. It keeps the place; the page keeps the text.
import { make, makeButton } from '../../lib/dom';
import { pluralCount } from '../../lib/format';
import type { Align } from '../../lib/markdown/cells';
import { addColumn, addRow, canToggleCode, columnIsCode, fillCells, findTables, moveColumn, moveRow, overwritten, readClipboard, removeColumn, removeRow, setAlign, setCell, type Table, toggleCode } from '../../lib/markdown/table';

// Beyond this a page of text boxes is slow; the text itself can still be edited.
const MAX_CELLS = 3000;

type Edit = (table: Table) => Table;

export interface Grid {
	element: HTMLElement;
	// `row`: the row to choose in it, where a cell is chosen already.
	draw: (table: Table, row?: number) => void;
	// Chooses a cell, with its text selected so that typing replaces it.
	focus: (row: number, column: number) => void;
	// No cell is chosen any more: another table, or another text.
	leave: () => void;
}

interface Hooks {
	// Puts an edit in the text and gives the table back; edits with the same `key` in a row undo as one.
	change: (edit: Edit, key?: string) => Table;
	// What a button or a paste did, in a few words.
	said: (words: string) => void;
	// The visitor is in another row.
	moved: (row: number) => void;
}

// Whether the caret is on the first (or last) line of a box, as the box wraps its text. The words are
// laid out once more in the same place, as a text box does not say where its lines break.
function atEdge(box: HTMLTextAreaElement, last: boolean): boolean {
	const words = document.createTextNode(`${box.value}\u200b`);
	const copy = make('div', 'copy', words);
	box.parentElement!.append(copy);
	const top = (at: number) => {
		const range = document.createRange();
		range.setStart(words, at);
		range.setEnd(words, at + 1);
		return range.getBoundingClientRect().top;
	};
	const same = Math.abs(top(box.selectionStart) - top(last ? box.value.length : 0)) < 4;
	copy.remove();
	return same;
}

export function tableGrid({ change, said, moved }: Hooks): Grid {
	let table: Table;
	let row = 0;
	let column = 0;
	let chosen = false;
	// Where Tab started in this row: Enter goes back under it, as in a spreadsheet.
	let tabbedFrom: number | null = null;
	const frame = make('div', 'scroll grid');
	const where = { row: make('span', 'where'), column: make('span', 'where') };
	const cells = () => [...frame.querySelectorAll<HTMLTextAreaElement>('textarea')];
	const cellAt = (r: number, c: number) => frame.querySelector<HTMLTextAreaElement>(`textarea[data-row="${r}"][data-column="${c}"]`);
	const isCell = (target: EventTarget | null): target is HTMLTextAreaElement => target instanceof HTMLTextAreaElement;

	const rows = () => table.rows.length;
	const columns = () => table.aligns.length;

	const buttons: { button: HTMLButtonElement; may: () => boolean }[] = [];
	const action = (label: string, name: string, may: () => boolean, run: () => void) => {
		// Kept in the tab order while it cannot act, so the focus is not lost under the pointer.
		const button = makeButton('btn-quiet', label, () => chosen && may() && run());
		if (name) button.setAttribute('aria-label', name);
		buttons.push({ button, may });
		return button;
	};
	const apply = (edit: Edit, words: string, to = { row, column }) => {
		({ row, column } = to);
		draw(change(edit));
		reveal();
		moved(row);
		said(words);
	};
	const align = make('select');
	align.append(...(['', 'left', 'center', 'right'] as Align[]).map((value) => new Option(value ? value[0].toUpperCase() + value.slice(1) : 'Not set', value)));
	align.addEventListener('change', () => apply(setAlign(column, align.value as Align), `Column ${column + 1}: ${align.value ? `aligned ${align.value}` : 'no alignment'}`));
	const code = action('Code', 'Show the column as code', () => canToggleCode(table, column), () => apply(toggleCode(column), `Column ${column + 1} ${columnIsCode(table, column) ? 'no longer' : 'shown'} as code`));

	const group = (name: string, ...parts: Node[]) => {
		const el = make('div', 'group', ...parts);
		el.setAttribute('role', 'group');
		el.setAttribute('aria-label', name);
		return el;
	};
	const apart = (button: HTMLButtonElement) => {
		button.classList.add('apart');
		return button;
	};
	const tools = make(
		'div',
		'grid-tools',
		group(
			'Row',
			where.row,
			action('Add below', 'Add below this row', () => true, () => apply(addRow(row), `Row ${row + 1} added`, { row: row + 1, column })),
			action('Up', 'Move the row up', () => row > 1, () => apply(moveRow(row, row - 1), `Row ${row} moved up`, { row: row - 1, column })),
			action('Down', 'Move the row down', () => row > 0 && row < rows() - 1, () => apply(moveRow(row, row + 1), `Row ${row} moved down`, { row: row + 1, column })),
			apart(action('Delete row', '', () => row > 0, () => apply(removeRow(row), `Row ${row} deleted`, { row: Math.min(row, rows() - 2), column }))),
		),
		group(
			'Column',
			where.column,
			action('Add right', 'Add right of this column', () => true, () => apply(addColumn(column), `Column ${column + 2} added`, { row, column: column + 1 })),
			action('Left', 'Move the column left', () => column > 0, () => apply(moveColumn(column, column - 1), `Column ${column + 1} moved left`, { row, column: column - 1 })),
			action('Right', 'Move the column right', () => column < columns() - 1, () => apply(moveColumn(column, column + 1), `Column ${column + 1} moved right`, { row, column: column + 1 })),
			code,
			make('label', 'align', 'Align ', align),
			apart(action('Delete column', '', () => columns() > 1, () => apply(removeColumn(column), `Column ${column + 1} deleted`, { row, column: Math.min(column, columns() - 2) }))),
		),
	);

	const place = () => {
		row = Math.min(row, rows() - 1);
		column = Math.min(column, columns() - 1);
		where.row.textContent = !chosen ? 'Row' : row ? `Row ${row}` : 'Heading';
		where.column.textContent = chosen ? `Column ${column + 1}` : 'Column';
		for (const { button, may } of buttons) button.setAttribute('aria-disabled', String(!chosen || !may()));
		align.disabled = !chosen;
		align.value = chosen ? table.aligns[column] : '';
		code.setAttribute('aria-pressed', String(chosen && columnIsCode(table, column)));
		for (const cell of cells()) {
			const box = cell.closest('td, th')!;
			const [inRow, inColumn] = [chosen && Number(cell.dataset.row) === row, chosen && Number(cell.dataset.column) === column];
			box.classList.toggle('in-row', inRow);
			box.classList.toggle('in-column', inColumn);
			box.classList.toggle('chosen', inRow && inColumn);
		}
	};
	const name = (cell: HTMLTextAreaElement) => {
		const [r, c] = [Number(cell.dataset.row), Number(cell.dataset.column)];
		cell.setAttribute('aria-label', r ? `Row ${r}, ${table.rows[0][c] || `column ${c + 1}`}` : `Heading of column ${c + 1}`);
	};

	// Fades the right edge while there are more columns past it.
	const fade = () => frame.classList.toggle('more', frame.scrollLeft + frame.clientWidth < frame.scrollWidth - 1);
	frame.addEventListener('scroll', fade, { passive: true });
	new ResizeObserver(fade).observe(frame);

	// Scrolls the frame, and never the page, so that the whole chosen cell is in it, below the headings.
	function reveal() {
		const cell = cellAt(row, column)?.closest('td, th');
		if (!cell) return;
		const [box, edge] = [cell.getBoundingClientRect(), frame.getBoundingClientRect()];
		const top = edge.top + (row ? (frame.querySelector('thead')?.getBoundingClientRect().height ?? 0) : 0);
		const [bottom, right] = [edge.top + frame.clientHeight, edge.left + frame.clientWidth];
		if (box.top < top) frame.scrollTop -= top - box.top;
		else if (box.bottom > bottom) frame.scrollTop += Math.min(box.bottom - bottom, box.top - top);
		if (box.left < edge.left) frame.scrollLeft -= edge.left - box.left;
		else if (box.right > right) frame.scrollLeft += Math.min(box.right - right, box.left - edge.left);
	}

	function draw(next: Table, to = row) {
		table = next;
		row = to;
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
		const { scrollLeft, scrollTop } = frame;
		const focused = frame.contains(document.activeElement);
		frame.replaceChildren(make('table', '', make('thead', '', line(head, 0)), make('tbody', '', ...body.map((cellsOf, i) => line(cellsOf, i + 1)))));
		[frame.scrollLeft, frame.scrollTop] = [scrollLeft, scrollTop];
		place();
		fade();
		// Not selected: the visitor may be in the middle of its text.
		if (focused) cellAt(row, column)?.focus({ preventScroll: true });
	}

	// Set while the keyboard or a button brings the focus. A click keeps its caret, and so does a cell
	// that gets the focus back with the window.
	let arriving = false;
	const focus = (r: number, c: number) => {
		arriving = true;
		cellAt(r, c)?.focus({ preventScroll: true });
		arriving = false;
	};
	document.addEventListener(
		'keydown',
		({ key }) => {
			if (key !== 'Tab') return;
			arriving = true;
			setTimeout(() => (arriving = false));
		},
		true,
	);

	frame.addEventListener('focusin', ({ target }) => {
		if (!isCell(target)) return;
		row = Number(target.dataset.row);
		column = Number(target.dataset.column);
		chosen = true;
		if (arriving) target.select();
		place();
		// Once more after the browser's own scrolling, which leaves a cell under the headings.
		reveal();
		requestAnimationFrame(reveal);
		moved(row);
	});
	frame.addEventListener('pointerdown', () => (tabbedFrom = null));
	frame.addEventListener('input', ({ target }) => {
		if (!isCell(target)) return;
		target.parentElement!.dataset.text = target.value;
		table = change(setCell(row, column, target.value), `${row} ${column}`);
		code.setAttribute('aria-pressed', String(columnIsCode(table, column)));
		code.setAttribute('aria-disabled', String(!canToggleCode(table, column)));
		if (row === 0) for (const cell of cells()) name(cell);
	});

	// The cell an arrow key goes to: only from the edge of the text, or while all of it is selected.
	const arrowTo = (key: string, box: HTMLTextAreaElement): [number, number] | null => {
		const { selectionStart: start, selectionEnd: end, value } = box;
		const all = start === 0 && end === value.length;
		if (!all && start !== end) return null;
		switch (key) {
			case 'ArrowUp':
				return all || atEdge(box, false) ? [row - 1, column] : null;
			case 'ArrowDown':
				return all || atEdge(box, true) ? [row + 1, column] : null;
			case 'ArrowLeft':
				return all || start === 0 ? [row, column - 1] : null;
			case 'ArrowRight':
				return all || end === value.length ? [row, column + 1] : null;
		}
		return null;
	};
	frame.addEventListener('keydown', (event) => {
		const { key, target } = event;
		if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || !isCell(target)) return;
		if (key === 'Enter') {
			event.preventDefault();
			if (event.shiftKey) return void document.execCommand('insertText', false, '<br>');
			const [below, under] = [row + 1, tabbedFrom ?? column];
			tabbedFrom = null;
			if (below === rows()) apply(addRow(row), `Row ${below} added`, { row: below, column: under });
			focus(below, under);
		} else if (key === 'Tab') {
			if (!event.shiftKey) tabbedFrom ??= column;
		} else if (key === 'Escape') {
			event.preventDefault();
			tools.querySelector('button')!.focus();
		} else if (!event.shiftKey) {
			const to = arrowTo(key, target);
			if (!to || !cellAt(...to)) return;
			event.preventDefault();
			tabbedFrom = null;
			focus(...to);
		}
	});
	// And back from the buttons to the cell they work on.
	tools.addEventListener('keydown', (event) => {
		if (event.key !== 'Escape' || !chosen) return;
		event.preventDefault();
		focus(row, column);
	});
	frame.addEventListener('paste', (event) => {
		const clip = (event.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n').replace(/\n+$/, '');
		if (!/[\t\n]/.test(clip)) return;
		event.preventDefault();
		const [first] = findTables(clip);
		const pasted = readClipboard(clip) ?? first?.rows ?? clip.split('\n').map((line) => [line.trim()]);
		const lost = overwritten(table, row, column, pasted);
		const count = pluralCount(pasted.flat().length, 'cell');
		apply(fillCells(row, column, pasted), lost ? `${count} filled, over ${lost} that held other text` : `${count} filled`);
	});

	// Past the cells for the keyboard, each of which is a stop for Tab.
	const keys = make('span', 'keys', 'Tab, Enter and the arrow keys move between cells. Shift+Enter breaks a line. Esc goes to the row and column buttons and back. ');
	const hint = make('p', 'hint grid-hint', keys, 'Cells copied from Excel fill the table from the cell you paste them in.');
	hint.tabIndex = -1;
	const skip = makeButton('btn-quiet skip', 'Skip the table', () => hint.focus());

	return {
		element: make('div', '', tools, skip, frame, hint),
		draw,
		focus,
		leave: () => {
			chosen = false;
			[row, column, tabbedFrom] = [0, 0, null];
			[frame.scrollLeft, frame.scrollTop] = [0, 0];
		},
	};
}
