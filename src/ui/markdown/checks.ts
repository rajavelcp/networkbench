// "Check these" of the Markdown table editor: each line that would not show as meant, and its fix.
import { make, makeButton } from '../../lib/dom';
import type { Check } from '../../lib/markdown/checks';

export interface CheckActions {
	goTo: (line: number) => void;
	fix: (check: Check) => void;
	fixAll: () => void;
}

const MAX_SHOWN = 100;

export function checkList(checks: Check[], { goTo, fix, fixAll }: CheckActions): HTMLElement {
	const heading = make('h2', '', 'Check these');
	heading.tabIndex = -1;
	const rows = checks.slice(0, MAX_SHOWN).map((check) => {
		const go = makeButton('link-btn as-link', `Line ${check.line}`, () => goTo(check.line));
		const { fix: repair } = check;
		const button = repair && makeButton('btn-quiet', repair.label, () => fix(check));
		button?.setAttribute('aria-label', `${repair!.label}, line ${check.line}`);
		return make('li', '', make('span', 'where', go), make('span', 'what', check.message), button);
	});
	const fixable = checks.filter((c) => c.fix).length;
	return make(
		'section',
		'block checks',
		make('div', 'head-row', heading, fixable > 1 && makeButton('btn-quiet', `Fix ${fixable === checks.length ? 'all' : `the ${fixable} that can be`}`, fixAll)),
		make('ul', '', ...rows),
		checks.length > MAX_SHOWN && make('p', 'hint', `The first ${MAX_SHOWN} of ${checks.length.toLocaleString('en')} are shown.`),
	);
}
