// The findings of the route policy simulator: what was found in each route-map and in the lists it
// uses.

import { copyButton, make, stat, tableFrame } from '../../lib/dom';
import { FINDING_BADGES, findingBadge } from '../../lib/findings';
import type { PolicyAnalysis, PolicyNote, SequenceFinding } from '../../lib/policy/analyze';
import { NOTE_WORDS, NO_FINDINGS, countsOf, findingsText, listName, listSentence, sequenceSentence, unusedSentence } from '../../lib/policy/words';
import { curly } from '../../lib/quotes';

// A sequence's badge, naming the family when the finding holds for one only.
export function sequenceBadge(f: SequenceFinding) {
	const status = f.status as Exclude<SequenceFinding['status'], 'ok'>;
	const [label] = FINDING_BADGES[status];
	return findingBadge(status, f.family ? `${label}, IPv${f.family}` : label);
}

const NOTE_CLASS: Record<PolicyNote['level'], string> = { bad: 'bad', warning: 'warn', note: '' };

// One route-map's findings, then the notes on it.
function mapFindings(a: PolicyAnalysis, map: string) {
	const found = a.sequences.filter((f) => f.map === map && f.status !== 'ok');
	// Every sequence after a continue has the same reason, so they share one row.
	const [first, ...jumped] = found.filter((f) => f.status === 'not analyzed' && f.reason?.includes('continue'));
	const row = (seq: string, ...what: (string | Node)[]) => make('tr', '', make('td', 'num', seq), make('td', 'what', ...what));
	const rows = [
		...found
			.filter((f) => !jumped.includes(f))
			.map((f) => row(f === first && jumped.length ? `${f.seq}–${jumped.at(-1)!.seq}` : String(f.seq), sequenceBadge(f), ' ', sequenceSentence(f))),
		...a.notes
			.filter((n) => n.map === map)
			.map((n) => row(String(n.seq ?? ''), make('span', `badge ${NOTE_CLASS[n.level]}`, NOTE_WORDS[n.level]), ' ', curly(n.message), make('span', 'muted', ` Line ${n.line}.`))),
	];
	return make(
		'div',
		'map-findings',
		make('h3', '', make('code', '', map)),
		rows.length ? tableFrame('finding-table', [make('th', 'num', 'Seq'), 'Finding'], rows) : make('p', 'muted', NO_FINDINGS),
	);
}

const listRow = (l: PolicyAnalysis['listLines'][number]) =>
	make('tr', '', make('td', 'mono', l.text, make('span', 'muted', `Line ${l.line}, ${listName(l)}`)), make('td', 'what', findingBadge(l.status), ' ', listSentence(l)));

export function findingsOf(a: PolicyAnalysis, maps: string[]): Node[] {
	if (!maps.length && !a.listLines.length && !a.unused.length) return [];
	// Each count in its badge's word, and of a kind of finding only when there is one.
	const { 'not analyzed': unread, ...found } = countsOf(a);
	const count = (status: keyof ReturnType<typeof countsOf>, n: number) => n > 0 && stat(FINDING_BADGES[status][0], String(n));
	const notes = (level: PolicyNote['level']) => a.notes.filter((n) => n.level === level).length;
	return [
		make('div', 'head-row', make('h2', '', 'Findings'), copyButton(() => findingsText(a), 'Copy findings')),
		make(
			'div',
			'stats',
			stat('Route-maps', String(maps.length)),
			stat('Sequences', String(a.sequences.length)),
			...(Object.keys(found) as (keyof typeof found)[]).map((status) => count(status, found[status])),
			notes('bad') > 0 && stat('Missing lists', String(notes('bad'))),
			notes('warning') > 0 && stat('Warnings', String(notes('warning'))),
			count('not analyzed', unread),
		),
		...maps.map((map) => mapFindings(a, map)),
		...(a.listLines.length ? [make('h3', '', 'Lists'), tableFrame('finding-table', ['Line', 'Finding'], a.listLines.map(listRow))] : []),
		...(a.unused.length ? [make('p', 'note', unusedSentence(a.unused))] : []),
	];
}
