// The sentences the BGP route policy simulator's page prints for its findings, and the same
// findings as plain text. Kept out of the page's script so the tests can check them.
import { capital, numbered } from '../format';
import type { ListKind, ListLineFinding, PolicyAnalysis, PolicyNote, SequenceFinding, UnusedList } from './analyze';

export const NO_FINDINGS = 'Nothing found: every sequence can match some route.';

export const NOTE_WORDS: Record<PolicyNote['level'], string> = { bad: 'Missing', warning: 'Warning', note: 'Not modelled' };

const KIND_NAMES: Record<ListKind, string> = { 'prefix-list': 'prefix-list', 'as-path': 'AS-path list', community: 'community list' };

// "IPv6 prefix-list CUSTOMERS"
export const listName = (l: ListLineFinding | UnusedList) => `${l.family === 6 ? 'IPv6 ' : ''}${KIND_NAMES[l.kind]} ${l.name}`;

export function sequenceSentence(f: SequenceFinding) {
	const scope = f.family ? ` This holds for IPv${f.family} routes; what the sequence does with IPv${f.family === 4 ? 6 : 4} routes is not documented.` : '';
	const many = f.by.length > 1;
	const by = capital(numbered('seq', f.by));
	switch (f.status) {
		case 'never':
			return `No route can meet its match lines.${scope}`;
		case 'shadowed': {
			const all = f.catchAll !== undefined ? `Seq ${f.catchAll} has no match lines, so it takes every route. ` : '';
			return `${all}${by} take${many ? '' : 's'} every route this sequence matches first, with a different action or set lines, so it never applies.${scope}`;
		}
		case 'redundant':
			return `${by} already ${many ? 'do' : 'does'} the same with every route this sequence matches.${scope}`;
		default:
			return f.reason ?? '';
	}
}

export function listSentence(l: ListLineFinding) {
	const by = numbered('line', l.by);
	const many = l.by.length > 1;
	switch (l.status) {
		case 'shadowed':
			return `Never matches: ${by} take${many ? '' : 's'} every route first, with the opposite action.`;
		case 'redundant':
			return `Never matches: ${by} already ${many ? 'do' : 'does'} the same with every route.`;
		case 'unneeded':
			return `Can be removed: ${by} would do the same.`;
		default:
			return l.message ?? '';
	}
}

export function unusedSentence(unused: UnusedList[]) {
	const names = unused.map((u) => `${listName(u)} (line ${u.line})`);
	return `Not used by anything in the paste: ${names.join(', ')}. ${unused.length === 1 ? 'It' : 'They'} may be used elsewhere in the full configuration.`;
}

// How many sequences and list lines have each kind of finding, so that no row goes uncounted.
// The page shows every kind named here, in this order, and "not analyzed" last.
export function countsOf(a: PolicyAnalysis) {
	const counts = { never: 0, shadowed: 0, redundant: 0, unneeded: 0, rejected: 0, 'not analyzed': 0 };
	for (const { status } of [...a.sequences, ...a.listLines]) if (status !== 'ok') counts[status]++;
	return counts;
}

// Every finding as plain text, a line each, for a change ticket or a review.
export function findingsText(a: PolicyAnalysis): string {
	const out: string[] = [];
	for (const f of a.sequences) {
		if (f.status === 'ok') continue;
		const label = f.status === 'never' ? 'never matches' : f.status;
		out.push(`${f.map}, seq ${f.seq} (line ${f.line}, ${label}): ${sequenceSentence(f)}`);
	}
	for (const n of a.notes) {
		const where = n.map ? `${n.map}${n.seq === undefined ? '' : `, seq ${n.seq}`} (line ${n.line}, ` : `Line ${n.line} (`;
		out.push(`${where}${NOTE_WORDS[n.level].toLowerCase()}): ${n.message}`);
	}
	for (const l of a.listLines) out.push(`${capital(listName(l))} (line ${l.line}, ${l.status}): “${l.text.trim()}”: ${listSentence(l)}`);
	if (a.unused.length) out.push(unusedSentence(a.unused));
	return out.length ? out.join('\n') : NO_FINDINGS;
}
