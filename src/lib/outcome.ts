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
	// What came out, once the result is on the page; nothing when there is no result. `link` stands for
	// "See the result" where another part answers the words better, and null leaves it out.
	say: (words: string, link?: { label: string; target: string } | null) => void;
}

// `target` starts the result; Outcome.astro holds the line.
export function outcomeLine(target: string): Outcome {
	const words = $('#outcome-words');
	const go = $<HTMLButtonElement>('#outcome-go');
	const label = go.textContent!;
	let goal = target;
	let expected = false;
	const show = (to: string) => $(to).scrollIntoView({ block: 'start', behavior: smooth() });
	go.addEventListener('click', () => {
		const result = $(goal);
		result.tabIndex = -1;
		result.focus({ preventScroll: true });
		show(goal);
	});
	return {
		expect: () => (expected = true),
		say(text, link) {
			words.textContent = text;
			go.hidden = !text || link === null;
			go.textContent = link?.label ?? label;
			goal = link?.target ?? target;
			// Left alone when most of the screen already shows it.
			if (expected && text && $(target).getBoundingClientRect().top > innerHeight / 3) show(target);
			expected = false;
		},
	};
}

// The same line for a form that answers as it is typed in: said at once after a button, and otherwise
// once typing pauses, so a screen reader does not hear every key.
export function formOutcome(target: string, ms = 800) {
	const outcome = outcomeLine(target);
	let timer: ReturnType<typeof setTimeout> | undefined;
	return (words: string, now = false) => {
		clearTimeout(timer);
		if (now) outcome.say(words);
		else timer = setTimeout(() => outcome.say(words), ms);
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
