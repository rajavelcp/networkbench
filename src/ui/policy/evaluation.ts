// What a route-map does to a route, on the route policy simulator's page: each sequence with its
// lines, the attributes before and after, and the same in a line each for several routes.

import { make, tableFrame } from '../../lib/dom';
import { formatAddress } from '../../lib/ip';
import type { Platform } from '../../lib/platform';
import type { PolicyAnalysis } from '../../lib/policy/analyze';
import { type Evaluation, type Route, type SequenceTrace, formatCommunity } from '../../lib/policy/evaluate';
import { sequenceSentence } from '../../lib/policy/words';
import { curly } from '../../lib/quotes';
import { sequenceBadge } from './findings';

function verdictBadge(permitted: boolean | null) {
	const [label, tone] = permitted === null ? ['cannot tell', 'warn'] : permitted ? ['permit', 'ok'] : ['deny', 'bad'];
	return make('span', `badge ${tone}`, label);
}

const STATUS_CLASS: Record<SequenceTrace['status'], string> = {
	matched: 'ok',
	'no match': '',
	'cannot tell': 'warn',
	skipped: '',
	'not reached': '',
};

// The finding for a sequence, as a badge beside its row in the trace.
function traceBadge(analysis: PolicyAnalysis, map: string, seq: number) {
	const f = analysis.sequences.find((x) => x.map === map && x.seq === seq);
	if (!f || f.status === 'ok' || f.status === 'not analyzed') return null;
	const badge = sequenceBadge(f);
	badge.title = sequenceSentence(f);
	return make('span', '', ' ', badge);
}

const lineRow = (kind: string, mark: string, text: string, what: string) => make('tr', `line-row ${kind}`, make('td', 'num mark', mark), make('td', 'mono', text), make('td', 'what', what));

// A sequence, then its match lines and its set lines.
function sequenceRows(t: SequenceTrace, decided: boolean, badge: Node | null) {
	return [
		make(
			'tr',
			`seq-row ${t.status.replace(' ', '-')}${decided ? ' current' : ''}`,
			make('td', 'num', String(t.seq)),
			make('td', 'mono', t.action),
			make('td', 'what', make('span', `badge ${STATUS_CLASS[t.status]}`, t.status), badge, t.note ? ` ${t.note}` : ''),
		),
		...t.matches.map((m) => {
			const reason = curly(m.reason);
			return m.result === null ? lineRow('unsure', '?', m.text, reason) : m.result ? lineRow('yes', '✓', m.text, reason) : lineRow('no', '✗', m.text, reason);
		}),
		...t.sets.map((s) => (s.problem ? lineRow('unsure', '?', s.text, curly(s.problem)) : lineRow('set', '→', s.text, curly(s.change ?? '')))),
	];
}

export function evaluationOf(e: Evaluation, platform: Platform, map: string, analysis: PolicyAnalysis): HTMLElement {
	const rows = e.trace.flatMap((t) => sequenceRows(t, t.seq === e.decidedBy && t.status === 'matched', traceBadge(analysis, map, t.seq)));
	return make(
		'div',
		'evaluation',
		make('div', 'verdict', verdictBadge(e.permitted), ' ', curly(e.reason)),
		make('h3', '', 'Sequence by sequence'),
		tableFrame('trace', [make('th', 'num', 'Seq'), 'Line', 'Result'], rows),
		...(e.after ? [make('h3', '', 'Attributes'), attributes(e.before, e.after, e.unsure)] : []),
		platform === 'nxos' && e.trace.some((t) => t.note?.includes('continue')) && make('p', 'muted', 'Cisco does not document continue on NX-OS.'),
	);
}

const nextHop = (h: Route['nextHop']) => (h ? formatAddress(h.value, h.family) : '—');
// Each attribute with the name `unsure` calls it by.
const ATTRIBUTES: [label: string, name: string, read: (route: Route) => string][] = [
	['AS path', 'AS path', (r) => r.asPath || '(empty)'],
	['Communities', 'communities', (r) => r.communities.map(formatCommunity).join(' ') || '—'],
	['Local preference', 'local preference', (r) => String(r.localPref)],
	['MED', 'MED', (r) => String(r.med)],
	['Weight', 'weight', (r) => String(r.weight)],
	['Origin', 'origin', (r) => r.origin],
	['Tag', 'tag', (r) => String(r.tag)],
	['Next hop', 'next hop', (r) => nextHop(r.nextHop)],
];

function attributes(before: Route, after: Route, unsure: string[]) {
	const rows = ATTRIBUTES.map(([label, name, read]) => {
		const doubt = unsure.includes(name);
		const changed = read(before) !== read(after);
		return make(
			'tr',
			changed ? 'changed' : doubt ? 'unsure' : '',
			make('td', '', label),
			make('td', 'mono', read(before)),
			make('td', 'mono', read(after), doubt && make('span', 'badge warn', 'cannot tell')),
		);
	});
	const others = unsure.filter((u) => !ATTRIBUTES.some(([, name]) => name === u));
	return make('div', '', tableFrame('attrs', ['Attribute', 'Before', 'After'], rows), others.length > 0 && make('p', 'muted', `Not modelled, so its effect is not shown: ${others.join('; ')}.`));
}

// A route, its result and why, which stack on a phone, each under its heading.
function batchRow(line: string, result: Node, whyClass: string, ...why: (string | Node)[]) {
	const cells = [make('td', 'mono', make('span', '', line)), make('td', '', make('span', '', result)), make('td', whyClass, make('span', '', ...why))];
	cells.forEach((cell, i) => (cell.dataset.label = BATCH_HEAD[i]));
	return make('tr', '', ...cells);
}
const BATCH_HEAD = ['Route', 'Result', 'Why'];

// Several routes, a row each. An outcome that is text says why the line was not read.
export function batchOf(items: { line: string; outcome: Evaluation | string }[]): Node[] {
	if (!items.length) return [];
	const count = (permitted: boolean | null) => items.filter(({ outcome }) => typeof outcome !== 'string' && outcome.permitted === permitted).length;
	const rows = items.map(({ line, outcome }) => {
		if (typeof outcome === 'string') return batchRow(line, make('span', 'badge', 'not read'), 'what error', outcome);
		const changes = outcome.trace.flatMap((t) => t.sets.flatMap((s) => s.change || []));
		return batchRow(line, verdictBadge(outcome.permitted), 'what', curly(outcome.reason), ...changes.map((c) => make('span', 'line-note', curly(c))));
	});
	return [
		make('p', 'muted', `${count(true)} permitted, ${count(false)} denied${count(null) ? `, ${count(null)} cannot tell` : ''}.`),
		tableFrame('stack batch-table', BATCH_HEAD, rows),
	];
}
