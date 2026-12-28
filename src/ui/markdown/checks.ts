// The checks of the Markdown table editor: each line that would not show as meant, and its fix, in the
// same table as the config sanitizer's.
import { make, makeButton, tableFrame } from '../../lib/dom';
import { pluralCount } from '../../lib/format';
import { type Check, fixable } from '../../lib/markdown/checks';

export interface CheckActions {
	goTo: (line: number) => void;
	fix: (check: Check) => void;
	fixAll: () => void;
}

const MAX_SHOWN = 100;

// The parts of a message between {{ and }} are code.
const words = (message: string) => message.split(/\{\{(.*?)\}\}/).map((part, i) => (i % 2 ? make('code', '', part) : part));

function list(title: string, checks: Check[], { goTo, fix }: CheckActions, all?: HTMLElement | false) {
	const heading = make('h2', '', title);
	heading.tabIndex = -1;
	const rows = checks.slice(0, MAX_SHOWN).map((check) => {
		const go = makeButton('link-btn as-link', '', () => goTo(check.line));
		// The word shows on a phone, where the heading of the column is left out.
		go.append(make('span', 'word', 'Line '), String(check.line));
		go.setAttribute('aria-label', `Go to line ${check.line}`);
		const button = check.fix && makeButton('btn-quiet', check.fix.label, () => fix(check));
		button?.setAttribute('aria-label', `${check.fix!.label}, line ${check.line}`);
		return make('tr', '', make('td', 'num', go), make('td', 'what', ...words(check.message)), make('td', 'act', button));
	});
	return make(
		'section',
		'block',
		make('div', 'head-row', heading, all),
		tableFrame('checks', [make('th', 'num', 'Line'), 'What to check', make('th', '', make('span', 'sr-only', 'Fix'))], rows),
		checks.length > MAX_SHOWN && make('p', 'hint', `The first ${MAX_SHOWN} of ${checks.length.toLocaleString('en')} are shown.`),
	);
}

export function checkLists(checks: Check[], tables: number, actions: CheckActions): HTMLElement[] {
	const warnings = checks.filter((c) => c.kind === 'warn');
	const notes = checks.filter((c) => c.kind === 'note');
	const count = fixable(checks).length;
	const parts: HTMLElement[] = [];
	if (warnings.length) parts.push(list('Check these', warnings, actions, count > 1 && makeButton('btn-quiet', count === warnings.length ? 'Fix all' : `Fix ${count} of ${warnings.length}`, actions.fixAll)));
	else if (tables) parts.push(make('p', 'note ok', 'Nothing to change for NetBox in the tables, lists, code blocks, web addresses and names in ', make('code', '', '<>'), '.'));
	if (notes.length) parts.push(list('Only for GitHub', notes, actions));
	return parts;
}

// What a fix did to the number of lines to check.
export function fixedWords(before: Check[], after: Check[]): string {
	const [was, left] = [before, after].map((checks) => checks.filter((c) => c.kind === 'warn').length);
	return `${was > left ? `${pluralCount(was - left, 'line')} fixed` : 'Fixed'}, ${left || 'nothing'} left to check`;
}

// The same in one line, for the outcome.
export function checkCount(checks: Check[], tables: number): string {
	const warnings = checks.filter((c) => c.kind === 'warn').length;
	const notes = checks.length - warnings;
	const found = tables ? pluralCount(tables, 'table') : 'No table';
	if (warnings) return `${found}. ${pluralCount(warnings, 'line')} to check.`;
	if (notes) return `${found}. Nothing to check for NetBox, ${pluralCount(notes, 'note')} for GitHub.`;
	return tables ? `${found}. Nothing to check.` : 'No table in the text.';
}
