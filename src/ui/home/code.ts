// The home page's box of code: the size of its rows and characters, the fade on its long lines,
// and the sequence numbers the router gives, written after the lines that have none.
import { make } from '../../lib/dom';
import type { GivenNumber } from './findings';

// The height of one row of text in an element.
export const rowHeight = (el: Element) => parseFloat(getComputedStyle(el).lineHeight);

// The width of one character of the code.
export function charWidth(box: HTMLTextAreaElement) {
	const probe = make('span', '', '0'.repeat(100));
	probe.style.cssText = `position:absolute;visibility:hidden;font:${getComputedStyle(box).font};white-space:pre`;
	document.body.append(probe);
	const width = probe.getBoundingClientRect().width / 100;
	probe.remove();
	return width;
}

// A fade at the right edge of each line that runs past it; the lines that fit stay whole.
export function fadeLongLines(box: HTMLTextAreaElement) {
	const ch = charWidth(box);
	const row = rowHeight(box);
	const over = box.value.split('\n').map((line) => line.length * ch - box.scrollLeft > box.clientWidth + 1);
	box.classList.toggle('more', over.some(Boolean));
	const stops = over.map((o, i) => `${o ? 'transparent' : '#000'} ${i * row}px ${(i + 1) * row}px`);
	box.style.setProperty('--fits', `linear-gradient(to bottom, ${stops.join(', ')}, #000 ${over.length * row}px)`);
}

const comment = (seq: number) => `! seq ${seq}`;
const GAP = 2;

// After each line written without a sequence number, the one the router gives it, as a comment,
// so "seq 20" in a sentence can be found without counting lines. Drawn again on scroll.
export function drawGivenNumbers(box: HTMLTextAreaElement, layer: HTMLElement, given: GivenNumber[]) {
	const ch = charWidth(box);
	const row = rowHeight(box);
	const lines = box.value.split('\n');
	layer.style.font = getComputedStyle(box).font;
	layer.replaceChildren(
		...given.map(({ line, seq }) => {
			const span = make('span', '', comment(seq));
			span.style.top = `${(line - 1) * row}px`;
			span.style.left = `${(lines[line - 1] ?? '').trimEnd().length * ch + GAP * ch - box.scrollLeft}px`;
			return span;
		}),
	);
}

// How many characters a line's text takes on screen, its given number included, for the leaders.
export function lineEnd(line: number, text: string, given: GivenNumber[]) {
	const number = given.find((g) => g.line === line);
	return text.trimEnd().length + (number ? GAP + comment(number.seq).length : 0);
}
