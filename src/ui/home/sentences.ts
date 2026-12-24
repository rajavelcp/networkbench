// The analyzer's own sentences about the lines, under the home page's code or beside it.
import { FINDING_WORD, explain, seqWritten } from '../../lib/acl/words';
import { make } from '../../lib/dom';
import { stack } from '../../lib/stack';
import { svg } from '../../lib/svg';
import { charWidth, lineEnd, rowHeight } from './code';
import type { GivenNumber, Shown } from './findings';

// The kinds of finding the analyzer's reference explains, under its "Findings" heading.
const EXPLAINED = new Set(['shadowed', 'redundant', 'unneeded', 'rejected', 'unknown']);
const REFERENCE = '/tools/acl-analyzer/#findings';

// A sentence pushed further than this many rows below its own line reads as being about
// another line, so the sentences go back to a list.
const MAX_DRIFT = 2;

export interface Sentence {
	line: number;
	seq: number;
	status: string;
	// The list's name, when there are several.
	list?: string;
	// The router gives the line its number, as none is written.
	unwritten: boolean;
	item: HTMLLIElement;
	// The same for sentences that differ only in the line they are about.
	same: string;
}

function findingWord(status: string, tone: string) {
	const words = `${FINDING_WORD[status] ?? ''}.`;
	if (!EXPLAINED.has(status)) return make('b', `word ${tone}`, words);
	const word = make('a', `word ${tone}`, words);
	word.href = REFERENCE;
	// Its name starts with the word on screen (WCAG 2.5.3), then says where it goes.
	word.setAttribute('aria-label', `${FINDING_WORD[status]}: what it means`);
	return word;
}

function sentence({ list, entry, finding, tone }: Shown, several: boolean): Sentence {
	const { status } = finding;
	const name = `${list.kind === 'prefix-list' ? 'prefix-list ' : ''}${list.name}`;
	const words = explain(list, entry, finding);
	const inList = several && make('span', 'in', name);
	if (inList) inList.title = name;
	const item = make('li', '', inList, make('span', 'at', `seq ${entry.seq}`), make('span', 'text', findingWord(status, tone), ` ${words}`));
	item.dataset.line = String(entry.line);
	return {
		line: entry.line,
		seq: entry.seq,
		status,
		list: several ? name : undefined,
		unwritten: !seqWritten(list, entry.text, entry.seq),
		item,
		same: `${name}\n${status}\n${words}`,
	};
}

// In the order of the lines, whatever order the lists and findings came in.
export const sentencesFor = (shown: Shown[], several: boolean) => shown.map((s) => sentence(s, several)).sort((a, b) => a.line - b.line);

// The items to show. With `share`, lines with the same sentence have one item: "seq 20, 30, 40".
export function sentenceItems(sentences: Sentence[], share: boolean): HTMLLIElement[] {
	if (!share) return sentences.map((s) => s.item);
	const first = new Map<string, HTMLLIElement>();
	for (const { same, item, seq } of sentences) {
		const shared = first.get(same);
		if (!shared) {
			first.set(same, item);
			continue;
		}
		shared.classList.add('shared');
		shared.querySelector('.at')!.textContent += `, ${seq}`;
	}
	return [...first.values()];
}

export interface Column {
	box: HTMLTextAreaElement;
	// The list of sentences, and the drawing that holds the lines leading to them.
	said: HTMLElement;
	leaders: Element;
	pane: Element;
}

// Each sentence level with its line, or as near it as the sentences around it allow. Without
// `beside`, or when one would end up too far from its line, they stay in a list under the code.
export function placeSentences({ box, said, leaders, pane }: Column, given: GivenNumber[], beside: boolean) {
	const items = [...said.querySelectorAll<HTMLLIElement>('li')];
	const placing = beside && items.some((li) => li.dataset.line);
	said.classList.toggle('placed', placing);
	said.style.height = '';
	items.forEach((li) => (li.style.top = ''));
	leaders.replaceChildren();
	if (!placing) return;
	const row = rowHeight(box);
	const own = rowHeight(said);
	// The code starts below the hint, so the first line is this far down the list's top.
	const offset = box.getBoundingClientRect().top - said.getBoundingClientRect().top;
	const want = items.map((li) => {
		const line = Number(li.dataset.line) || 1;
		// A list name above the sentence goes one row up, so the sentence stays level.
		const above = li.querySelector('.in') ? own : 0;
		return offset + (line - 1) * row + (row - own) / 2 - above;
	});
	const heights = items.map((li) => li.getBoundingClientRect().height);
	// Sentences that would overlap share the rows around their lines: the first may rise into
	// the rows above (the comment lines, or the lines before it) while the last falls below.
	const { tops, drift } = stack(want, heights, 8);
	if (drift > MAX_DRIFT * row) {
		said.classList.remove('placed');
		return;
	}
	items.forEach((li, i) => (li.style.top = `${tops[i]}px`));
	said.style.height = `${Math.max(...tops.map((top, i) => top + heights[i]))}px`;
	drawLeaders({ box, said, leaders, pane }, items, given);
}

// Each leader runs from just after the end of its line to the start of its sentence.
function drawLeaders({ box, said, leaders, pane }: Column, items: HTMLLIElement[], given: GivenNumber[]) {
	const row = rowHeight(box);
	const own = rowHeight(said);
	const origin = pane.getBoundingClientRect();
	const code = box.getBoundingClientRect();
	const ch = charWidth(box);
	const lines = box.value.split('\n');
	for (const li of items) {
		const line = Number(li.dataset.line);
		const text = li.querySelector('.text')?.getBoundingClientRect();
		if (!line || !text) continue;
		const y = code.top + (line - 0.5) * row - origin.top;
		// To the sentence's row nearest the line: level with it when the sentence spans it.
		const y2 = Math.min(Math.max(y, text.top + own / 2 - origin.top), text.bottom - own / 2 - origin.top);
		const x = Math.min(code.left + lineEnd(line, lines[line - 1] ?? '', given) * ch - box.scrollLeft + ch, code.right) - origin.left;
		const bend = code.right - origin.left + 8;
		const x2 = text.left - origin.left - 8;
		if (x2 > bend) leaders.append(svg('path', { d: `M ${x} ${y} H ${bend} L ${x2} ${y2}` }));
	}
}
