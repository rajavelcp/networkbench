// The cells of one line of a Markdown table, split where Python-Markdown (and so NetBox) splits it: at
// each | that is not escaped as \| and not inside `code`.

export type Align = '' | 'left' | 'center' | 'right';

interface Marks {
	// Where the line splits.
	pipes: number[];
	// Pipes inside `code`, escaped or not.
	inCode: { at: number; escaped: boolean }[];
	// \| outside `code`, by the place of the backslash.
	escaped: number[];
	// Runs of backticks with no partner on the line.
	lone: { at: number; size: number }[];
	code: [start: number, end: number][];
}

export function readMarks(row: string): Marks {
	const pipes: number[] = [];
	const escaped: number[] = [];
	const ticks: { at: number; end: number; size: number; slash: boolean }[] = [];
	for (const match of row.matchAll(/\\\\|(\\`+)|(`+)|(\\\|)|(\|)/g)) {
		const at = match.index;
		if (match[1] ?? match[2]) ticks.push({ at, end: at + match[0].length - 1, size: (match[1]?.slice(1) ?? match[2]).length, slash: Boolean(match[1]) });
		else if (match[3]) escaped.push(at);
		else if (match[4]) pipes.push(at);
	}
	// The backslash takes one backtick of a run that opens, but none of one that closes.
	const code: Marks['code'] = [];
	const lone: Marks['lone'] = [];
	for (let i = 0; i < ticks.length; i++) {
		const { at, slash } = ticks[i];
		const size = ticks[i].size - (slash ? 1 : 0);
		const close = size ? ticks.findIndex((t, j) => j > i && t.size === size) : -1;
		if (close > 0) {
			code.push([at, ticks[close].end]);
			i = close;
		} else if (size) lone.push({ at: at + (slash ? 2 : 0), size });
	}
	const inside = (at: number) => code.some(([start, end]) => start <= at && at <= end);
	return {
		pipes: pipes.filter((at) => !inside(at)),
		inCode: [...pipes.filter(inside).map((at) => ({ at, escaped: false })), ...escaped.filter(inside).map((at) => ({ at, escaped: true }))],
		escaped: escaped.filter((at) => !inside(at)),
		lone,
		code,
	};
}

export function splitCells(row: string): string[] {
	const cells: string[] = [];
	let from = 0;
	for (const at of readMarks(row).pipes) {
		cells.push(row.slice(from, at));
		from = at + 1;
	}
	return [...cells, row.slice(from)];
}

// Whether a line ends in a | that is not escaped.
export const endBorder = (row: string) => /(?<!\\)(?:\\\\)*\|$/.test(row);

// `border`: the heading has a | at one of its edges, so every line may.
export function splitRow(row: string, border: boolean): string[] {
	if (!border) return splitCells(row);
	const start = row.startsWith('|') ? 1 : 0;
	const inner = row.slice(start);
	return splitCells(endBorder(inner) ? inner.slice(0, -1) : inner);
}

export const isSeparator = (cells: string[]) => cells.every((cell) => /^[:\- ]*$/.test(cell));

export const separatorAligns = (cells: string[]): Align[] =>
	cells.map((cell) => {
		const [start, end] = [cell.trim().startsWith(':'), cell.trim().endsWith(':')];
		return start && end ? 'center' : start ? 'left' : end ? 'right' : '';
	});

const splice = (text: string, edits: { at: number; remove: number; insert: string }[]) =>
	[...edits].sort((a, b) => b.at - a.at).reduce((out, { at, remove, insert }) => out.slice(0, at) + insert + out.slice(at + remove), text);

// A cell as the grid shows it: a | is a |, without the backslash it needs in the line.
export const showCell = (cell: string) => splice(cell, readMarks(cell).escaped.map((at) => ({ at, remove: 1, insert: '' })));

// A cell as it has to be written in a line, so that it stays one cell: line breaks become <br>, a |
// outside code gets its backslash, and so does a backtick with no partner, which could
// pair with one in the next cell and take the | between them.
export function writeCell(text: string): string {
	const line = text.trim().replace(/\s*\r?\n\s*/g, '<br>').replace(/\t/g, ' ');
	const { pipes, lone } = readMarks(line);
	return splice(line, [
		...pipes.map((at) => ({ at, remove: 0, insert: '\\' })),
		...lone.map(({ at, size }) => ({ at, remove: size, insert: '\\`'.repeat(size) })),
	]);
}
