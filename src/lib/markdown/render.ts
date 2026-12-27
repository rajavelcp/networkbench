// Reads Markdown as NetBox does, for the Markdown table editor's preview: NetBox renders its
// comments with Python-Markdown and the extensions tables, fenced_code, def_list and one of its own
// for ~~struck~~ text (render_markdown in netbox/utilities/templatetags/builtins/filters.py), then
// keeps only the tags on its list. The result is a tree, never a string of HTML, so nothing
// in a paste can run on this page. tests/fixtures/markdown-netbox.json holds what NetBox's own code gives
// for the same texts.
//
// Raw HTML is the part left out: <br> is a line break, the tags NetBox keeps are shown as they are
// written, and the ones it removes are left out and named in `removed`.

/*! The block and link rules follow Python-Markdown, https://python-markdown.github.io/

BSD 3-Clause License

Copyright 2007, 2008 The Python Markdown Project (v. 1.7 and later)
Copyright 2004, 2005, 2006 Yuri Takhteyev (v. 0.2-1.6b)
Copyright 2004 Manfred Stienstra (the original version)

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
*/
import { endBorder, isSeparator, separatorAligns, splitRow } from './cells';

export interface View {
	// An HTML tag; "#entity", whose text is a character reference to decode; or "#html", a tag of the
	// visitor's own that is shown as written.
	tag: string;
	attrs: Record<string, string>;
	children: (View | string)[];
}

export interface Rendered {
	blocks: View[];
	// Tags NetBox takes out, as written: <vlan-id> and the like.
	removed: string[];
	// Whether the text holds HTML that NetBox would apply and this preview does not.
	html: boolean;
}

// HTML_ALLOWED_TAGS in netbox/utilities/constants.py.
const KEPT_TAGS = new Set('a b blockquote br code dd del div dl dt em h1 h2 h3 h4 h5 h6 hr i img li ol p pre strong table tbody td th thead tr ul'.split(' '));
// The default of NetBox's ALLOWED_URL_SCHEMES; an administrator can change it.
const SCHEMES = new Set('file ftp ftps http https irc mailto sftp ssh tel telnet tftp vnc xmpp'.split(' '));

const TAB = 4;
const INDENT = ' '.repeat(TAB);
// Quotes and lists nested deeper than this are read as text.
const MAX_DEPTH = 40;

const STX = '\u0002';
const ETX = '\u0003';

// An element while it is built, as in Python's ElementTree: text before the children, and `tail`,
// the text after it inside its parent.
interface El {
	tag: string;
	attrs: Record<string, string>;
	text: string;
	// Text that takes no more formatting, as in code.
	raw?: boolean;
	tail: string;
	children: El[];
}

const el = (tag: string, text = '', raw = false): El => ({ tag, attrs: {}, text, raw, tail: '', children: [] });
const last = (parent: El): El | undefined => parent.children.at(-1);
const add = (parent: El, child: El) => (parent.children.push(child), child);

export const expandTabs = (line: string) => {
	if (!line.includes('\t')) return line;
	let out = '';
	for (const char of line) out += char === '\t' ? ' '.repeat(TAB - (out.length % TAB)) : char;
	return out;
};

// Fenced code, which has to start at the line's edge and be closed by the same fence.
export const FENCE = /^(~{3,}|`{3,}) *(?:\{[^\n]*\}|(?:\.?[\w#.+-]*) *(?:hl_lines=(?:"[^"\n]*"|'[^'\n]*') *)?)\n([\s\S]*?)(?<=\n)\1 *$/gm;

const ITEM = /^ {0,3}(?:\d+\.|[*+-]) +(.*)/;
const NESTED_ITEM = /^ {4,7}(?:\d+\.|[*+-]) +.*/;
const ORDERED = /^ {0,3}\d+\. +/;
const BULLET = /^ {0,3}[*+-] +/;
const HASH = /(?:^|\n)(#{1,6})((?:\\.|[^\\#]|#+(?=[^#\n]))*?)#*(?:\n|$)/;
const SETEXT = /^.*\n(?:=+|-+) *(?:\n|$)/;
const RULE = /^ {0,3}(?=((?:-+ {0,2}){3,}|(?:_+ {0,2}){3,}|(?:\*+ {0,2}){3,}))\1 *$/m;
const DEFINITION = /(?:^|\n) {0,3}: {1,3}(.*?)(?:\n|$)/;
const QUOTE = /(?:^|\n) {0,3}> ?(.*)/;
const REFERENCE = /^ {0,3}\[([^[\]]*)\]: *(?:\n *)?(\S+) *(?:\n *)?(?:(["'])(.*)\3 *|\((.*)\) *)?$/gm;

const LISTS = ['ul', 'ol'];
type State = 'list' | 'looselist' | 'detabbed' | 'blockquote';

class Blocks {
	readonly root = el('div');
	readonly references = new Map<string, { href: string; title: string }>();
	private readonly states: State[] = [];
	private depth = 0;

	private is(state: State) {
		return this.states.at(-1) === state;
	}

	private within(state: State, run: () => void) {
		this.states.push(state);
		run();
		this.states.pop();
	}

	chunk(parent: El, text: string) {
		this.parse(parent, text.split('\n\n'));
	}

	private parse(parent: El, blocks: string[]) {
		this.depth++;
		while (blocks.length) this.next(parent, blocks);
		this.depth--;
	}

	private next(parent: El, blocks: string[]) {
		const block = blocks.shift()!;
		const nest = this.depth < MAX_DEPTH;
		const indented = block.startsWith(INDENT);
		const inside = (items: string[], lists: string[]) => items.includes(parent.tag) || lists.includes(last(parent)?.tag ?? '');
		if (!block || block.startsWith('\n')) this.empty(parent, block, blocks);
		else if (indented && nest && !this.is('detabbed') && inside(['li'], LISTS)) this.indented(parent, block, ['li'], LISTS);
		else if (indented && nest && !this.is('detabbed') && inside(['dd', 'li'], ['dl', ...LISTS])) this.indented(parent, block, ['dd', 'li'], ['dl', ...LISTS]);
		else if (indented) this.code(parent, block, blocks);
		else if (isTableStart(block.split('\n'))) table(parent, block);
		else if (HASH.test(block)) this.heading(parent, block, blocks);
		else if (SETEXT.test(block)) underlined(parent, block, blocks);
		else if (RULE.test(block)) this.rule(parent, block, blocks);
		else if (nest && ORDERED.test(block)) this.list(parent, block, 'ol');
		else if (nest && BULLET.test(block)) this.list(parent, block, 'ul');
		else if (nest && DEFINITION.test(block) && this.definition(parent, block, blocks)) return;
		else if (nest && QUOTE.test(block)) this.quote(parent, block);
		else if (!this.reference(block, blocks)) this.paragraph(parent, block);
	}

	private empty(parent: El, block: string, blocks: string[]) {
		if (block.length > 1) blocks.unshift(block.slice(1));
		const code = last(parent)?.tag === 'pre' && last(parent)!.children[0];
		if (code) code.text += block ? '\n' : '\n\n';
	}

	private code(parent: El, block: string, blocks: string[]) {
		const [code, rest] = detab(block);
		const before = last(parent);
		if (before?.tag === 'pre' && before.children.length) before.children[0].text += `\n${code.trimEnd()}\n`;
		else add(add(parent, el('pre')), el('code', `${code.trimEnd()}\n`, true));
		if (rest) blocks.unshift(rest);
	}

	// A block indented under a list belongs to its last item.
	private indented(parent: El, block: string, items: string[], lists: string[]) {
		const levels = Math.floor(/^ */.exec(block)![0].length / TAB);
		let level = this.is('list') ? 1 : 0;
		let target = parent;
		while (levels > level) {
			const child = last(target);
			if (!child || ![...items, ...lists].includes(child.tag)) break;
			if (lists.includes(child.tag)) level++;
			target = child;
		}
		const text = looseDetab(block, level);
		this.within('detabbed', () => {
			const child = last(target);
			if (items.includes(parent.tag)) this.parse(lists.includes(last(parent)?.tag ?? '') ? last(parent)! : parent, [text]);
			else if (items.includes(target.tag)) this.parse(target, [text]);
			else if (child && items.includes(child.tag)) {
				textToParagraph(child);
				this.chunk(child, text);
			} else this.parse(add(target, el(items[0])), [text]);
		});
	}

	private heading(parent: El, block: string, blocks: string[]) {
		const match = HASH.exec(block)!;
		const before = block.slice(0, match.index);
		let after = block.slice(match.index + match[0].length);
		if (before) this.parse(parent, [before]);
		add(parent, el(`h${match[1].length}`, match[2].trim()));
		if (!after) return;
		if (this.is('looselist')) after = looseDetab(after);
		blocks.unshift(after);
	}

	private rule(parent: El, block: string, blocks: string[]) {
		const match = RULE.exec(block)!;
		const before = block.slice(0, match.index).replace(/\n+$/, '');
		const after = block.slice(match.index + match[0].length).replace(/^\n+/, '');
		if (before) this.parse(parent, [before]);
		add(parent, el('hr'));
		if (after) blocks.unshift(after);
	}

	private list(parent: El, block: string, tag: string) {
		const items = listItems(block);
		const before = last(parent);
		let list: El;
		if (before && LISTS.includes(before.tag)) {
			list = before;
			const item = last(list)!;
			textToParagraph(item);
			const child = last(item);
			if (child?.tail) {
				const tail = child.tail.trimStart();
				child.tail = '';
				add(item, el('p', tail));
			}
			this.within('looselist', () => this.parse(add(list, el('li')), [items.shift()!]));
		} else list = LISTS.includes(parent.tag) ? parent : add(parent, el(tag));
		this.within('list', () => {
			for (const item of items) this.parse(item.startsWith(INDENT) && list.children.length ? last(list)! : add(list, el('li')), [item]);
		});
	}

	private definition(parent: El, block: string, blocks: string[]): boolean {
		const match = DEFINITION.exec(block)!;
		let terms = block.slice(0, match.index).split('\n').map((t) => t.trim()).filter(Boolean);
		const after = block.slice(match.index + match[0].length);
		const [inside, rest] = /^ {0,3}[^ :]/.test(after) ? [after, ''] : detab(after);
		const text = inside ? `${match[1]}\n${inside}` : match[1];
		let before = last(parent);
		let state: State = 'list';
		if (!terms.length && !before) return false;
		if (!terms.length && before!.tag === 'p') {
			state = 'looselist';
			terms = before!.text.split('\n');
			parent.children.pop();
			before = last(parent);
		}
		let list: El;
		if (before?.tag === 'dl') {
			list = before;
			if (!terms.length && last(list)?.tag === 'dd' && last(list)!.children.length) state = 'looselist';
		} else list = add(parent, el('dl'));
		for (const term of terms) add(list, el('dt', term));
		this.within(state, () => this.parse(add(list, el('dd')), [text]));
		if (rest) blocks.unshift(rest);
		return true;
	}

	private quote(parent: El, block: string) {
		const start = QUOTE.exec(block)!.index;
		this.parse(parent, [block.slice(0, start)]);
		const text = block
			.slice(start)
			.split('\n')
			.map((line) => (line.trim() === '>' ? '' : (/^ {0,3}> ?(.*)/.exec(line)?.[1] ?? line)))
			.join('\n');
		const before = last(parent);
		const quote = before?.tag === 'blockquote' ? before : add(parent, el('blockquote'));
		this.within('blockquote', () => this.chunk(quote, text));
	}

	// Link targets on their own lines, [name]: address. True when the block held any.
	private reference(block: string, blocks: string[]): boolean {
		let start = -1;
		let end = 0;
		for (const match of block.matchAll(REFERENCE)) {
			if (start < 0) start = end = match.index;
			else if (block.slice(end, match.index).replace(/^\n+|\n+$/g, '') || match[0].includes('\n')) break;
			this.references.set(match[1].trim().toLowerCase(), { href: match[2].replace(/^<+/, '').replace(/>+$/, ''), title: match[4] || match[5] || '' });
			end = match.index + match[0].length;
		}
		if (start < 0) return false;
		if (block.slice(end).trim()) blocks.unshift(block.slice(end).replace(/^\n+/, ''));
		if (block.slice(0, start).trim()) blocks.unshift(block.slice(0, start).replace(/\n+$/, ''));
		return true;
	}

	private paragraph(parent: El, block: string) {
		if (!block.trim()) return;
		if (!this.is('list')) add(parent, el('p', block.trimStart()));
		else {
			const before = last(parent);
			if (before) before.tail += `\n${block}`;
			else parent.text = parent.text ? `${parent.text}\n${block}` : block.trimStart();
		}
	}
}

function textToParagraph(item: El) {
	if (!item.text) return;
	item.children.unshift(el('p', item.text));
	item.text = '';
}

function detab(text: string): [inside: string, rest: string] {
	const lines = text.split('\n');
	const stop = lines.findIndex((line) => !line.startsWith(INDENT) && line.trim());
	const inside = stop < 0 ? lines : lines.slice(0, stop);
	return [inside.map((line) => line.slice(TAB)).join('\n'), stop < 0 ? '' : lines.slice(stop).join('\n')];
}

const looseDetab = (text: string, level = 1) =>
	text
		.split('\n')
		.map((line) => (line.startsWith(' '.repeat(TAB * level)) ? line.slice(TAB * level) : line))
		.join('\n');

function listItems(block: string): string[] {
	const items: string[] = [];
	for (const line of block.split('\n')) {
		const item = ITEM.exec(line);
		if (item) items.push(item[1]);
		else if (NESTED_ITEM.test(line) && !items.at(-1)!.startsWith(INDENT)) items.push(line);
		else items[items.length - 1] += `\n${line}`;
	}
	return items;
}

function underlined(parent: El, block: string, blocks: string[]) {
	const [title, line, ...rest] = block.split('\n');
	add(parent, el(line.startsWith('=') ? 'h1' : 'h2', title.trim()));
	if (rest.join('\n')) blocks.unshift(rest.join('\n'));
}

// Whether a block's first two lines are the heading and separator of a table. A table of one
// column also needs a pipe at an edge of every line.
export function isTableStart(lines: string[]): boolean {
	if (lines.length < 2) return false;
	const header = trimSpaces(lines[0]);
	const border = header.startsWith('|') || endBorder(header);
	const columns = splitRow(header, border).length;
	if (columns === 1 && (!border || !lines.slice(1).every((line) => trimSpaces(line).startsWith('|') || endBorder(trimSpaces(line))))) return false;
	const separator = splitRow(trimSpaces(lines[1]), border);
	return separator.length === columns && isSeparator(separator);
}

const trimSpaces = (line: string) => line.replace(/^ +/, '').replace(/ +$/, '');

function table(parent: El, block: string) {
	const lines = block.split('\n').map(trimSpaces);
	const border = lines[0].startsWith('|') || endBorder(lines[0]);
	const aligns = separatorAligns(splitRow(lines[1], border));
	const row = (section: El, tag: string, cells?: string[]) => {
		const tr = add(section, el('tr'));
		aligns.forEach((align, i) => {
			const cell = add(tr, el(tag, trimSpaces(cells?.[i] ?? '')));
			if (align && cells) cell.attrs.align = align;
		});
	};
	const out = add(parent, el('table'));
	row(add(out, el('thead')), 'th', splitRow(lines[0], border));
	const body = add(out, el('tbody'));
	const rows = lines.slice(2);
	if (!rows.length) row(body, 'td');
	for (const line of rows) row(body, 'td', splitRow(line, border));
}

// ---- Formatting inside a line ----

const ESCAPED = new Set('\\`*_{}[]()>#+-.!|');
const HTML_TAG = /<(?:(\/?[a-zA-Z][^\s"'<>@]*)(?:\s+[^\s"'=<>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>]+))?)*\s*\/?|!--(?:(?!<!--|-->)[\s\S])*--)>/g;
const MARK = new RegExp(`${STX}(\\d+)${ETX}`, 'g');

type Found = { node: El | string; end: number } | { skip: number } | null;
type Rule = { find: RegExp; make: (match: RegExpExecArray, data: string) => Found };

// Each rule in turn replaces what it finds with a mark, so that later ones cannot look into it.
class Inline {
	readonly removed: string[] = [];
	html = false;
	private readonly stash: (El | string)[] = [];
	private readonly rules: Rule[];

	constructor(private readonly references: Blocks['references']) {
		const link = (find: RegExp, read: (text: string, data: string, end: number) => Found): Rule => ({
			find,
			make: (match, data) => {
				const start = match.index + match[0].length;
				const end = closingBracket(data, start);
				return end < 0 ? null : read(data.slice(start, end), data, end + 1);
			},
		});
		const anchor = (text: string, href: string, title: string | null) => this.link(text, href, title);
		const image = (text: string, src: string) => ({ ...el('img'), attrs: { alt: this.plain(text), src } });
		const inline = (build: (text: string, href: string, title: string | null) => El) => (text: string, data: string, at: number): Found => {
			const target = linkTarget(data, at);
			return target && { node: build(text, this.plain(target.href).trim(), target.title && this.plain(target.title.trim())), end: target.end };
		};
		const named = (build: (text: string, href: string, title: string | null) => El, short: boolean) => (text: string, data: string, at: number): Found => {
			const id = short ? null : /^\s?\[([^\]]*)\]/.exec(data.slice(at));
			if (!short && !id) return null;
			const end = at + (id?.[0].length ?? 0);
			const found = this.references.get((id?.[1] || text).toLowerCase().replace(/\s+/g, ' '));
			return found ? { node: build(text, found.href, found.title || null), end } : { skip: end };
		};
		this.rules = [
			{ find: /~~([\s\S]+?)~~/g, make: (m) => ({ node: el('del', m[1]), end: m.index + m[0].length }) },
			{ find: /(?<!\\)((?:\\{2})+)(?=`)|(?<!\\)`/g, make: codeSpan },
			{ find: /\\([\s\S])/g, make: (m) => (ESCAPED.has(m[1]) ? { node: m[1], end: m.index + 2 } : { skip: m.index + 2 }) },
			link(/(?<!!)\[/g, named(anchor, false)),
			link(/(?<!!)\[/g, inline(anchor)),
			link(/!\[/g, inline(image)),
			link(/!\[/g, named(image, false)),
			link(/(?<!!)\[/g, named(anchor, true)),
			link(/!\[/g, named(image, true)),
			{ find: /<([A-Za-z][A-Za-z0-9+.-]*:\/\/[^<>]*)>/g, make: (m) => this.auto(m, '') },
			{ find: /<([^<> !]+@[^@<> ]+)>/g, make: (m) => this.auto(m, 'mailto:') },
			{ find: / {2}\n/g, make: (m) => ({ node: el('br'), end: m.index + 3 }) },
			{ find: HTML_TAG, make: (m) => ({ node: this.tag(m), end: m.index + m[0].length }) },
			{ find: /&(?:#[0-9]+|#x[0-9a-fA-F]+|[a-zA-Z0-9]+);/g, make: (m) => ({ node: el('#entity', m[0], true), end: m.index + m[0].length }) },
		];
	}

	views(text: string, raw = false): (View | string)[] {
		return raw ? (text ? [text] : []) : this.expand(this.apply(text, 0));
	}

	private apply(data: string, from: number): string {
		for (let i = from; i < this.rules.length; i++) {
			const { find, make } = this.rules[i];
			let at = 0;
			for (;;) {
				const pattern = new RegExp(find.source, find.flags);
				pattern.lastIndex = at;
				const match = pattern.exec(data);
				if (!match) break;
				const found = make(match, data);
				if (!found) at = match.index + match[0].length;
				else if ('skip' in found) at = found.skip;
				else {
					const { node, end } = found;
					if (typeof node !== 'string' && !node.raw && node.text) node.text = this.apply(node.text, i + 1);
					const mark = this.mark(node);
					data = data.slice(0, match.index) + mark + data.slice(end);
					at = match.index + mark.length;
				}
			}
		}
		return emphasis(data, (node) => this.mark(node));
	}

	private mark(node: El | string) {
		this.stash.push(node);
		return `${STX}${this.stash.length - 1}${ETX}`;
	}

	private expand(data: string): (View | string)[] {
		const out: (View | string)[] = [];
		const text = (words: string) => {
			if (!words) return;
			if (typeof out.at(-1) === 'string') out[out.length - 1] += words;
			else out.push(words);
		};
		let at = 0;
		for (const match of data.matchAll(MARK)) {
			text(data.slice(at, match.index));
			at = match.index + match[0].length;
			const node = this.stash[Number(match[1])];
			if (typeof node === 'string') text(node);
			else if (node.tag) out.push({ tag: node.tag, attrs: node.attrs, children: this.expand(node.text) });
		}
		text(data.slice(at));
		return out;
	}

	// The words behind the marks, for an address or an image's text.
	private plain(data: string): string {
		return data.replace(MARK, (_, id: string) => {
			const node = this.stash[Number(id)];
			return typeof node === 'string' ? node : this.plain(node.text);
		});
	}

	private link(text: string, href: string, title: string | null): El {
		const a = el('a', text);
		// eslint-disable-next-line no-control-regex
		const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(href.replace(/[\u0000-\u0020]/g, ''));
		if (!scheme || SCHEMES.has(scheme[1].toLowerCase())) a.attrs.href = href;
		if (title) a.attrs.title = title;
		return a;
	}

	private auto(match: RegExpExecArray, scheme: string): Found {
		const address = this.plain(match[1]);
		return { node: { ...this.link(address, scheme && !address.startsWith(scheme) ? scheme + address : address, null), raw: true }, end: match.index + match[0].length };
	}

	private tag(match: RegExpExecArray): El {
		const name = match[1]?.replace(/^\//, '').replace(/\/$/, '').toLowerCase();
		// A comment: NetBox drops it.
		if (!name) return el('');
		if (name === 'br') return el('br');
		const written = this.plain(match[0]);
		if (KEPT_TAGS.has(name)) {
			this.html = true;
			return el('#html', written, true);
		}
		this.removed.push(written);
		return el('');
	}
}

function closingBracket(data: string, from: number): number {
	let depth = 1;
	for (let i = from; i < data.length; i++) {
		if (data[i] === '[') depth++;
		else if (data[i] === ']' && --depth === 0) return i;
	}
	return -1;
}

function codeSpan(match: RegExpExecArray, data: string): Found {
	if (match[1]) return { node: '\\'.repeat(match[1].length / 2), end: match.index + match[1].length };
	const start = match.index;
	const ticks = /^`+/.exec(data.slice(start))![0].length;
	const runs = [...data.slice(start + ticks).matchAll(/`+/g)].map((run) => ({ at: start + ticks + run.index, size: run[0].length }));
	let close = runs.find((run) => run.size === ticks);
	let open = start + ticks;
	if (!close) {
		// With no closing run of the same length, the longest shorter one closes it.
		for (const run of runs) if (run.size < ticks && run.size > (close?.size ?? 0)) close = run;
		if (!close || runs.some((run) => run.size > ticks)) return { skip: start + ticks };
		open = start + close.size;
	}
	return { node: el('code', data.slice(open, close.at).trim(), true), end: close.at + close.size };
}

// The part in parentheses after [text]: an address, or one in <>, and a title in quotes. A quote may
// start the title or belong to the address, which only the closing parenthesis tells, so both kinds of
// quote are followed, and where the address would end if there is no title (`fallback`).
function linkTarget(data: string, at: number): { href: string; title: string | null; end: number } | null {
	const angle = /^\(\s*<([^<>]*)>\s*(?:('[^']*'|"[^"]*")\s*)?\)/.exec(data.slice(at));
	if (angle) return { href: angle[1].trim(), title: angle[2]?.slice(1, -1) ?? null, end: at + angle[0].length };
	const open = /^\(\s*/.exec(data.slice(at));
	if (!open) return null;
	const start = at + open[0].length;
	// The first kind of quote met, then the other: where each starts and was last seen.
	const quotes: { char: string; from: number; to: number }[] = [];
	let depth = 1;
	let outer = 1;
	let fallback = -1;
	let before = '';
	for (let i = start; i < data.length; i++) {
		const char = data[i];
		const titled = quotes.find((q) => q.to >= 0 && q.char === before);
		if (char === '(') {
			if (!quotes.length) depth++;
			else if (outer > 0) outer--;
		} else if (char === ')') {
			if (titled) return { href: data.slice(start, titled.from), title: data.slice(titled.from + 1, titled.to), end: i + 1 };
			if (!quotes.length) depth--;
			else if (outer > 0 && --outer === 0) fallback = i;
			if (depth === 0) return { href: data.slice(start, i), title: null, end: i + 1 };
		} else if (char === '"' || char === "'") {
			const quote = quotes.find((q) => q.char === char);
			if (quote) quote.to = i;
			else {
				if (!quotes.length) [outer, depth] = [depth, 1];
				quotes.push({ char, from: i, to: -1 });
			}
		}
		if (char !== ' ') before = char;
	}
	return outer === 0 && fallback >= 0 ? { href: data.slice(start, fallback), title: null, end: fallback + 1 } : null;
}

interface Run {
	char: string;
	at: number;
	size: number;
	left: number;
	opens: boolean;
	closes: boolean;
}

// Which runs of different lengths pair: in *a**b* the two inside are text, and in **10.0.*.1 all three.
function mayPair(open: Run, close: Run): boolean {
	if (open.left > close.left) return (open.left >= 3 || !close.opens) && (!open.closes || open.left === 3);
	return !close.opens || close.size >= 3 || (open.size + close.size) % 3 !== 0;
}

// *em*, **strong** and the same with _, which counts only at the edge of a word.
function emphasis(data: string, mark: (node: El) => string): string {
	const runs: Run[] = [];
	for (const match of data.matchAll(/\*+|_+/g)) {
		const [before, after] = [data[match.index - 1] ?? ' ', data[match.index + match[0].length] ?? ' '];
		const word = /[\p{L}\p{N}_]/u;
		const edge = match[0][0] === '_';
		const opens = !/\s/.test(after) && !(edge && word.test(before));
		const closes = !/\s/.test(before) && !(edge && word.test(after));
		if (opens || closes) runs.push({ char: match[0][0], at: match.index, size: match[0].length, left: match[0].length, opens, closes });
	}
	const pairs: { open: number; close: number; size: number }[] = [];
	const stack: Run[] = [];
	for (const run of runs) {
		let start = run.at;
		while (run.closes && run.left) {
			const i = stack.findLastIndex((open) => open.char === run.char && mayPair(open, run));
			if (i < 0) break;
			const open = stack[i];
			stack.length = i + 1;
			const size = open.left > run.left ? Math.min(run.left, run.left === 3 ? 1 : 2) : Math.min(open.left, open.left === 3 ? 1 : 2);
			pairs.push({ open: open.at + open.left - size, close: start, size });
			open.left -= size;
			run.left -= size;
			start += size;
			if (!open.left) stack.pop();
		}
		if (run.opens && run.left) stack.push({ ...run, at: start });
	}
	// The pairs come inner first, so each is replaced before the one around it.
	const parts = data.split('');
	for (const { open, close, size } of pairs) {
		const text = parts.slice(open + size, close).join('');
		parts.fill('', open, close + size);
		parts[open] = mark(el(size === 2 ? 'strong' : 'em', text));
	}
	return parts.join('');
}

export function render(source: string): Rendered {
	// eslint-disable-next-line no-control-regex
	const clean = source.replace(/[\u0002\u0003]/g, '').replace(/\r\n?/g, '\n');
	const spaced = `${clean}\n\n`.split('\n').map(expandTabs).map((line, i) => (i && /^ +$/.test(line) ? '' : line)).join('\n');
	const fences: string[] = [];
	const text = spaced.replace(FENCE, (_, _fence, code: string) => `\n${STX}f${fences.push(code) - 1}${ETX}\n`);
	const blocks = new Blocks();
	blocks.chunk(blocks.root, text);
	const inline = new Inline(blocks.references);
	const view = (node: El): View => {
		const fence = node.tag === 'p' && new RegExp(`^${STX}f(\\d+)${ETX}$`).exec(node.text.trim());
		if (fence) return { tag: 'pre', attrs: {}, children: [{ tag: 'code', attrs: {}, children: [fences[Number(fence[1])]] }] };
		const code = node.tag === 'pre' && node.children[0];
		if (code) code.text = `${code.text.trimEnd()}\n`;
		return { tag: node.tag, attrs: node.attrs, children: [...inline.views(node.text, node.raw), ...node.children.flatMap((child) => [view(child), ...inline.views(child.tail)])] };
	};
	return { blocks: view(blocks.root).children as View[], removed: inline.removed, html: inline.html };
}
