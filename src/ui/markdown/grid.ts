// The table of the Markdown table editor as cells to type in, with the buttons for the row and
// column of the cell the visitor chose. It keeps the place; the page keeps the text.
import { make, makeButton, markMore } from '../../lib/dom';
import { lineIcon } from '../../lib/svg';
import { pluralCount } from '../../lib/format';
import type { Align } from '../../lib/markdown/cells';
import { addColumn, addRow, canToggleBold, canToggleCode, columnIsCode, type Edge, fillCells, findTables, isBold, isNumbered, keepNumbers, moveColumn, moveRow, overwritten, plainCell, readClipboard, removeColumn, removeRow, setAlign, setCell, type Table, toggleBold, toggleCode, toggleNumbers, transpose } from '../../lib/markdown/table';

// Beyond this a page of text boxes is slow; the text itself can still be edited.
const MAX_CELLS = 3000;

type Edit = (table: Table) => Table;

// The width of the fade at the right edge, in pixels, as in the style sheet.
const FADE = 32;

const CROSS = 'M4.5 4.5l7 7M11.5 4.5l-7 7';

export interface Grid {
	element: HTMLElement;
	// The buttons for the whole table, and those for the row and column of the chosen cell.
	tableTools: HTMLElement;
	cellTools: HTMLElement;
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
	// The visitor is in another cell.
	moved: (row: number, column: number) => void;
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

	const buttons: { button: HTMLButtonElement; may: () => boolean; pressed?: () => boolean }[] = [];
	const wire = (label: string, may: () => boolean, run: () => void, pressed?: () => boolean) => {
		// Kept in the tab order while it cannot act, so the focus is not lost under the pointer.
		const button = makeButton('btn-quiet', label, () => may() && run());
		buttons.push({ button, may, pressed });
		return button;
	};
	// One for the row or the column of the chosen cell. Tab passes them by until there is one.
	const ofCell: HTMLButtonElement[] = [];
	const action = (label: string, name: string, may: () => boolean, run: () => void, pressed?: () => boolean) => {
		const button = wire(label, () => chosen && may(), run, pressed && (() => chosen && pressed()));
		ofCell.push(button);
		button.addEventListener('click', () => !chosen && said('Choose a cell in the table first'));
		if (name) button.setAttribute('aria-label', name);
		return button;
	};
	const apply = (edit: Edit, words: string, to = { row, column }) => {
		({ row, column } = to);
		draw(change(edit));
		reveal();
		moved(row, column);
		said(words);
	};
	const deleteRow = (at: number) => apply(keepNumbers(removeRow(at)), `Row ${at} deleted`, { row: row > at ? row - 1 : Math.min(row, rows() - 2), column });
	const deleteColumn = (at: number) => apply(removeColumn(at), `Column ${at + 1} deleted`, { row, column: column > at ? column - 1 : Math.min(column, columns() - 2) });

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
			action('Add below', 'Add below this row', () => true, () => apply(keepNumbers(addRow(row)), `Row ${row + 1} added`, { row: row + 1, column })),
			action('Up', 'Move the row up', () => row > 1, () => apply(keepNumbers(moveRow(row, row - 1)), `Row ${row} moved up`, { row: row - 1, column })),
			action('Down', 'Move the row down', () => row > 0 && row < rows() - 1, () => apply(keepNumbers(moveRow(row, row + 1)), `Row ${row} moved down`, { row: row + 1, column })),
			apart(action('Delete row', '', () => row > 0, () => deleteRow(row))),
		),
		group(
			'Column',
			where.column,
			action('Add right', 'Add right of this column', () => true, () => apply(addColumn(column), `Column ${column + 2} added`, { row, column: column + 1 })),
			action('Left', 'Move the column left', () => column > 0, () => apply(moveColumn(column, column - 1), `Column ${column + 1} moved left`, { row, column: column - 1 })),
			action('Right', 'Move the column right', () => column < columns() - 1, () => apply(moveColumn(column, column + 1), `Column ${column + 1} moved right`, { row, column: column + 1 })),
			action(
				'Code',
				'Show the column as code',
				() => canToggleCode(table, column),
				() => apply(toggleCode(column), `Column ${column + 1} ${columnIsCode(table, column) ? 'no longer' : 'shown'} as code`),
				() => columnIsCode(table, column),
			),
			apart(action('Delete column', '', () => columns() > 1, () => deleteColumn(column))),
		),
	);

	const bold = (edge: Edge) =>
		wire(
			`Bold first ${edge}`,
			() => canToggleBold(table, edge),
			() => apply(toggleBold(edge), `First ${edge} ${isBold(table, edge) ? 'no longer' : 'now'} bold`),
			() => isBold(table, edge),
		);
	const tableTools = group(
		'Whole table',
		wire('Transpose', () => true, () => apply(transpose, 'Rows and columns swapped', { row: column, column: row })),
		bold('row'),
		bold('column'),
		wire(
			'Line numbers',
			() => rows() > 1,
			() => {
				const off = isNumbered(table);
				apply(toggleNumbers, off ? 'Line numbers removed' : 'Line numbers added', { row, column: Math.max(0, column + (off ? -1 : 1)) });
			},
			() => isNumbered(table),
		),
	);

	const showButtons = () => {
		for (const { button, may, pressed } of buttons) {
			button.setAttribute('aria-disabled', String(!may()));
			if (pressed) button.setAttribute('aria-pressed', String(pressed()));
		}
		for (const button of ofCell) button.tabIndex = chosen ? 0 : -1;
	};
	const place = () => {
		row = Math.min(row, rows() - 1);
		column = Math.min(column, columns() - 1);
		where.row.textContent = !chosen ? 'Row' : row ? `Row ${row}` : 'Heading';
		where.column.textContent = chosen ? `Column ${column + 1}` : 'Column';
		tools.classList.toggle('has-cell', chosen);
		showButtons();
		for (const cell of cells()) {
			const box = cell.closest('td, th')!;
			const [inRow, inColumn] = [chosen && Number(cell.dataset.row) === row, chosen && Number(cell.dataset.column) === column];
			box.classList.toggle('in-row', inRow);
			box.classList.toggle('in-column', inColumn);
			box.classList.toggle('chosen', inRow && inColumn);
		}
	};
	const nameCells = () => {
		const names = table.rows[0].map(plainCell);
		const heading = (c: number) => `column ${c + 1}${names[c] ? `, ${names[c]}` : ''}`;
		for (const cell of cells()) {
			const [r, c] = [Number(cell.dataset.row), Number(cell.dataset.column)];
			cell.setAttribute('aria-label', r ? `Row ${r}, ${names[c] || `column ${c + 1}`}` : `Heading of column ${c + 1}`);
		}
		frame.querySelectorAll('.controls select').forEach((select, c) => select.setAttribute('aria-label', `Alignment of ${heading(c)}`));
		frame.querySelectorAll('.controls .cross').forEach((button, c) => button.setAttribute('aria-label', `Delete ${heading(c)}`));
	};

	// The controls on each column and row. The crosses are for a pointer: Tab passes them by, as the same
	// is done by Delete row and Delete column. `key` finds the control again after the table is drawn anew.
	const cross = (key: string, name: string, run: () => void) => {
		const button = makeButton('link-btn cross', lineIcon(CROSS), run);
		button.tabIndex = -1;
		button.dataset.key = key;
		button.title = name;
		button.setAttribute('aria-label', name);
		return button;
	};
	const columnControls = (c: number) => {
		const align = make('select');
		align.append(...(['', 'left', 'center', 'right'] as Align[]).map((value) => new Option(value ? value[0].toUpperCase() + value.slice(1) : 'Align', value)));
		align.value = table.aligns[c];
		align.dataset.key = `align ${c}`;
		align.addEventListener('change', () => apply(setAlign(c, align.value as Align), `Column ${c + 1}: ${align.value ? `aligned ${align.value}` : 'no alignment'}`));
		return make('td', '', make('div', 'column-tools', align, columns() > 1 && cross(`column ${c}`, 'Delete the column', () => deleteColumn(c))));
	};

	// Fades the right edge while there are more columns past it.
	const fade = markMore(frame);

	// Scrolls the frame, and never the page, so that the whole chosen cell is in it, below the headings.
	function reveal() {
		const cell = cellAt(row, column)?.closest('td, th');
		if (!cell) return;
		const [box, edge] = [cell.getBoundingClientRect(), frame.getBoundingClientRect()];
		const top = edge.top + (row ? (frame.querySelector('thead')?.getBoundingClientRect().height ?? 0) : 0);
		// Past the faded edge, which is there until the last column.
		const right = edge.left + frame.clientWidth - (column < columns() - 1 && frame.scrollWidth > frame.clientWidth ? FADE : 0);
		const bottom = edge.top + frame.clientHeight;
		if (box.top < top) frame.scrollTop -= top - box.top;
		else if (box.bottom > bottom) frame.scrollTop += Math.min(box.bottom - bottom, box.top - top);
		if (box.left < edge.left) frame.scrollLeft -= edge.left - box.left;
		else if (box.right > right) frame.scrollLeft += Math.min(box.right - right, box.left - edge.left);
	}

	function draw(next: Table, to = row) {
		table = next;
		row = to;
		const many = rows() * columns() > MAX_CELLS;
		tools.hidden = tableTools.hidden = hint.hidden = many;
		if (many) return frame.replaceChildren(make('p', 'note', 'This table is too large to edit here. Change it in the text.'));
		const line = (cellsOf: string[], r: number) =>
			make(
				'tr',
				'',
				make('td', 'row-tools', r > 0 && cross(`row ${r}`, `Delete row ${r}`, () => deleteRow(r))),
				...table.aligns.map((a, c) => {
					const box = make('textarea');
					box.rows = 1;
					box.spellcheck = false;
					box.autocomplete = 'off';
					box.value = cellsOf[c] ?? '';
					box.dataset.row = String(r);
					box.dataset.column = String(c);
					// The style sheet draws this text behind the box, which gives the box its size.
					const sizer = make('div', 'cell', box);
					sizer.dataset.text = box.value;
					return make(r ? 'td' : 'th', a, sizer);
				}),
			);
		const [head, ...body] = table.rows;
		const { scrollLeft, scrollTop } = frame;
		const active = document.activeElement;
		const [focused, key] = [frame.contains(active), (active as HTMLElement | null)?.dataset.key];
		const controls = make('tr', 'controls', make('td', 'row-tools'), ...table.aligns.map((_, c) => columnControls(c)));
		frame.replaceChildren(make('table', '', make('thead', '', controls, line(head, 0)), make('tbody', '', ...body.map((cellsOf, i) => line(cellsOf, i + 1)))));
		[frame.scrollLeft, frame.scrollTop] = [scrollLeft, scrollTop];
		nameCells();
		place();
		fade();
		if (!focused) return;
		// A control gets the focus back, or the one before it once the last is gone.
		const [kind, at] = (key ?? '').split(' ');
		const again = key && (frame.querySelector<HTMLElement>(`[data-key="${key}"]`) ?? frame.querySelector<HTMLElement>(`[data-key="${kind} ${Number(at) - 1}"]`));
		// Not selected: the visitor may be in the middle of its text.
		(again || cellAt(row, column))?.focus({ preventScroll: true });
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
		// Takes away the words about choosing a cell.
		if (!chosen) said('');
		chosen = true;
		if (arriving) target.select();
		place();
		// Once more after the browser's own scrolling, which leaves a cell under the headings.
		reveal();
		requestAnimationFrame(reveal);
		moved(row, column);
	});
	frame.addEventListener('pointerdown', () => (tabbedFrom = null));
	frame.addEventListener('input', ({ target }) => {
		if (!isCell(target)) return;
		target.parentElement!.dataset.text = target.value;
		table = change(setCell(row, column, target.value), `${row} ${column}`);
		showButtons();
		if (row === 0) nameCells();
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
			if (below === rows()) apply(keepNumbers(addRow(row)), `Row ${below} added`, { row: below, column: under });
			focus(below, under);
		} else if (key === 'Tab') {
			if (event.shiftKey) return;
			tabbedFrom ??= column;
			// On from the last cell in a new row, as in Word; out of the table once that row stays empty.
			if (row < rows() - 1 || column < columns() - 1 || !row || table.rows[row].every((cell, i) => !cell || (!i && isNumbered(table)))) return;
			event.preventDefault();
			apply(keepNumbers(addRow(row)), `Row ${row + 1} added`, { row: row + 1, column: 0 });
			focus(row, 0);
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
		const fill = fillCells(row, column, pasted);
		apply(column ? keepNumbers(fill) : fill, lost ? `${count} filled, over ${lost} that held other text` : `${count} filled`);
	});

	// Past the cells for the keyboard, each of which is a stop for Tab.
	const keys = make('span', 'keys', 'Tab, Enter and the arrow keys move between cells, and Tab in the last one adds a row. Shift+Enter breaks a line. Esc goes to the row and column buttons and back. ');
	const hint = make('p', 'hint grid-hint', keys, 'Cells copied from Excel fill the table from the cell you paste them in.');
	hint.tabIndex = -1;
	const skip = makeButton('btn-quiet skip', 'Skip the table', () => hint.focus());

	return {
		element: make('div', '', skip, frame, hint),
		tableTools,
		cellTools: tools,
		draw,
		focus,
		leave: () => {
			chosen = false;
			[row, column, tabbedFrom] = [0, 0, null];
			[frame.scrollLeft, frame.scrollTop] = [0, 0];
		},
	};
}
