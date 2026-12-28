import { describe, expect, it } from 'vitest';
import { showCell, splitRow, writeCell } from '../src/lib/markdown/cells';
import { checkText, fixAll } from '../src/lib/markdown/checks';
import { MARKDOWN_SAMPLES } from '../src/lib/markdown/examples';
import { render, type View } from '../src/lib/markdown/render';
import * as t from '../src/lib/markdown/table';
import fixture from './fixtures/markdown-netbox.json';

type Tree = string | [tag: string, attrs: Record<string, string>, children: Tree[]];

const INLINE = ['a', 'code', 'del', 'em', 'img', 'strong'];
const ENTITIES: Record<string, string> = { '&lt;': '<', '&amp;': '&' };

// A browser shows any run of spaces and line breaks as one space, and none beside a block; <em> in <strong>
// looks like <strong> in <em>.
function tidy(children: Tree[], pre = false): Tree[] {
	const joined: Tree[] = [];
	for (const child of children) {
		const before = joined.at(-1);
		if (typeof child === 'string' && typeof before === 'string') joined[joined.length - 1] = before + child;
		else joined.push(child);
	}
	const block = (node: Tree | undefined) => node === undefined || (typeof node !== 'string' && !INLINE.includes(node[0]));
	return joined.flatMap((node, i): Tree[] => {
		if (typeof node !== 'string') {
			const [tag, attrs, inside] = [node[0], node[1], tidy(node[2], pre || node[0] === 'pre')];
			const only = inside[0];
			if (tag === 'em' && inside.length === 1 && typeof only !== 'string' && only[0] === 'strong') return [['strong', {}, [['em', {}, only[2]]]]];
			return [[tag, attrs, inside]];
		}
		let text = node;
		if (!pre) {
			text = text.replace(/\s+/g, ' ');
			if (block(joined[i - 1])) text = text.trimStart();
			if (block(joined[i + 1])) text = text.trimEnd();
		}
		return text ? [text] : [];
	});
}

const treeOf = (view: View | string): Tree => (typeof view === 'string' ? view : view.tag === '#entity' ? ENTITIES[view.children[0] as string] : [view.tag, view.attrs, view.children.map(treeOf)]);
const shown = (text: string) => tidy(render(text).blocks.map(treeOf));
const checks = (text: string) => checkText(text, render(text));
const plain = (message: string) => message.replace(/\{\{|\}\}/g, '');
const messages = (text: string) => checks(text).map((c) => `${c.line} ${plain(c.message)}`);
const T = '| A | B |\n|---|---|\n| 1 | 2 |';
const tableCount = (text: string) => JSON.stringify(render(text).blocks).split('"table"').length - 1;

describe('render', () => {
	it.each((fixture as [string, Tree[]][]).map(([text, tree]) => [JSON.stringify(text), text, tree] as const))('shows %s as NetBox does', (_, text, tree) => {
		expect(shown(text)).toEqual(tidy(tree));
	});
	it('names the tags NetBox takes out, and says when there is HTML it does not apply', () => {
		expect(render('a <vlan-id> b').removed).toEqual(['<vlan-id>']);
		expect(render('`<vlan-id>` a<br>b')).toMatchObject({ removed: [], html: false });
		expect(render('<b>a</b>').html).toBe(true);
	});
	it('gives no address for a scheme NetBox does not allow', () => {
		for (const text of ['[a](javascript:alert(1))', '[a](java\tscript:x)', '[a](data:text/html,x)', '<javascript://x>', '[a][r]\n\n[r]: javascript:x']) expect(JSON.stringify(render(text)), text).not.toContain('href');
	});
	it('takes deep nesting without failing', () => {
		expect(() => render('> '.repeat(3000) + 'a')).not.toThrow();
		expect(() => render(Array.from({ length: 300 }, (_, i) => `${' '.repeat(i * 4)}- a`).join('\n'))).not.toThrow();
		expect(() => render('*a '.repeat(3000) + 'b* '.repeat(3000))).not.toThrow();
	});
});

describe('cells', () => {
	it('splits a line at each | that is not escaped or in code', () => {
		expect(splitRow('| a \\| b | `c|d` | e |', true)).toEqual([' a \\| b ', ' `c|d` ', ' e ']);
		expect(splitRow('a | b', false)).toEqual(['a ', ' b']);
	});
	it('writes what the grid shows so that it stays one cell', () => {
		expect(writeCell('a | b')).toBe('a \\| b');
		expect(writeCell('`a | b`')).toBe('`a | b`');
		expect(writeCell('a\nb')).toBe('a<br>b');
		expect(writeCell('5` wide')).toBe('5\\` wide');
		expect(showCell('a \\| b')).toBe('a | b');
	});
	it('gives back any cells after they were written and read again', () => {
		const pieces = ['a', '10.0.0.0/8', '|', '`', '``', '\\', '\\|', ' ', '`x`', '`a|b`', '<br>', '2001:db8::1'];
		let seed = 7;
		const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
		for (let run = 0; run < 3000; run++) {
			const rows = Array.from({ length: 3 }, () => Array.from({ length: 3 }, () => Array.from({ length: pick(5) }, () => pieces[pick(pieces.length)]).join('').trim()));
			for (const lineUp of [false, true]) {
				const text = t.tableLines({ indent: '', aligns: ['', 'center', 'right'], rows }, lineUp).join('\n');
				const [table] = t.findTables(text);
				expect(table.rows.map((row) => row.length), text).toEqual([3, 3, 3]);
				expect(table.aligns).toEqual(['', 'center', 'right']);
				// Once more changes nothing: an edit in one cell leaves the others as they were.
				expect(t.replaceTable(text, table, lineUp)).toBe(text);
			}
		}
	});
});

describe('tables in a text', () => {
	const text = `Intro\n\n${T}\n\n\`\`\`\n${T}\n\`\`\`\n\n${T.replace('A', 'C')}\nend`;
	it('finds them, and none in code', () => {
		expect(t.findTables(text).map(({ from, to, rows }) => [from, to, rows[0][0]])).toEqual([[2, 5, 'A'], [12, 15, 'C']]);
		expect(t.findTables(T.replace(/^/gm, '    '))).toEqual([]);
	});
	it('finds one in a list item and keeps its indent', () => {
		const list = `- a\n\n${T.replace(/^/gm, '    ')}`;
		const [table] = t.findTables(list);
		expect(t.replaceTable(list, t.setCell(1, 0, 'x')(table))).toBe(list.replace('| 1', '| x'));
	});
	it('changes only the lines of the table that was edited', () => {
		const [first] = t.findTables(text);
		expect(t.replaceTable(text, t.setCell(1, 1, '9')(first))).toBe(text.replace('| 1 | 2 |', '| 1 | 9 |'));
	});
	it('leaves the simple example as it is when a table is written back unchanged', () => {
		const { config } = MARKDOWN_SAMPLES[0];
		for (const table of t.findTables(config)) expect(t.replaceTable(config, table)).toBe(config);
	});
	it('keeps cells past the heading', () => {
		const [table] = t.findTables('| A | B |\n|---|---|\n| 1 | 2 | 3 |');
		expect(t.tableLines(table)).toContain('| 1 | 2 | 3 |');
	});
	it('leaves a line of text right under the table as it was', () => {
		const under = `${T}\nPorts 4 to 8 are free.`;
		const [table] = t.findTables(under);
		expect(table.rows).toHaveLength(2);
		const edited = t.replaceTable(under, t.setCell(1, 0, 'x')(table));
		expect(edited).toBe(under.replace('| 1', '| x'));
		expect(fixAll(edited, checks)).toBe(edited.replace('\nPorts', '\n\nPorts'));
		// Between two rows it is one of them, as NetBox has it.
		expect(t.findTables(`${T}\ntext\n| 3 | 4 |`)[0].rows).toHaveLength(4);
	});
	it('keeps two tables with no blank line between them apart', () => {
		const text = `${T}\n${T.replace('A', 'C')}\nend`;
		const tables = t.findTables(text);
		expect(tables.map(({ from, to, rows }) => [from, to, rows[0][0]])).toEqual([[0, 3, 'A'], [3, 6, 'C']]);
		expect(t.replaceTable(text, t.setCell(1, 0, 'x')(tables[1]))).toBe(text.replace(/1(?=[^1]*$)/, 'x'));
		// A row of single dashes stands for empty cells.
		expect(t.findTables(`${T}\n| - | - |`)).toHaveLength(1);
	});
	it('gives the cells past the heading the column added there', () => {
		const [table] = t.findTables('| A | B |\n|---|---|\n| 1 | 2 | 3 |\n| 4 | 5 |');
		expect(t.tableLines(t.addColumn(1)(table))).toEqual(['| A | B |  |', '|---|---|---|', '| 1 | 2 | 3 |', '| 4 | 5 |  |']);
		expect(t.addColumn(0)(table).rows[1]).toEqual(['1', '', '2', '3']);
	});
	it('takes one out, with a blank line', () => {
		const [first] = t.findTables(text);
		expect(t.removeTable(text, first)).toBe(text.replace(`${T}\n\n`, ''));
		expect(t.removeTable(T, t.findTables(T)[0])).toBe('');
	});
	it('finds the table and the row a change was in', () => {
		const tables = t.findTables(text);
		const other = t.replaceTable(text, t.setCell(1, 1, '9')(tables[1]));
		expect(t.tableAt(other, t.findTables(other), t.changedPart(text, other))).toEqual({ index: 1, row: 1 });
		const outside = text.replace('Intro', 'In');
		expect(t.tableAt(outside, t.findTables(outside), t.changedPart(text, outside))).toBeNull();
		expect(t.changedPart('aa', 'aaa')).toEqual({ start: 2, end: 3 });
		expect(t.changedPart('aaa', 'aa')).toEqual({ start: 2, end: 2 });
	});
	it('lines up the columns, and takes it back', () => {
		const lined = t.lineUpAll('| A | Name |\n|---:|:---:|\n| 10 | x |', true);
		expect(lined).toBe('|   A | Name |\n| --: | :--: |\n|  10 |  x   |');
		expect(t.lineUpAll(lined, false)).toBe('| A | Name |\n|---:|:---:|\n| 10 | x |');
	});
	it('sees which table is lined up', () => {
		const lined = (text: string) => t.isLinedUp(text, t.findTables(text)[0]);
		for (const text of ['| Port    | VLAN |\n| ------- | ---- |\n| Te1/0/1 | 10   |', '| Port    | VLAN |\n|---------|------|\n| Te1/0/1 | 10   |', 'Port    | VLAN\n------- | ----\nTe1/0/1 | 10']) expect(lined(text), text).toBe(true);
		for (const text of [T, '| Port | VLAN |\n|---|---|\n| Te1/0/1 |  |']) expect(lined(text), text).toBe(false);
		expect(t.allLinedUp(t.lineUpAll(`${T}\n\n${T}`, true))).toBe(true);
		expect(t.allLinedUp('no table')).toBe(false);
	});
});

describe('edits', () => {
	const [table] = t.findTables(T);
	const lines = (change: (x: t.Table) => t.Table, from = table) => t.tableLines(change(from)).join('\n');
	it('adds, moves and removes rows and columns', () => {
		expect(lines(t.addRow(1))).toBe(`${T}\n|  |  |`);
		expect(lines(t.addColumn(0))).toBe('| A |  | B |\n|---|---|---|\n| 1 |  | 2 |');
		expect(lines(t.moveColumn(0, 1))).toBe('| B | A |\n|---|---|\n| 2 | 1 |');
		expect(lines(t.removeColumn(0))).toBe('| B |\n|---|\n| 2 |');
		expect(lines(t.removeRow(1))).toBe('| A | B |\n|---|---|');
		expect(lines(t.moveRow(1, 2), t.fillCells(2, 0, [['3', '4']])(table))).toBe('| A | B |\n|---|---|\n| 3 | 4 |\n| 1 | 2 |');
		expect(lines(t.setAlign(1, 'right'))).toContain('|---|---:|');
	});
	it('puts a column in code and takes it out again', () => {
		const code = t.toggleCode(1)(table);
		expect(code.rows).toEqual([['A', 'B'], ['1', '`2`']]);
		expect(t.columnIsCode(code, 1)).toBe(true);
		expect(t.toggleCode(1)(code).rows).toEqual(table.rows);
		expect(t.columnIsCode(t.setCell(1, 1, '`a` and `b`')(table), 1)).toBe(false);
	});
	it('swaps rows and columns, and back', () => {
		const wide = t.fillCells(0, 0, [['A', 'B', 'C'], ['1', '2', '3']])(table);
		expect(t.transpose(wide).rows).toEqual([['A', '1'], ['B', '2'], ['C', '3']]);
		expect(t.transpose(t.transpose(wide)).rows).toEqual(wide.rows);
		// A cell past the heading, which NetBox does not show, is not lost.
		const [extra] = t.findTables('| A | B |\n|---|---|\n| 1 | 2 | 3 |');
		expect(lines(t.transpose, extra)).toBe('| A | 1 |\n|---|---|\n| B | 2 |\n|  | 3 |');
	});
	it('puts the first row or column in bold and takes it out again', () => {
		const row = t.toggleBold('row')(table);
		expect(row.rows).toEqual([['**A**', '**B**'], ['1', '2']]);
		expect([t.isBold(row, 'row'), t.isBold(row, 'column')]).toEqual([true, false]);
		expect(t.toggleBold('row')(row).rows).toEqual(table.rows);
		expect(t.toggleBold('column')(table).rows).toEqual([['**A**', 'B'], ['**1**', '2']]);
		// One that would not come out bold is left as it is.
		const odd = t.setCell(0, 0, 'a*b')(table);
		expect(t.toggleBold('row')(odd).rows[0]).toEqual(['a*b', '**B**']);
		expect(t.canToggleBold(t.toggleBold('row')(odd), 'row')).toBe(false);
	});
	it('shows as bold what it made bold', () => {
		for (const cell of ['a', 'a b', '`a|b`', '10.0.0.0/8', '(a)', 'a_b', 'a<br>b', '2001:db8::1', '"a"', '`a`, `b`', '<https://a.example>', '#']) {
			const made = t.toggleBold('column')(t.setCell(1, 0, cell)(table));
			expect(made.rows[1][0]).toBe(`**${cell}**`);
			expect(JSON.stringify(render(t.tableLines(made).join('\n'))).split('"strong"').length - 1, cell).toBe(2);
		}
	});
	it('keeps bold and code apart in one cell', () => {
		const both = t.toggleCode(0)(t.toggleBold('column')(table));
		expect(both.rows).toEqual([['**A**', 'B'], ['**`1`**', '2']]);
		expect(t.columnIsCode(both, 0)).toBe(true);
		expect(t.toggleCode(0)(both).rows[1][0]).toBe('**1**');
		expect(t.toggleBold('column')(both).rows[1][0]).toBe('`1`');
	});
	it('numbers the rows, and keeps the count when rows change', () => {
		const numbered = t.toggleNumbers(t.addRow(1)(table));
		expect(numbered.rows.map((row) => row[0])).toEqual(['#', '1', '2']);
		expect(t.toggleNumbers(numbered).rows).toEqual([['A', 'B'], ['1', '2'], ['', '']]);
		const first = (change: (x: t.Table) => t.Table, from = numbered) => t.keepNumbers(change)(from).rows.map((row) => row[0]);
		expect(first(t.addRow(0))).toEqual(['#', '1', '2', '3']);
		expect(first(t.removeRow(1))).toEqual(['#', '1']);
		expect(first(t.moveRow(1, 2))).toEqual(['#', '1', '2']);
		expect(first(t.addRow(0), t.toggleBold('column')(numbered))).toEqual(['**#**', '**1**', '**2**', '**3**']);
		// Not numbers of ours: left alone.
		expect(first(t.removeRow(1), t.setCell(1, 0, '9')(numbered))).toEqual(['#', '2']);
	});
	it('says where a column can be put in code', () => {
		expect(t.canToggleCode(table, 1)).toBe(true);
		expect(t.canToggleCode(t.setCell(1, 1, '`a`, `b`')(table), 1)).toBe(false);
		expect(t.canToggleCode(t.setCell(1, 1, '')(table), 1)).toBe(false);
	});
	it('counts the cells a paste writes over, without the one pasted into', () => {
		expect(t.overwritten(table, 0, 0, [['x', 'y'], ['1', '']])).toBe(2);
		expect(t.overwritten(table, 1, 1, [['x'], ['y']])).toBe(0);
	});
	it('fills cells and grows the table to hold them', () => {
		expect(t.fillCells(1, 1, [['a', 'b'], ['c', 'd']])(table).rows).toEqual([['A', 'B', ''], ['1', 'a', 'b'], ['', 'c', 'd']]);
	});
});

describe('cells from a spreadsheet', () => {
	it('reads tabs, quotes and line breaks in a cell', () => {
		expect(t.readClipboard('A\tB\r\n"a\nb"\t"say ""x"""\r\n')).toEqual([['A', 'B'], ['a\nb', 'say "x"']]);
		expect(t.readClipboard('"5\tb')).toEqual([['"5', 'b']]);
		expect(t.readClipboard('plain text')).toBeNull();
	});
	it('takes only even rows for a table', () => {
		expect(t.clipboardTable('A\tB\n1\t')).toEqual([['A', 'B'], ['1', '']]);
		expect(t.clipboardTable('A\tB\n1')).toBeNull();
	});
	it('puts a table into a text with blank lines round it', () => {
		expect(t.insertBlock('a\nb', 1, 2, 'X').text).toBe('a\n\nX\n\nb');
		expect(t.insertBlock('a', 1, 1, 'X').text).toBe('a\n\nX');
		expect(t.insertBlock('a\n\n\n\nb', 3, 3, 'X').text).toBe('a\n\nX\n\nb');
		expect(t.insertBlock('', 0, 0, 'X').text).toBe('X');
	});
});

describe('checks', () => {
	it('says nothing about the simple example', () => expect(messages(MARKDOWN_SAMPLES[0].config)).toEqual([]));

	it.each([
		['text above', `text\n${T}`, 2, 'text right above', `text\n\n${T}`],
		['text below', `${T}\ntext`, 4, 'has no |', `${T}\n\ntext`],
		['two tables', `${T}\n${T}`, 4, 'Another table', `${T}\n\n${T}`],
		['long dashes', '| A | B |\n|—|—|\n| 1 | 2 |', 2, 'another kind', T],
		['too few dashes', '| A | B |\n|---|\n| 1 | 2 |', 2, '2 cells and the line under it 1', T],
		['no dashes', '| A | B |\n| 1 | 2 |', 1, 'is missing', T],
		['a list under text', 'text\n- a\n- b', 2, 'list has text', 'text\n\n- a\n- b'],
		['a list in a list', '- a\n  - b\n    - c\n- d', 2, 'indented by 2 spaces', '- a\n    - b\n        - c\n- d'],
		['a name in <>', 'vlan <vlan-id> `<vlan-id>`', 1, 'HTML tag', 'vlan &lt;vlan-id> `<vlan-id>`'],
		['a web address', '(see https://example.com/a_(b)?x=1&y=2).', 1, 'as text and not as a link', '(see <https://example.com/a_(b)?x=1&y=2>).'],
		['two web addresses in a table', '| A | B |\n|---|---|\n| http://a.example | **https://b.example** |', 3, 'these web addresses', '| A | B |\n|---|---|\n| <http://a.example> | **<https://b.example>** |'],
		['an escaped | in code', '| A | B |\n|---|---|\n| `a\\|b` | 2 |', 3, 'backslash', '| A | B |\n|---|---|\n| `a|b` | 2 |'],
	])('finds and fixes %s', (_, text, line, words, fixed) => {
		const [first] = checks(text);
		expect(first.line).toBe(line);
		expect(plain(first.message)).toContain(words);
		expect(fixAll(text, checks)).toBe(fixed);
	});

	it('names cells that are not shown, and leaves them to the visitor', () => {
		const text = '| A | B |\n|---|---|\n| 1 | 2 | 3 |\n| 1 |';
		expect(messages(text)).toEqual([expect.stringMatching(/^3 This row has 3 cells and the heading 2/)]);
		expect(fixAll(text, checks)).toBe(text);
		const fixed = checks(text)[0].fix!.apply(text);
		expect(fixed).toBe('| A | B |  |\n|---|---|---|\n| 1 | 2 | 3 |\n| 1 |  |  |');
		expect(messages(fixed)).toEqual([]);
		const two = '| A | B |\n|---|---|\n| 1 | 2 | | 4 |  |';
		expect(checks(checks(two)[0].fix!.apply(two))).toEqual([]);
	});
	it('names backticks that take a |', () => expect(messages('| A | B |\n|---|---|\n| a` | b` |')[0]).toContain('pair up'));
	it('notes a | in code, which GitHub reads in another way', () => expect(checks('| A | B |\n|---|---|\n| `a|b` | 2 |')).toMatchObject([{ kind: 'note', line: 3 }]));
	it.each([`## H\n${T}`, `text\n\n---\n${T}`, `\`\`\`\ntext\n${T}\n\`\`\``, `    text\n    ${T}`, 'a - b\nc | d', '- a\n- b\ntext', '- a\n    - b', '1. a\n2. b', '> a\n> b', 'Term\n: meaning', '| a pipe', '- a\n\n  b'])('says nothing about %j', (text) => {
		expect(messages(text)).toEqual([]);
	});

	it.each(['[a](https://example.com)', '<https://example.com>', '`https://example.com`', '[r]\n\n[r]: https://example.com', '[https://example.com](https://example.com)', '```\nhttps://example.com\n```', '<a href="https://example.com">a</a>', '- [link] a', 'Port\tDesc', '```\na\tb\nc\td\n```', '- a\tb\n- c\td'])('says nothing about %j either', (text) => {
		expect(messages(text)).toEqual([]);
	});
	it('makes a link NetBox shows of each web address it fixes', () => {
		for (const text of ['https://a.example/x', 'see https://a.example/b?c=1&d=2, or', '- *https://a.example*', "'https://a.example/_x_/'"]) {
			const fixed = fixAll(text, checks);
			if (fixed !== text) expect(JSON.stringify(render(fixed)), text).toContain('"href":"https://a.example');
		}
		expect(fixAll('- *https://a.example*', checks)).toBe('- *<https://a.example>*');
	});
	it('names check boxes once', () => {
		expect(messages('- [ ] a\n- [x] b\n- c')).toEqual([expect.stringMatching(/^1 Only GitHub makes check boxes.*1 other item/)]);
	});
	it('names a code block that is not closed, and nothing after it', () => {
		expect(messages('text\n- a\n\n```\ntext\n' + T)).toEqual([expect.stringMatching(/^2 /), expect.stringMatching(/^4 The code block/)]);
		expect(messages('```\na\n```')).toEqual([]);
	});
	it('offers a table for uneven lines with tabs, outside "Fix all"', () => {
		const text = 'Port\tDesc\nGi1\nGi2\tx\ty';
		const [check] = checks(text);
		expect(check).toMatchObject({ line: 1, fix: { ask: true } });
		expect(fixAll(text, checks)).toBe(text);
		expect(check.fix!.apply(text)).toBe('| Port | Desc |  |\n|---|---|---|\n| Gi1 |  |  |\n| Gi2 | x | y |');
	});
	it('agrees with the preview: what is fixed shows as a table', () => {
		for (const text of [`text\n${T}`, `${T}\n${T}`, '| A | B |\n|---|\n| 1 | 2 |', '| A | B |\n| 1 | 2 |']) expect(tableCount(fixAll(text, checks)), text).toBe(tableCount(text) + 1);
	});
	it('leaves one row to the visitor in the example with faults', () => {
		const { config } = MARKDOWN_SAMPLES[1];
		expect(checks(config).map((c) => [c.line, c.kind])).toEqual([[3, 'warn'], [7, 'warn'], [8, 'warn'], [14, 'note'], [15, 'warn'], [18, 'warn']]);
		const fixed = fixAll(config, checks);
		expect(checks(fixed).filter((c) => c.kind === 'warn')).toHaveLength(1);
	});
	it('never changes a table NetBox shows', () => {
		for (const [text] of fixture as [string, Tree[]][]) expect(tableCount(fixAll(text, checks)), JSON.stringify(text)).toBeGreaterThanOrEqual(tableCount(text));
	});
});
