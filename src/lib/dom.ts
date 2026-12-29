// Small DOM helpers shared by the tool pages.

import { lineIcon } from './svg';

export const $ = <T extends HTMLElement = HTMLElement>(selector: string) =>
	document.querySelector<T>(selector)!;

export function make<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className = '',
	...content: (string | Node | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
	const el = document.createElement(tag);
	if (className) el.className = className;
	for (const part of content) if (part || part === '') el.append(part);
	return el;
}

// A button that is not a form's submit button, and what a click on it does (nothing, when a
// listener around it reads the clicks).
export function makeButton(className: string, content: string | Node, onClick?: (event: MouseEvent) => unknown): HTMLButtonElement {
	const button = make('button', className, content);
	button.type = 'button';
	if (onClick) button.addEventListener('click', onClick);
	return button;
}

export function link(content: string | Node, href: string) {
	const a = make('a', '', content);
	a.href = href;
	return a;
}

// A link that opens a new tab and says so to a screen reader, for one that would lose what is on
// this page.
export function newTabLink(content: string, href: string) {
	const a = link(content, href);
	a.target = '_blank';
	a.append(make('span', 'sr-only', ' (opens a new tab)'));
	return a;
}

// A link to another site, in a new tab.
export function outsideLink(content: string | Node, href: string, className = '') {
	const a = link(content, href);
	if (className) a.className = className;
	a.target = '_blank';
	a.rel = 'noopener';
	return a;
}

// A checkbox and the label around it, with its words (or a command, say) after the box.
export function checkbox(words: string | Node, className = 'check') {
	const box = make('input');
	box.type = 'checkbox';
	return { box, label: make('label', className, box, typeof words === 'string' ? ` ${words}` : words) };
}

// Another tool, opened with a query already filled in, e.g. /tools/ip-whois/?q=1.1.1.1.
export const toolHref = (tool: string, query: string, extra = '') =>
	`/tools/${tool}/?q=${encodeURIComponent(query)}${extra}`;

// The frame of every results table: a box that scrolls sideways on its own, the heading cells (or
// their words) and the body rows, for a page whose rows need more than `table` gives.
export function tableFrame(className: string, head: (string | HTMLElement)[], rows: Iterable<Node>) {
	return make(
		'div',
		'scroll',
		make(
			'table',
			className ? `data ${className}` : 'data',
			make('thead', '', make('tr', '', ...head.map((h) => (typeof h === 'string' ? make('th', '', h) : h)))),
			make('tbody', '', ...rows),
		),
	);
}

// A box that scrolls on its own takes the keyboard's focus, so the arrow keys can scroll it, under
// a name a screen reader says.
export function scrollRegion<T extends HTMLElement>(box: T, name: string): T {
	box.tabIndex = 0;
	box.setAttribute('role', 'region');
	box.setAttribute('aria-label', name);
	return box;
}

// The heading of a result that is a verdict, with its copy button at the right as every result has it.
export const resultHead = (copy: HTMLElement) => make('div', 'head-row', make('h2', '', 'Result'), copy);

// Marks a box that scrolls sideways with `more` while there is more past its right edge, for a style
// sheet to fade it there. Call what it returns when the content changed.
export function markMore(box: HTMLElement): () => void {
	const mark = () => box.classList.toggle('more', box.scrollLeft + box.clientWidth < box.scrollWidth - 1);
	box.addEventListener('scroll', mark, { passive: true });
	new ResizeObserver(mark).observe(box);
	return mark;
}

// The same frame for a wide table, as a scroll region whose headings say they head a column.
export function focusableTable(name: string, className: string, head: (string | HTMLElement)[], rows: Iterable<Node>) {
	const frame = scrollRegion(tableFrame(className, head, rows), name);
	for (const th of frame.querySelectorAll<HTMLTableCellElement>('thead th')) th.scope = 'col';
	return frame;
}

// A table from a header row and body rows. Cells can be text or nodes; a [content, className]
// pair sets the cell's class.
export type Cell = string | Node | [string | Node, string];

// With `stack`, each row becomes a card of "heading: value" lines on narrow screens
// (tools.css), for tables whose columns do not fit a phone. Desktop is unchanged.
export function table(head: string[], rows: Cell[][], headClasses: string[] = [], { stack = false } = {}) {
	const cell = (tag: 'td' | 'th', value: Cell, className = '', label = '') => {
		const [content, cls] = Array.isArray(value) ? value : [value, className];
		const el = make(tag, cls, content);
		if (label) el.dataset.label = label;
		return el;
	};
	return tableFrame(
		stack ? 'stack' : '',
		head.map((h, i) => cell('th', h, headClasses[i])),
		rows.map((row) => make('tr', '', ...row.map((value, i) => cell('td', value, '', stack ? head[i] : '')))),
	);
}

export function facts(rows: [string, string | Node, string?][]) {
	return make('dl', 'facts', ...rows.flatMap(([label, value, cls]) => [make('dt', '', label), make('dd', cls, value)]));
}

export function stat(label: string, value: string | Node, small?: string, key = false) {
	return make('div', key ? 'stat key' : 'stat', make('span', '', label), make('b', '', value), small && make('small', '', small));
}

// Address counts: exact up to 2^32, then as powers of two (IPv6 numbers get silly fast).
export function formatCount(n: bigint): Node {
	if (n <= 2n ** 32n) return document.createTextNode(n.toLocaleString('en'));
	const exponent = n.toString(2).length - 1;
	const exact = n === 1n << BigInt(exponent);
	return make('span', '', exact ? '2' : '≈ 2', make('sup', '', exact ? String(exponent) : Math.log2(Number(n)).toFixed(1)));
}

// A tab list the keyboard can use: the arrow keys, Home and End move between the tabs, and only
// the chosen one is in the tab order. `onChoose` shows its panel. Returns a function that
// chooses a tab, and moves the focus to it when asked.
export function wireTabs(tabs: HTMLElement[], onChoose: (index: number) => void) {
	const choose = (tab: HTMLElement, focus = false) => {
		for (const other of tabs) {
			other.setAttribute('aria-selected', String(other === tab));
			other.tabIndex = other === tab ? 0 : -1;
		}
		onChoose(tabs.indexOf(tab));
		if (focus) tab.focus();
	};
	tabs.forEach((tab, i) => {
		tab.addEventListener('click', () => choose(tab));
		tab.addEventListener('keydown', (event) => {
			const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[event.key];
			if (to === undefined) return;
			event.preventDefault();
			choose(tabs[(to + tabs.length) % tabs.length], true);
		});
	});
	return choose;
}

// Chips to choose one of, such as the layout of a result or the platform of a config; with a
// `name`, a group a screen reader announces. onChange gets the chosen value, also when it was
// chosen already. `press` shows another one as chosen.
export function chipSwitch<Value extends string>(options: [value: Value, text: string][], selected: Value, onChange: (value: Value) => void, { name = '', className = 'chips', tag = 'div' as 'div' | 'span' } = {}) {
	const chips = options.map(([value, text]) => ({ value, chip: makeButton('chip', text, () => onChange(value)) }));
	const press = (chosen: Value) => {
		for (const { value, chip } of chips) chip.setAttribute('aria-pressed', String(value === chosen));
	};
	press(selected);
	const row = make(tag, className, ...chips.map((c) => c.chip));
	if (name) {
		row.setAttribute('role', 'group');
		row.setAttribute('aria-label', name);
	}
	return { row, press };
}

// A row of filter chips for a long result: "All", then one chip per option with an optional
// count. onChange gets the chosen value, '' for All.
export function filterChips(
	label: string,
	options: [value: string, text: string, count?: number][],
	selected: string,
	onChange: (value: string) => void,
) {
	const chips = ([['', 'All'], ...options] as typeof options).map(([value, text, count]) => {
		const chip = makeButton('chip', text, () => {
			for (const other of chips) other.setAttribute('aria-pressed', String(other === chip));
			onChange(value);
		});
		if (count !== undefined) chip.append(make('span', 'count', ` ${count.toLocaleString('en')}`));
		chip.setAttribute('aria-pressed', String(value === selected));
		return chip;
	});
	const row = make('div', 'chips filter', ...chips);
	row.setAttribute('role', 'group');
	row.setAttribute('aria-label', label);
	return row;
}

// Shows only the items tagged data-filter="value", or all of them for ''.
export function showOnly(items: Iterable<HTMLElement>, value: string) {
	for (const item of items) item.hidden = !!value && item.dataset.filter !== value;
}

// Puts text on the clipboard, or says that the browser refused.
async function toClipboard(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		return false;
	}
}

// How long a copy button says what happened.
const SAID_MS = 1500;

// A button that copies text, then says so for a moment.
// A drawn icon, if given, goes before the words and stays while they change; a label given as
// an element (with a part a phone hides, say) comes back whole after "Copied". `then` hears what
// it said. With aria-disabled it does nothing, so that an empty box does not empty the clipboard.
export function copyButton(getText: () => string, label: string | Node = 'Copy', done = 'Copied', icon?: Element, then?: (words: string) => void) {
	const words = make('span', '', label);
	const shown = [...words.childNodes];
	const button = makeButton('btn-quiet', words, async () => {
		if (button.getAttribute('aria-disabled') === 'true') return;
		const copied = await toClipboard(getText());
		// As wide as before, so that what stands beside it does not move.
		button.style.minWidth = `${button.getBoundingClientRect().width}px`;
		words.textContent = copied ? done : 'Copy failed';
		then?.(words.textContent);
		setTimeout(() => {
			words.replaceChildren(...shown);
			button.style.minWidth = '';
		}, SAID_MS);
	});
	if (icon) button.prepend(icon);
	return button;
}

// Text to paste somewhere, under its title and a Copy button. `name` tells apart two boxes
// of the same title on one page, for a screen reader.
export const outputBlock = (title: string, text: string, name = title): Node[] => [make('div', 'head-row', make('span', 'muted', title), copyButton(() => text)), scrollRegion(make('pre', 'output', text), name)];

// A small Copy beside one value (`link-btn copy`), named for screen readers by what it copies,
// that says when it has copied. The packet decoder shows it under the pointer.
export function copier(getText: () => string, label: string, name: string): HTMLButtonElement {
	const button = makeButton('link-btn copy', label, async () => {
		button.textContent = (await toClipboard(getText())) ? 'Copied' : 'Copy failed';
		setTimeout(() => (button.textContent = label), SAID_MS);
	});
	button.setAttribute('aria-label', `${label} ${name}`);
	return button;
}

const COPY_ICON = 'M5.5 5.5h7v7h-7zM10.5 5.5v-2h-7v7h2';
const COPIED_ICON = 'M3.5 8.5l3 3l6-7';
const FAILED_ICON = 'M4.5 4.5l7 7M11.5 4.5l-7 7';

// One hidden status line for the whole page, so a screen reader hears "Copied" once.
let copyStatus: HTMLElement | null = null;
function sayCopied(words: string) {
	if (!copyStatus) {
		copyStatus = make('span', 'sr-only');
		copyStatus.setAttribute('role', 'status');
		document.body.append(copyStatus);
	}
	copyStatus.textContent = '';
	setTimeout(() => (copyStatus!.textContent = words), 50);
}

// Copy as a drawn icon, for a value with little room beside it (the subnet calculator's facts):
// a check for a moment once copied, a cross if the browser refused. Its name is "Copy" and
// what it copies; the status line says what happened.
export function iconCopier(getText: () => string, name: string): HTMLButtonElement {
	const button = makeButton('link-btn copy', lineIcon(COPY_ICON), async () => {
		const copied = await toClipboard(getText());
		const said = copied ? 'Copied' : 'Copy failed';
		button.replaceChildren(lineIcon(copied ? COPIED_ICON : FAILED_ICON));
		button.title = said;
		sayCopied(said);
		setTimeout(() => {
			button.replaceChildren(lineIcon(COPY_ICON));
			button.title = 'Copy';
		}, SAID_MS);
	});
	button.title = 'Copy';
	button.setAttribute('aria-label', `Copy ${name}`);
	return button;
}

// Saves data as a file, made in the browser.
export function download(name: string, data: BlobPart, type: string) {
	const url = URL.createObjectURL(new Blob([data], { type }));
	const a = make('a');
	a.href = url;
	a.download = name;
	document.body.append(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// A button that runs a failed lookup again, and is disabled while it runs.
export function retryButton(again: () => unknown) {
	const button = makeButton('btn-quiet retry', 'Try again', async () => {
		button.disabled = true;
		button.textContent = 'Trying again…';
		await again();
	});
	return button;
}

// Calls `load` with the file chosen in a hidden file input, then empties the input so the same
// file can be chosen again.
export function onPick(picker: HTMLInputElement, load: (file: File) => unknown) {
	picker.addEventListener('change', () => {
		const file = picker.files?.[0];
		if (file) load(file);
		picker.value = '';
	});
}

// Calls `load` with a file dropped on `box`, which has the "drop" class while a file is over it
// (unless `mark` is false). `capture` takes the drop before the box's own content can, as a
// code editor inside it would.
export function onDrop(box: HTMLElement, load: (file: File) => unknown, { mark = true, capture = false } = {}) {
	box.addEventListener('dragover', (event) => {
		if (!event.dataTransfer?.types.includes('Files')) return;
		event.preventDefault();
		if (mark) box.classList.add('drop');
	});
	if (mark) box.addEventListener('dragleave', () => box.classList.remove('drop'));
	box.addEventListener(
		'drop',
		(event) => {
			if (mark) box.classList.remove('drop');
			const file = event.dataTransfer?.files[0];
			if (!file) return;
			event.preventDefault();
			if (capture) event.stopPropagation();
			load(file);
		},
		capture,
	);
}

// Keep a tool's inputs in the address bar so a result can be bookmarked or shared.
export function setParams(values: Record<string, string>) {
	const url = new URL(location.href);
	for (const [key, value] of Object.entries(values)) {
		if (value) url.searchParams.set(key, value);
		else url.searchParams.delete(key);
	}
	history.replaceState(null, '', url);
}

export const params = () => new URLSearchParams(location.search);

// A record as a service sent it, as indented JSON, closed until asked for, with its size and a
// Copy button. `what` names it on the button: "raw RDAP response" gives "Show raw RDAP response".
// The text goes on the page only when first opened, as a crt.sh answer can run to megabytes.
export function rawResponse(data: unknown, what = 'raw RDAP response'): HTMLElement {
	const text = JSON.stringify(data, null, 2);
	const lines = text.split('\n').length;
	const code = make('code');
	const details = make(
		'details',
		'raw',
		make('summary', '', make('span', 'show', `Show ${what}`), make('span', 'hide', `Hide ${what}`), make('span', 'count', `${lines.toLocaleString('en')} lines`)),
		make('div', 'head-row', make('span', 'muted', 'As it was sent, in JSON.'), copyButton(() => text)),
		scrollRegion(make('pre', 'output', code), what),
	);
	details.addEventListener('toggle', () => {
		if (details.open && !code.textContent) code.textContent = text;
	});
	return details;
}

// Runs a form's lookup when it is submitted, in place of loading a page.
export function onSubmit(form: HTMLFormElement, run: () => unknown) {
	form.addEventListener('submit', (event) => {
		event.preventDefault();
		run();
	});
}

// A form's button while its lookup runs: off, with `words` in place of its own.
export function busyButton(button: HTMLButtonElement, words: string) {
	const own = button.textContent;
	return (busy: boolean) => {
		button.disabled = busy;
		button.textContent = busy ? words : own;
	};
}

// Replaces a box's whole text as typing would, so the browser's undo can bring the old text back.
// False where the browser would not: the text is replaced all the same, but with no `input` event.
export function replaceText(box: HTMLTextAreaElement, text: string): boolean {
	box.focus();
	box.select();
	const typed = text ? document.execCommand('insertText', false, text) : document.execCommand('delete');
	if (!typed) box.value = text;
	box.setSelectionRange(0, 0);
	box.scrollTop = box.scrollLeft = 0;
	return typed;
}

// Lines that run past their box and scroll on their own fade at the right edge (class "more"),
// so the cut reads as scrolling, as on the home page; the fade goes once a line is scrolled to
// its end. Checked again on scroll and when the window changes width.
const fading = new Set<HTMLElement>();
let fadeOnResize = false;
const fadeIfMore = (el: HTMLElement) => {
	el.classList.toggle('more', el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
	// Only a line that scrolls takes the keyboard's focus, so the arrow keys can scroll it.
	if (el.scrollWidth > el.clientWidth + 1) el.tabIndex = 0;
	else el.removeAttribute('tabindex');
};
export function fadeLongLines(lines: Iterable<HTMLElement>) {
	for (const el of fading) if (!el.isConnected) fading.delete(el);
	for (const el of lines) {
		if (!fading.has(el)) el.addEventListener('scroll', () => fadeIfMore(el), { passive: true });
		fading.add(el);
		fadeIfMore(el);
	}
	if (!fadeOnResize) {
		fadeOnResize = true;
		addEventListener('resize', () => fading.forEach(fadeIfMore));
	}
}
