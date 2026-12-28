// What would keep a Markdown text from showing as meant, by NetBox's reading of it (render.ts), with a
// fix where there is one that cannot be wrong. Where GitHub reads the same line in another way, the
// message says so; that was compared with GitHub's own parser, cmark-gfm.
import { pluralCount } from '../format';
import { endBorder, readMarks, separatorAligns, splitRow } from './cells';
import { expandTabs, type Rendered, type View } from './render';
import { type Block, addColumn, fencedLines, findTables, hasPipe, isLinedUp, readClipboard, replaceTable, rowsEnd, type Table, tableLines, textBlocks } from './table';

export interface Check {
	// Counted from 1.
	line: number;
	// {{ and }} stand round what is to be shown as code.
	message: string;
	// "note": it shows as meant in NetBox, but not elsewhere.
	kind: 'warn' | 'note';
	// NetBox does not show the table that starts on this line as one.
	hides?: true;
	// `ask`: right only if the visitor meant it so, and left out of "Fix all".
	fix?: { label: string; ask?: boolean; apply: (text: string) => string };
}

const ITEM = /^ {0,3}(?:\d+\.|[*+-]) +\S/;
const NESTED = /^( {1,3})(?:\d+\.|[*+-]) +\S/;

const editLines = (change: (lines: string[]) => void) => (text: string) => {
	const lines = text.split('\n');
	change(lines);
	return lines.join('\n');
};
// `at` counts from 0: the blank line goes before it.
const blankLine = (at: number): Check['fix'] => ({ label: 'Add a blank line', apply: editLines((lines) => lines.splice(at, 0, '')) });

const looksLikeSeparator = (line: string) => /^[\s|:\-\u2010-\u2015\u2212\u00a0]+$/.test(line) && /[-\u2010-\u2015\u2212]/.test(line) && line.includes('|');
const cellsOf = (line: string, header: string) => splitRow(line.trim(), header.trim().startsWith('|') || endBorder(header.trim()));

export function checkText(text: string, rendered: Rendered): Check[] {
	const tables = findTables(text);
	const checks = textBlocks(text).flatMap((block) => {
		const table = tables.find((t) => t.from >= block.from && t.from < block.from + block.lines.length);
		return [...(table ? tableChecks(block, table) : brokenTable(block)), ...listChecks(block, table)];
	});
	checks.push(...tagChecks(text, rendered.removed), ...viewChecks(text, rendered), ...tabChecks(text));
	const open = openFence(text);
	// What follows a fence that is not closed was meant as code, so nothing can be said about it yet.
	const known = open ? [...checks.filter((c) => c.line < open.line), open] : checks;
	return known.sort((a, b) => a.line - b.line);
}

export const fixable = (checks: Check[]) => checks.filter((c) => c.kind === 'warn' && c.fix && !c.fix.ask);

function tableChecks({ from, lines }: Block, table: Table): Check[] {
	const checks: Check[] = [];
	const start = table.from - from;
	const above = lines[start - 1];
	// A heading or a rule ends before the table by itself.
	if (above !== undefined && !/^#|^ {0,3}(?:([-*_]) *)(?:\1 *){2,}$|^(?:=+|-+) *$/.test(above)) {
		checks.push({ line: table.from + 1, kind: 'warn', hides: true, message: 'The table has text right above it, so NetBox shows it as plain text. It needs a blank line before it. GitHub does not need one.', fix: blankLine(table.from) });
	}
	const header = lines[start];
	const columns = table.aligns.length;
	const rows = lines.slice(start + 2);
	const at = (i: number) => table.from + 2 + i;
	// From `end` on the lines are no longer rows of this table, though they are shown as such.
	const { end, next, loose } = rowsEnd(rows, columns);
	if (next >= 0) {
		checks.push({ line: at(next) + 1, kind: 'warn', hides: true, message: 'Another table starts here, with no blank line before it, so its lines become rows of the table above.', fix: blankLine(at(next)) });
	}
	if (loose >= 0) {
		checks.push({ line: at(loose) + 1, kind: 'warn', message: 'This line has no {{|}} but follows a table with no blank line between, so it becomes a row of it.', fix: loose === end ? blankLine(at(loose)) : undefined });
	}
	rows.slice(0, end).forEach((row, i) => {
		const line = at(i) + 1;
		const cells = cellsOf(row, header);
		const { inCode } = readMarks(row.trim());
		const extra = cells.slice(columns).filter((cell) => cell.trim()).length;
		if (extra) checks.push({ line, kind: 'warn', fix: columnFix(line, extra), message: `This row has ${pluralCount(cells.length, 'cell')} and the heading ${columns}, so the last ${extra === 1 ? 'one is' : `${extra} are`} not shown. If a {{|}} belongs to the text, write it as {{\\|}}.` });
		else if (cells.length < columns && inCode.some((p) => !p.escaped)) checks.push({ line, kind: 'warn', message: 'Two backticks on this line pair up across a {{|}}, so cells run together. Write a backtick that is only text as {{\\`}}.' });
	});
	[header, ...rows.slice(0, end)].forEach((row, i) => {
		const { inCode } = readMarks(row);
		const line = i ? at(i - 1) + 1 : table.from + 1;
		if (inCode.some((p) => p.escaped)) {
			checks.push({
				line,
				kind: 'warn',
				message: 'NetBox shows the backslash of a {{\\|}} that stands inside {{`code`}}, where a {{|}} needs none. GitHub does need it there.',
				fix: {
					label: 'Remove the backslash',
					apply: editLines((all) => {
						const { inCode: found } = readMarks(all[line - 1]);
						for (const { at: place, escaped } of found.sort((a, b) => b.at - a.at)) if (escaped) all[line - 1] = all[line - 1].slice(0, place) + all[line - 1].slice(place + 1);
					}),
				},
			});
		} else if (inCode.length && cellsOf(row, header).length === columns) checks.push({ line, kind: 'note', message: 'This row has a {{|}} inside {{`code`}}. NetBox shows it as written, but GitHub ends the cell there unless it is written as {{\\|}}.' });
	});
	return checks;
}

// A heading for the cells that have none. Only the visitor knows whether a | was meant as text instead.
const columnFix = (line: number, extra: number): Check['fix'] => ({
	label: extra === 1 ? 'Add a column for it' : 'Add columns for them',
	ask: true,
	apply: (text) => {
		const table = findTables(text).find((t) => t.from < line && line <= t.to);
		if (!table) return text;
		let wider = table;
		const needed = table.rows[line - table.from - 2].findLastIndex((cell) => cell) + 1;
		while (wider.aligns.length < needed) wider = addColumn(wider.aligns.length - 1)(wider);
		return replaceTable(text, wider, isLinedUp(text, table));
	},
});

// Lines meant as a table that NetBox does not take for one.
function brokenTable({ from, lines }: Block): Check[] {
	if (/^ {4}/.test(lines[0])) return [];
	const separator = lines.findIndex((line, i) => i > 0 && looksLikeSeparator(line) && hasPipe(lines[i - 1]));
	if (separator > 0) {
		const header = lines[separator - 1];
		const line = from + separator + 1;
		const written = lines[separator].replace(/[\u2010-\u2015\u2212]+/g, '---').replace(/\u00a0/g, ' ');
		const columns = cellsOf(header, header).length;
		const cells = cellsOf(written, header);
		const aligns = separatorAligns(cells);
		const fixed = `|${Array.from({ length: columns }, (_, i) => ({ '': '---', left: ':---', center: ':---:', right: '---:' })[aligns[i] ?? '']).join('|')}|`;
		const fix = { label: 'Correct the line', apply: editLines((all) => (all[line - 1] = fixed)) };
		if (written !== lines[separator]) return [{ line, kind: 'warn', message: 'The line under the heading has dashes or spaces of another kind, as Word and Outlook write them, so this shows as plain text and not as a table.', fix }];
		if (cells.length !== columns) return [{ line, kind: 'warn', message: `The heading has ${pluralCount(columns, 'cell')} and the line under it ${cells.length}, so this shows as plain text and not as a table.`, fix }];
		return [];
	}
	const edged = (line: string | undefined) => line !== undefined && /^\s*\|.*\|\s*$/.test(line);
	const first = lines.findIndex((line, i) => edged(line) && edged(lines[i + 1]));
	if (first < 0) return [];
	const columns = cellsOf(lines[first], lines[first]).length;
	return [
		{
			line: from + first + 1,
			kind: 'warn',
			message: 'This looks like a table, but the line of dashes under its heading is missing, so it shows as plain text.',
			fix: { label: 'Add the line', apply: editLines((all) => all.splice(from + first + 1, 0, `|${'---|'.repeat(columns)}`)) },
		},
	];
}

function listChecks({ from, lines }: Block, table?: Table): Check[] {
	const checks: Check[] = [];
	const text = table ? lines.slice(0, table.from - from) : lines;
	// A heading ends on its own line, so what follows it starts afresh.
	const start = text.findLastIndex((line) => line.startsWith('#')) + 1;
	const first = text[start];
	if (first === undefined || /^(?: {4}| *>| *:)/.test(first)) return checks;
	const item = text.findIndex((line, i) => i > start && ITEM.test(line));
	if (!ITEM.test(first)) {
		if (item > 0) checks.push({ line: from + item + 1, kind: 'warn', message: 'The list has text right above it, so NetBox runs its items together in one paragraph. It needs a blank line before it. GitHub does not need one.', fix: blankLine(from + item) });
		return checks;
	}
	const margin = /^ */.exec(first)![0].length;
	const nested = text.findIndex((line, i) => i > start && (NESTED.exec(line)?.[1].length ?? 0) > margin);
	if (nested < 0) return checks;
	const unit = NESTED.exec(text[nested])![1].length - margin;
	checks.push({
		line: from + nested + 1,
		kind: 'warn',
		message: `This item is indented by ${pluralCount(unit, 'space')}. NetBox needs four for a list inside a list, so it shows at the level above.`,
		fix: {
			label: 'Indent by four',
			apply: editLines((all) => {
				for (let i = from + start; i < from + text.length; i++) {
					const indent = /^ */.exec(all[i])![0].length;
					if (indent > margin) all[i] = ' '.repeat(margin + Math.round((indent - margin) / unit) * 4) + all[i].trimStart();
				}
			}),
		},
	});
	return checks;
}

// <vlan-id> and the like, which a browser would take for a tag: NetBox and GitHub leave them out.
function tagChecks(text: string, removed: string[]): Check[] {
	const lines = text.split('\n');
	const outside = (line: string, tag: string) => {
		const { code } = readMarks(line);
		const found: number[] = [];
		for (let at = line.indexOf(tag); at >= 0; at = line.indexOf(tag, at + 1)) if (!code.some(([start, end]) => start <= at && at <= end)) found.push(at);
		return found;
	};
	return [...new Set(removed)].flatMap((tag): Check[] => {
		const line = lines.findIndex((l) => outside(l, tag).length);
		if (line < 0) return [];
		return [
			{
				line: line + 1,
				kind: 'warn',
				message: `{{${tag}}} is read as an HTML tag, so it disappears, in NetBox and on GitHub.`,
				fix: {
					label: 'Write it as text',
					apply: editLines((all) => {
						all.forEach((l, i) => {
							for (const at of outside(l, tag).reverse()) all[i] = `${all[i].slice(0, at)}&lt;${all[i].slice(at + 1)}`;
						});
					}),
				},
			},
		];
	});
}

// Every piece of text the preview shows outside links and code, and how each list item starts.
function readView(views: (View | string)[], found = { text: '', items: [] as string[] }) {
	for (const view of views) {
		if (typeof view === 'string') found.text += view;
		else if (view.tag === 'a' || view.tag === 'code' || view.tag === 'pre' || view.tag[0] === '#') found.text += '\n';
		else {
			if (view.tag === 'li') {
				const [first] = view.children;
				const start = typeof first === 'object' && first.tag === 'p' ? first.children[0] : first;
				if (typeof start === 'string') found.items.push(start.trimStart());
			}
			readView(view.children, found);
			found.text += '\n';
		}
	}
	return found;
}

const CHECK_BOX = /^\[[ xX]\] /;

// The web addresses of a line that stand there as plain text: not in <>, a link, an attribute or code.
function plainAddresses(line: string): { start: number; end: number }[] {
	const { code } = readMarks(line);
	return [...line.matchAll(/https?:\/\/[^\s<>|"`\\[\]*]+/g)].flatMap(({ 0: found, index: start }) => {
		if (/[<["'=]$|\]\($|\]: *$|\w$/.test(line.slice(0, start)) || code.some(([from, to]) => from <= start && start <= to)) return [];
		let address = found;
		for (;;) {
			const shorter = address.replace(/[.,;:!?'_~]+$/, '');
			const open = shorter.endsWith(')') && shorter.split('(').length < shorter.split(')').length;
			const next = open ? shorter.slice(0, -1) : shorter;
			if (next === address) break;
			address = next;
		}
		// With a * or a bracket in it, where the address ends is a guess.
		if (/[*[\]\\]/.test(line[start + found.length] ?? '') && !/^\*+(?:\W|$)/.test(line.slice(start + found.length))) return [];
		return address.length > 8 ? [{ start, end: start + address.length }] : [];
	});
}

// What GitHub does and NetBox does not: check boxes, and links of plain addresses.
function viewChecks(text: string, { blocks }: Rendered): Check[] {
	const checks: Check[] = [];
	const { text: shown, items } = readView(blocks);
	const lines = text.split('\n');
	const fenced = fencedLines(lines.map(expandTabs));
	const boxes = items.filter((item) => CHECK_BOX.test(item)).length;
	const first = lines.findIndex((line, i) => !fenced.has(i) && /^\s*(?:\d+\.|[*+-]) +\[[ xX]\] /.test(line));
	if (boxes && first >= 0) checks.push({ line: first + 1, kind: 'warn', message: `Only GitHub makes check boxes of {{[ ]}} and {{[x]}}. NetBox shows the brackets${boxes > 1 ? `, here and in ${pluralCount(boxes - 1, 'other item')}` : ''}.` });
	if (!/https?:\/\//.test(shown)) return checks;
	lines.forEach((line, i) => {
		if (fenced.has(i)) return;
		const found = plainAddresses(line).filter(({ start, end }) => shown.includes(line.slice(start, end).split('&')[0]));
		if (!found.length) return;
		const many = found.length > 1;
		checks.push({
			line: i + 1,
			kind: 'warn',
			message: `NetBox shows ${many ? 'these web addresses' : 'this web address'} as text and not as ${many ? 'links' : 'a link'}. GitHub makes ${many ? 'links' : 'a link'} by itself.`,
			fix: {
				label: many ? 'Make them links' : 'Make it a link',
				apply: editLines((all) => {
					for (const { start, end } of found.toReversed()) all[i] = `${all[i].slice(0, start)}<${all[i].slice(start, end)}>${all[i].slice(end)}`;
				}),
			},
		});
	});
	return checks;
}

// A line that opens fenced code which no line closes.
function openFence(text: string): Check | undefined {
	const lines = text.split('\n').map(expandTabs);
	const fenced = fencedLines(lines);
	const at = lines.findIndex((line, i) => !fenced.has(i) && /^(?:`{3,}[^`]*|~{3,}[^~]*)$/.test(line));
	if (at < 0) return undefined;
	const fence = /^[`~]+/.exec(lines[at])![0];
	return { line: at + 1, kind: 'warn', message: `The code block that starts here is not closed, so NetBox shows its lines as text. Put {{${fence}}} on a line of its own after the last one.` };
}

// Cells from a spreadsheet that were not made into a table when they were pasted, mostly because the
// rows do not have as many cells each. show output and code hold tabs too, so it is only offered.
function tabChecks(text: string): Check[] {
	const lines = text.split('\n');
	const holdsTab = (line: string) => line.trim().includes('\t');
	return textBlocks(text).flatMap(({ from, lines: { length } }): Check[] => {
		const raw = lines.slice(from, from + length);
		if (length < 2 || !holdsTab(raw[0]) || raw.filter(holdsTab).length * 2 < length || raw.some((line) => /^(?:\t| {4}|#|>| {0,3}(?:\d+\.|[*+-])\s)/.test(line) || hasPipe(line))) return [];
		const rows = readClipboard(raw.join('\n'))!;
		const columns = Math.max(...rows.map((row) => row.length));
		return [
			{
				line: from + 1,
				kind: 'warn',
				message: `The ${length} lines from here hold tabs, as cells copied from a spreadsheet do. As text they run together.`,
				fix: { label: 'Make them a table', ask: true, apply: editLines((all) => all.splice(from, length, ...tableLines({ indent: '', aligns: Array.from({ length: columns }, () => ''), rows }))) },
			},
		];
	});
}

export const fixAll = (text: string, check: (text: string) => Check[]): string => {
	// One at a time, as each fix can move the lines of the next.
	for (let i = 0; i < 500; i++) {
		const [next] = fixable(check(text));
		const fixed = next?.fix?.apply(text);
		if (fixed === undefined || fixed === text) break;
		text = fixed;
	}
	return text;
};
