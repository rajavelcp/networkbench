// The result of the config sanitizer: what the visitor should look at, then the sanitized
// configuration with every replaced part marked.

import { copyButton, download, make, makeButton, stat, tableFrame } from '../../lib/dom';
import { capital, pluralCount } from '../../lib/format';
import { type Change, type Check, type OutputLine, type Sanitized, outputText } from '../../lib/sanitize/sanitize';

// More than this is copied and downloaded whole, but not drawn: a browser slows down on it.
const MAX_LINES = 4000;
const MAX_CHECKS = 300;
// Line numbers named for one word before "and 12 more".
const MAX_NAMED = 6;

const CHANGE_LABELS: Record<Change, string> = {
	secret: 'secret removed',
	name: 'name replaced',
	address: 'address or AS number replaced',
	text: 'text removed',
	word: 'unknown word replaced',
};

export function summary({ counts, checks }: Sanitized) {
	const count = (label: string, n: number) => stat(label, n.toLocaleString('en'));
	return make(
		'div',
		'stats',
		count('Secrets removed', counts.secrets),
		count('Names replaced', counts.names),
		count('Addresses and AS numbers', counts.addresses),
		count('Texts removed', counts.texts),
		count('To check', checks.length),
	);
}

const linesText = (lines: number[]) => (lines.length > MAX_NAMED ? `${lines.slice(0, MAX_NAMED).join(', ')} and ${lines.length - MAX_NAMED} more` : lines.join(', '));

// What a row is about, and what happened to it.
function about({ kind, word, alias, message }: Check): (string | Node)[] {
	const code = make('code', '', word ?? '');
	switch (kind) {
		case 'word':
			return [code, ' is not a command word this tool knows, so it was replaced with ', make('code', '', alias), '.'];
		case 'kept':
			return [code, ' was left as it is, because you chose to keep it.'];
		case 'left':
			return [code, ` ${message}`];
		default:
			return [message];
	}
}

const ORDER = { block: 0, secret: 1, left: 2, word: 3, kept: 3 };
const LABELS = { block: 'Block', secret: 'Secret?', left: 'Left in', word: 'Unknown word', kept: 'Kept' };

export interface Choices {
	keep: (word: string) => void;
	hide: (word: string) => void;
}

export function checksSection(checks: Check[], { keep, hide }: Choices) {
	const section = make('section', 'block', make('h2', '', 'Check these'));
	if (!checks.length) {
		section.append(make('p', 'note', 'Every word was one a rule accounts for. That does not prove that nothing is left, so read the output before you share it.'));
		return section;
	}
	const sorted = [...checks].sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || (a.lines[0] ?? 0) - (b.lines[0] ?? 0));
	const rows = sorted.slice(0, MAX_CHECKS).map((check) => {
		const { kind, word, lines } = check;
		const button = word && (kind === 'word' || kind === 'kept') && makeButton('link-btn', kind === 'word' ? 'Keep it' : 'Replace it', () => (kind === 'word' ? keep : hide)(word));
		if (button) {
			button.dataset.word = word;
			button.setAttribute('aria-label', `${button.textContent}: ${word}`);
		}
		return make(
			'tr',
			'',
			make('td', 'num', linesText(lines)),
			make('td', '', make('span', `badge ${kind === 'word' ? '' : 'warn'}`.trim(), LABELS[kind]), ' ', ...about(check)),
			make('td', 'act', button),
		);
	});
	section.append(tableFrame('checks', [make('th', 'num', 'Line'), 'What to check', make('th', '', make('span', 'sr-only', 'Change it'))], rows));
	if (sorted.length > MAX_CHECKS) section.append(make('p', 'hint', `The first ${MAX_CHECKS} of ${sorted.length.toLocaleString('en')} are shown. All of them were handled in the same way.`));
	return section;
}

function outputLine({ line, pieces }: OutputLine) {
	const row = make('span', 'line');
	// Drawn by the style sheet, so that selecting the text does not take the numbers.
	row.dataset.line = String(line);
	for (const [text, change] of pieces) {
		if (!change) row.append(text);
		else {
			const mark = make('mark', change, text);
			mark.title = capital(CHANGE_LABELS[change]);
			row.append(mark);
		}
	}
	row.append('\n');
	return row;
}

export function outputSection({ lines }: Sanitized) {
	const text = () => `${outputText(lines).trimEnd()}\n`;
	const box = make('pre', 'output sanitized', ...lines.slice(0, MAX_LINES).map(outputLine));
	box.tabIndex = 0;
	box.setAttribute('role', 'region');
	box.setAttribute('aria-label', 'Sanitized configuration');
	return make(
		'section',
		'block',
		make('div', 'head-row', make('h2', '', 'Sanitized configuration'), make('span', 'buttons', copyButton(text), makeButton('btn-quiet', 'Download', () => download('sanitized-config.txt', text(), 'text/plain')))),
		make('p', 'hint', 'Line numbers are those of your paste. Every replaced part is marked.'),
		box,
		lines.length > MAX_LINES && make('p', 'hint', `The first ${pluralCount(MAX_LINES, 'line')} are shown. Copy and Download give all ${lines.length.toLocaleString('en')}: read the rest there before you share it.`),
	);
}
