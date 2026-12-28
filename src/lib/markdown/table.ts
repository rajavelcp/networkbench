// Finds the tables in a Markdown text, and writes one back after an edit without touching the rest.
import { type Align, endBorder, readMarks, separatorAligns, showCell, splitRow, writeCell } from './cells';
import { FENCE, expandTabs, isTableStart } from './render';

export interface Table {
	// The lines it takes in the text: its heading, and the one after its last row.
	from: number;
	to: number;
	indent: string;
	aligns: Align[];
	// The heading, then the rows, as the grid shows them. A row may hold fewer cells than the heading,
	// or more, which are never shown but are kept.
	rows: string[][];
}

export interface Block {
	from: number;
	lines: string[];
}

// The lines of fenced code, with the fences, counted from 0.
export function fencedLines(lines: string[]): Set<number> {
	const spaced = `${lines.join('\n')}\n`;
	const fenced = new Set<number>();
	for (const match of spaced.matchAll(FENCE)) {
		const from = spaced.slice(0, match.index).split('\n').length - 1;
		const count = match[0].split('\n').length;
		for (let i = from; i < from + count; i++) fenced.add(i);
	}
	return fenced;
}

// The runs of lines between blank lines and fenced code.
export function textBlocks(text: string): Block[] {
	const lines = text.split('\n').map(expandTabs);
	const fenced = fencedLines(lines);
	const blocks: Block[] = [];
	lines.forEach((line, i) => {
		if (!line.trim() || fenced.has(i)) return;
		const before = blocks.at(-1);
		if (before && before.from + before.lines.length === i) before.lines.push(line);
		else blocks.push({ from: i, lines: [line] });
	});
	return blocks;
}

const LIST_ITEM = /^ {0,3}(?:\d+\.|[*+-]) +/;
const indentOf = (line: string) => /^ */.exec(line)![0];

// A line indented by four or more is code, unless it belongs to a list item above it.
function isCode(blocks: Block[], index: number, line: string): boolean {
	if (indentOf(line).length < 4) return false;
	const above = blocks.slice(0, index).flatMap((b) => b.lines).findLast((l) => indentOf(l).length < 4);
	return !above || !LIST_ITEM.test(above);
}

export const hasPipe = (line: string) => readMarks(line).pipes.length > 0;
// The line under a heading as it is written on purpose: a row of cells that hold one dash each is not one.
const isRuled = (line: string) => line.includes('|') && splitRow(line.trim(), true).every((cell) => /^ *:?-{3,}:? *$/.test(cell));

// Where the rows of a table stop, though NetBox reads on: at the heading of the next table, or at a line of
// text, with no blank line before it. `rows` are the lines under the line of dashes, and both count from
// them. `loose` is the first line without a |, also where rows of the table follow it.
export function rowsEnd(rows: string[], columns: number): { end: number; next: number; loose: number } {
	const ruled = rows.findIndex((row, i) => i > 0 && isRuled(row) && isTableStart(rows.slice(i - 1)));
	const next = ruled < 0 ? -1 : ruled - 1;
	const own = next < 0 ? rows : rows.slice(0, next);
	const loose = columns > 1 ? own.findIndex((row) => !hasPipe(row)) : -1;
	const end = loose >= 0 && !own.slice(loose).some(hasPipe) ? loose : own.length;
	return { end, next, loose };
}

const trimmed = (line: string) => line.replace(/^ +| +$/g, '');

export function findTables(text: string): Table[] {
	const blocks = textBlocks(text);
	const tables: Table[] = [];
	blocks.forEach(({ from, lines }, index) => {
		let start = lines.findIndex((line, i) => isTableStart(lines.slice(i)) && !isCode(blocks, index, line));
		while (start >= 0) {
			const [header, separator, ...rest] = lines.slice(start).map(trimmed);
			const border = header.startsWith('|') || endBorder(header);
			const cells = (line: string) => splitRow(line, border).map((cell) => showCell(cell.trim()));
			const aligns = separatorAligns(splitRow(separator, border));
			const { end, next } = rowsEnd(rest, aligns.length);
			tables.push({ from: from + start, to: from + start + 2 + end, indent: indentOf(lines[start]), aligns, rows: [header, ...rest.slice(0, end)].map(cells) });
			start = next < 0 ? -1 : start + 2 + next;
		}
	});
	return tables;
}

const DASHES: Record<Align, (width: number) => string> = {
	'': (n) => '-'.repeat(n),
	left: (n) => `:${'-'.repeat(n - 1)}`,
	center: (n) => `:${'-'.repeat(n - 2)}:`,
	right: (n) => `${'-'.repeat(n - 1)}:`,
};

const width = (text: string) => [...text].length;

// The lines of a table. `lineUp` pads the cells so that the | stand under each other.
export function tableLines({ indent, aligns, rows }: Pick<Table, 'indent' | 'aligns' | 'rows'>, lineUp = false): string[] {
	const cells = rows.map((row) => Array.from({ length: Math.max(row.length, aligns.length) }, (_, i) => writeCell(row[i] ?? '')));
	const widths = aligns.map((_, i) => (lineUp ? Math.max(3, ...cells.map((row) => width(row[i]))) : 0));
	const pad = (cell: string, i: number) => {
		const free = Math.max(0, (widths[i] ?? 0) - width(cell));
		const before = aligns[i] === 'right' ? free : aligns[i] === 'center' ? Math.floor(free / 2) : 0;
		return ' '.repeat(before) + cell + ' '.repeat(free - before);
	};
	const line = (row: string[]) => `${indent}| ${row.map(pad).join(' | ')} |`;
	const separator = lineUp ? aligns.map((a, i) => ` ${DASHES[a](widths[i])} `) : aligns.map((a) => DASHES[a](a === 'center' ? 5 : a ? 4 : 3));
	return [line(cells[0]), `${indent}|${separator.join('|')}|`, ...cells.slice(1).map(line)];
}

export function replaceTable(text: string, table: Table, lineUp = false): string {
	const lines = text.split('\n');
	lines.splice(table.from, table.to - table.from, ...tableLines(table, lineUp));
	return lines.join('\n');
}

// Whether the | of a table stand under each other in the text, by spaces put there for it.
export function isLinedUp(text: string, { from, to }: Table): boolean {
	const lines = text.split('\n').slice(from, to);
	const places = lines.map((line) => readMarks(line).pipes.map((at) => width(line.slice(0, at))));
	return lines.some((line) => /[^\s|] {2,}\||\| {2,}[^\s|]/.test(line)) && places.every((at) => at.join() === places[0].join());
}

// Takes a table out, with one of the blank lines that stood round it.
export function removeTable(text: string, table: Table): string {
	const lines = text.split('\n');
	lines.splice(table.from, table.to - table.from);
	const blank = (at: number) => lines[at] === undefined || !lines[at].trim();
	if (table.from < lines.length && blank(table.from) && blank(table.from - 1)) lines.splice(table.from, 1);
	return lines.join('\n');
}

// Where two texts first and last differ, as a part of the second one.
export function changedPart(before: string, after: string): { start: number; end: number } {
	const shorter = Math.min(before.length, after.length);
	let start = 0;
	while (start < shorter && before[start] === after[start]) start++;
	let same = 0;
	while (same < shorter - start && before[before.length - 1 - same] === after[after.length - 1 - same]) same++;
	return { start, end: after.length - same };
}

// The table that holds a whole part of a text, and the row that part starts in.
export function tableAt(text: string, tables: Table[], { start, end }: { start: number; end: number }): { index: number; row: number } | null {
	const lineAt = (at: number) => text.slice(0, at).split('\n').length - 1;
	const [first, last] = [lineAt(start), lineAt(Math.max(start, end - 1))];
	const index = tables.findIndex((t) => first >= t.from && last < t.to);
	return index < 0 ? null : { index, row: Math.max(0, first - tables[index].from - 1) };
}

export function lineUpAll(text: string, lineUp: boolean): string {
	// Last first, so that the lines before keep their numbers.
	return findTables(text).reduceRight((out, table) => replaceTable(out, table, lineUp), text);
}

// Whether all the tables of a text are lined up, by hand or by lineUpAll().
export const allLinedUp = (text: string, tables = findTables(text)) => tables.length > 0 && (tables.every((table) => isLinedUp(text, table)) || lineUpAll(text, true) === text);

// Puts lines into a text, with a blank line on each side where there is none.
export function insertBlock(text: string, start: number, end: number, block: string): { text: string; inserted: string } {
	const before = text.slice(0, start);
	const after = text.slice(end);
	const lead = !before.trim() || /\n[ \t]*\n$/.test(before) ? '' : before.endsWith('\n') ? '\n' : '\n\n';
	const trail = !after.trim() || /^[ \t]*\n[ \t]*\n/.test(after) ? '' : after.startsWith('\n') ? '\n' : '\n\n';
	const inserted = `${lead}${block}${trail}`;
	return { text: before + inserted + after, inserted };
}

export const newTable = (): Pick<Table, 'indent' | 'aligns' | 'rows'> => ({ indent: '', aligns: ['', '', ''], rows: [['Heading 1', 'Heading 2', 'Heading 3'], ['', '', ''], ['', '', '']] });

// ---- Edits ----
// `row` counts the heading as 0. Each returns a new table; nothing changes in the one given.

type Change = (table: Table) => Table;

const edit = (change: (rows: string[][], aligns: Align[]) => void): Change => (table) => {
	const rows = table.rows.map((row) => Array.from({ length: Math.max(row.length, table.aligns.length) }, (_, i) => row[i] ?? ''));
	const aligns = [...table.aligns];
	change(rows, aligns);
	return { ...table, rows, aligns };
};

const move = <T>(items: T[], from: number, to: number) => items.splice(to, 0, ...items.splice(from, 1));

export const setCell = (row: number, column: number, text: string) => edit((rows) => (rows[row][column] = text));
export const addRow = (after: number) => edit((rows, aligns) => rows.splice(after + 1, 0, aligns.map(() => '')));
export const removeRow = (row: number) => edit((rows) => rows.splice(row, 1));
export const moveRow = (row: number, to: number) => edit((rows) => move(rows, row, to));
export const setAlign = (column: number, align: Align) => edit((_, aligns) => (aligns[column] = align));

export const addColumn = (after: number) =>
	edit((rows, aligns) => {
		const last = after === aligns.length - 1;
		// Right of the last column stand the cells that had no heading: a new one there is theirs.
		for (const row of rows) if (!last || row.length === aligns.length) row.splice(after + 1, 0, '');
		aligns.splice(after + 1, 0, '');
	});
export const removeColumn = (column: number) =>
	edit((rows, aligns) => {
		aligns.splice(column, 1);
		for (const row of rows) row.splice(column, 1);
	});
export const moveColumn = (column: number, to: number) =>
	edit((rows, aligns) => {
		move(aligns, column, to);
		for (const row of rows) move(row, column, to);
	});

const isCodeCell = (cell: string) => {
	const { code } = readMarks(cell);
	return code.length === 1 && code[0][0] === 0 && code[0][1] === cell.length - 1;
};
const columnCells = (table: Table, column: number) => table.rows.slice(1).map((row) => row[column] ?? '').filter(Boolean);

// **A bold cell** without its asterisks, or null for one that is not bold as a whole.
const boldText = (cell: string) => /^\*\*([^*\s]|[^*\s][^*]*[^*\s\\])\*\*$/.exec(cell)?.[1] ?? null;
// A cell as the name of its column, without the marks for bold and code.
export const plainCell = (cell: string) => cell.replace(/\*\*|`/g, '');
const unbold = (cell: string) => boldText(cell) ?? cell;
// A cell with an asterisk of its own, or a backslash at its end, would not come out bold.
const canBold = (cell: string) => boldText(`**${cell}**`) !== null;
const inBold = (cell: string, bold: boolean) => (bold ? `**${cell}**` : cell);

// Whether every filled cell under a heading is written as `code`, as addresses often are.
export const columnIsCode = (table: Table, column: number) => {
	const cells = columnCells(table, column);
	return cells.length > 0 && cells.every((cell) => isCodeCell(unbold(cell)));
};
// A cell with a backtick of its own is left as it is, so a column of such cells has nothing to change.
export const canToggleCode = (table: Table, column: number) => columnIsCode(table, column) || columnCells(table, column).some((cell) => !cell.includes('`'));
export const toggleCode = (column: number): Change => (table) => {
	const off = columnIsCode(table, column);
	return edit((rows) => {
		for (const row of rows.slice(1)) {
			const cell = row[column];
			// The code goes inside the asterisks, as it would show them.
			const [text, bold] = [unbold(cell), boldText(cell) !== null];
			if (off) row[column] = inBold(text.replace(/^`+|`+$/g, '').trim(), bold);
			else if (cell && !cell.includes('`')) row[column] = inBold(`\`${text}\``, bold);
		}
	})(table);
};

// The first row, which is the heading, or the first column with its heading.
export type Edge = 'row' | 'column';
const edgeCells = (table: Table, edge: Edge) => (edge === 'row' ? table.rows[0].slice(0, table.aligns.length) : table.rows.map((row) => row[0] ?? '')).filter(Boolean);
export const isBold = (table: Table, edge: Edge) => {
	const cells = edgeCells(table, edge);
	return cells.length > 0 && cells.every((cell) => boldText(cell) !== null);
};
export const canToggleBold = (table: Table, edge: Edge) => isBold(table, edge) || edgeCells(table, edge).some(canBold);
export const toggleBold = (edge: Edge): Change => (table) => {
	const off = isBold(table, edge);
	return edit((rows, aligns) => {
		rows.forEach((row, i) =>
			row.forEach((cell, j) => {
				if (edge === 'row' ? i || j >= aligns.length : j) return;
				row[j] = off ? unbold(cell) : canBold(cell) ? `**${cell}**` : cell;
			}),
		);
	})(table);
};

// Rows become columns, so that the first column is the heading. The alignments belonged to the old columns.
export const transpose: Change = (table) => {
	const columns = Math.max(table.aligns.length, ...table.rows.map((row) => row.length));
	return { ...table, aligns: table.rows.map(() => ''), rows: Array.from({ length: columns }, (_, i) => table.rows.map((row) => row[i] ?? '')) };
};

// A first column headed # that counts the rows from 1.
export const isNumbered = (table: Table) => table.rows.length > 1 && table.aligns.length > 1 && table.rows.every((row, i) => unbold(row[0] ?? '') === (i ? String(i) : '#'));
export const toggleNumbers: Change = (table) => {
	if (isNumbered(table)) return removeColumn(0)(table);
	return edit((rows, aligns) => {
		aligns.unshift('right');
		rows.forEach((row, i) => row.unshift(i ? String(i) : '#'));
	})(table);
};
// An edit of the rows after which a table that was numbered still counts from 1.
export const keepNumbers = (change: Change): Change => (table) => {
	if (!isNumbered(table)) return change(table);
	const bold = boldText(table.rows[1][0]) !== null;
	return edit((rows) => rows.slice(1).forEach((row, i) => (row[0] = inBold(String(i + 1), bold))))(change(table));
};

// How many cells a paste would write over that hold another text.
export const overwritten = (table: Table, row: number, column: number, cells: string[][]) =>
	cells.flatMap((line, i) => line.filter((cell, j) => (i || j) && table.rows[row + i]?.[column + j] && table.rows[row + i][column + j] !== cell)).length;

// Fills cells from one on, and grows the table where they do not fit.
export const fillCells = (row: number, column: number, cells: string[][]) =>
	edit((rows, aligns) => {
		const columns = Math.max(aligns.length, column + Math.max(...cells.map((c) => c.length)));
		while (aligns.length < columns) aligns.push('');
		while (rows.length < row + cells.length) rows.push([]);
		for (const line of rows) while (line.length < columns) line.push('');
		cells.forEach((line, i) => line.forEach((cell, j) => (rows[row + i][column + j] = cell)));
	});

// ---- Cells copied from Excel and the like ----

// Cells copied from a spreadsheet: tabs between them, and quotes round one that holds a tab, a line break
// or a quote. Null for any other text.
export function readClipboard(clip: string): string[][] | null {
	const text = clip.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
	if (!text.includes('\t')) return null;
	const rows: string[][] = [[]];
	let at = 0;
	for (;;) {
		const quoted = /^"((?:[^"]|"")*)"(?=[\t\n]|$)/.exec(text.slice(at));
		const cell = quoted ?? /^[^\t\n]*/.exec(text.slice(at))!;
		rows.at(-1)!.push((quoted ? quoted[1].replaceAll('""', '"') : cell[0]).trim());
		at += cell[0].length;
		if (at >= text.length) break;
		if (text[at] === '\n') rows.push([]);
		at++;
	}
	return rows;
}

// The same as a table of its own, its first row as the heading. Only where every row has as many
// cells, as a spreadsheet gives them: show output and code can hold tabs too.
export function clipboardTable(clip: string): string[][] | null {
	const rows = readClipboard(clip);
	return rows && rows[0].length > 1 && rows.every((row) => row.length === rows[0].length) ? rows : null;
}
