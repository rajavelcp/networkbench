// The one-line outcome beside a tool's input ("1 list, 7 lines: 1 shadowed"), with a button that
// goes to the full result. The result starts below the box, often past the bottom of the screen,
// so without it an example seemed to do nothing (2026-12-24). The line is also what a screen reader
// is told: the result itself is not a live region, since a whole report would then be read out.
import { $ } from './dom';

export const smooth = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth') as ScrollBehavior;

export interface Outcome {
	// The next outcome answers a button (an example, a file), so its result is brought into view.
	// Never for typing or pasting, which would pull the box away from under the visitor.
	expect: () => void;
	// What came out, once the result is on the page; nothing when there is no result.
	say: (words: string) => void;
}

// `target` starts the result; Outcome.astro holds the line.
export function outcomeLine(target: string): Outcome {
	const words = $('#outcome-words');
	const go = $<HTMLButtonElement>('#outcome-go');
	let expected = false;
	const show = () => $(target).scrollIntoView({ block: 'start', behavior: smooth() });
	go.addEventListener('click', () => {
		const result = $(target);
		result.tabIndex = -1;
		result.focus({ preventScroll: true });
		show();
	});
	return {
		expect: () => (expected = true),
		say(text) {
			words.textContent = text;
			go.hidden = !text;
			// Left alone when most of the screen already shows it.
			if (expected && text && $(target).getBoundingClientRect().top > innerHeight / 3) show();
			expected = false;
		},
	};
}

// A hidden status line for a page whose result sits right under its fields: says what came out
// once typing pauses.
export function statusLine(selector = '#status', ms = 800) {
	const line = $(selector);
	let timer: ReturnType<typeof setTimeout> | undefined;
	return (words: string) => {
		clearTimeout(timer);
		timer = setTimeout(() => (line.textContent = words), ms);
	};
}

// The same for a lookup, once it has ended: a short answer or a failure is read out whole, and a
// long one as `ready`, so a screen reader hears that it is there and not all of it.
export function lookupStatus(result: HTMLElement) {
	const say = statusLine('#status', 100);
	return (ready: string) => {
		const text = result.innerText.replace(/\s+/g, ' ').trim();
		say(text.length <= 240 ? text : ready);
	};
}
