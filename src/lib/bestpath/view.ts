// What the BGP best-path explainer shows, built from the parsed output and the engine's decision:
// the headline, the checks against the router, a table with a column per path and a row per
// step, and a sentence per path. The page only draws it; tests/bestpath-view.test.ts pins it.
import { formatAddress } from '../ip';
import { listed, numbered } from '../format';
import { type BgpPath, type Decision, type Settings, type Step, asPathLength, asPathSegments, decide, MAX_ORDER_CHECK } from './decide';
import { type ParsedOutput, withArrival } from './parse';
import { normalizeAsPath } from '../policy/evaluate';

export type Tone = 'ok' | 'warn' | 'bad' | '';

export interface Message {
	tone: Tone;
	text: string;
	// A smaller second line: on the headline, that the router chose the same path.
	detail?: string;
}

export interface Column {
	id: string;
	// "198.51.100.6", or "this router" for a local path.
	from: string;
	state: 'best' | 'not-best' | 'invalid';
	// For the column's badge: "best", the step a path loses at ("MED"), or "not used".
	result: string;
}

export interface Cell {
	text: string;
	// lose: the step at which this path loses to the best path.
	mark?: 'lose';
	// The value as the visitor types it, for a row that can be edited.
	raw?: string;
	// The visitor changed this value.
	changed?: boolean;
}

export interface Row {
	label: string;
	steps: Step[];
	cells: Cell[];
	// The attribute a visitor can change in this row.
	field?: EditField;
}

// What a visitor can change in the table: the attributes policy or the IGP can set.
export type EditField = 'weight' | 'localPref' | 'asPath' | 'origin' | 'med' | 'igpMetric';
export type Edits = Record<string, Partial<Pick<BgpPath, EditField>>>;

export interface View {
	problems: string[];
	headline: Message;
	messages: Message[];
	columns: Column[];
	rows: Row[];
	sentences: string[];
	// The comparisons in the router's order.
	trace: string[];
	notes: string[];
	decision: Decision | null;
	// The paths as decided, with the visitor's changes, for the what-if.
	paths: BgpPath[];
	// The visitor's changes: "Path 3: local preference 100 to 201".
	changes: string[];
}

const FIELD_NAMES: Record<EditField, string> = {
	weight: 'weight',
	localPref: 'local preference',
	asPath: 'AS path',
	origin: 'origin',
	med: 'MED',
	igpMetric: 'IGP metric',
};

// A typed value for a field, or why it cannot be used. An empty MED means no MED; an empty local
// preference means none was received (the default).
export function parseEdit(field: EditField, text: string): Partial<Pick<BgpPath, EditField>> | string {
	const t = text.trim();
	const number = (max: number, name: string) => {
		if (!/^\d+$/.test(t) || Number(t) > max) return `The ${name} is a whole number from 0 to ${max.toLocaleString('en')}.`;
		return Number(t);
	};
	switch (field) {
		case 'weight': {
			const v = number(65535, 'weight');
			return typeof v === 'string' ? v : { weight: v };
		}
		case 'localPref': {
			if (!t) return { localPref: null };
			const v = number(4294967295, 'local preference');
			return typeof v === 'string' ? v : { localPref: v };
		}
		case 'med': {
			if (!t) return { med: null };
			const v = number(4294967295, 'MED');
			return typeof v === 'string' ? v : { med: v };
		}
		case 'igpMetric': {
			const v = number(4294967295, 'IGP metric');
			return typeof v === 'string' ? v : { igpMetric: v };
		}
		case 'origin': {
			const o = t.toLowerCase();
			return o === 'igp' || o === 'egp' || o === 'incomplete' ? { origin: o } : 'The origin is IGP, EGP or incomplete.';
		}
		case 'asPath': {
			const a = normalizeAsPath(t);
			return a === null ? 'The AS path is AS numbers, with {sets} and (confederation segments), or empty.' : { asPath: a };
		}
	}
}

// The visitor's edits with a what-if suggestion added: every field the suggestion changes from
// the paths as now shown.
export function withSuggestion(edits: Edits, current: BgpPath[], suggested: BgpPath[]): Edits {
	const next: Edits = Object.fromEntries(Object.entries(edits).map(([id, e]) => [id, { ...e }]));
	for (const p of suggested) {
		const now = current.find((c) => c.id === p.id);
		if (!now) continue;
		for (const field of Object.keys(FIELD_NAMES) as EditField[]) {
			if (p[field] !== now[field]) next[p.id] = { ...next[p.id], [field]: p[field] };
		}
	}
	return next;
}

const rawOf = (p: BgpPath, field: EditField): string => {
	const v = p[field];
	return v === null ? '' : String(v);
};
const shown = (field: EditField, v: BgpPath[EditField], s: Settings) =>
	v === null ? (field === 'med' ? 'not set' : `${s.defaultLocalPref} (default)`) : field === 'asPath' ? String(v) || '(none)' : String(v);

// The step names inside a sentence.
const STEP_PHRASES: Record<Step, string> = {
	weight: 'weight',
	'local-pref': 'local preference',
	local: 'locally originated',
	'as-path': 'AS path length',
	origin: 'origin',
	med: 'MED',
	'peer-type': 'eBGP over iBGP',
	igp: 'IGP metric',
	oldest: 'oldest eBGP path',
	'current-best': 'current best path',
	'router-id': 'router ID',
	cluster: 'cluster list length',
	neighbor: 'neighbor address',
};
const step = (s: Step) => STEP_PHRASES[s];
const pathName = (id: string) => `path ${id}`;
const paths = (ids: string[]) => numbered('path', ids);

const KIND_TEXT: Record<BgpPath['kind'], string> = {
	ebgp: 'eBGP peer',
	'confed-ebgp': 'confederation eBGP peer',
	ibgp: 'iBGP peer',
	local: 'this router',
};

const ORDINALS = ['newest', '2nd newest', '3rd newest'];
const arrival = (p: BgpPath, n: number) => {
	if (p.received === null) return 'not shown';
	const fromNewest = n - 1 - p.received;
	if (fromNewest === n - 1 && n > 1) return 'oldest';
	return ORDINALS[fromNewest] ?? `${fromNewest + 1}th newest`;
};

function rowsFor(all: BgpPath[], s: Settings): Row[] {
	const n = all.length;
	const def: [string, Step[], (p: BgpPath) => string, EditField?][] = [
		['Weight', ['weight'], (p) => String(p.weight), 'weight'],
		['Local preference', ['local-pref'], (p) => (p.localPref === null ? `${s.defaultLocalPref} (default)` : String(p.localPref)), 'localPref'],
		[
			'Learned from',
			['local', 'peer-type'],
			(p) => (p.kind === 'local' ? `this router${p.source === 'aggregate' ? ', aggregate' : p.source === 'sourced' ? ', network or redistribute' : ''}` : KIND_TEXT[p.kind]),
		],
		['AS path', ['as-path'], (p) => `${p.asPath || '(none)'} (length ${asPathLength(asPathSegments(p.asPath) ?? [])})`, 'asPath'],
		['Origin', ['origin'], (p) => (p.origin === 'incomplete' ? 'incomplete' : p.origin.toUpperCase()), 'origin'],
		['MED', ['med'], (p) => (p.med === null ? 'not set' : String(p.med)), 'med'],
		['IGP metric', ['igp'], (p) => String(p.igpMetric), 'igpMetric'],
		s.platform === 'ios' ? ['Arrival', ['oldest'], (p) => arrival(p, n)] : ['Current best', ['current-best'], (p) => (p.routerBest ? 'yes' : 'no')],
		[
			'Router ID',
			['router-id'],
			(p) =>
				p.kind === 'local'
					? 'this router'
					: p.originatorId !== null
						? `${formatAddress(p.originatorId, 4)} (originator)`
						: p.routerId === null
							? '—'
							: formatAddress(p.routerId, 4),
		],
		['Cluster list', ['cluster'], (p) => String(p.clusterListLength)],
		['Neighbor', ['neighbor'], (p) => (p.peer ? formatAddress(p.peer.value, p.peer.family) : '0 (local)')],
	];
	return def.map(([label, steps, show, field]) => ({
		label,
		steps,
		cells: all.map((p) => ({ text: show(p), ...(field && { raw: rawOf(p, field) }) })),
		...(field && { field }),
	}));
}

export function explain(parsed: ParsedOutput, s: Settings, configNotes: string[] = [], edits: Edits = {}): View {
	const notes = [...configNotes, ...parsed.notes];
	const empty: View = {
		problems: parsed.problems,
		headline: { tone: '', text: '' },
		messages: [],
		columns: [],
		rows: [],
		sentences: [],
		trace: [],
		notes,
		decision: null,
		paths: [],
		changes: [],
	};
	if (parsed.problems.length) return empty;
	const real = withArrival(parsed, s);
	const all = real.map((p) => ({ ...p, ...edits[p.id] }));
	const changes: string[] = [];
	const edited = new Set<string>();
	real.forEach((p, i) => {
		for (const field of Object.keys(FIELD_NAMES) as EditField[]) {
			if (all[i][field] === p[field]) continue;
			edited.add(`${p.id}:${field}`);
			changes.push(`Path ${p.id}: ${FIELD_NAMES[field]} ${shown(field, p[field], s)} to ${shown(field, all[i][field], s)}`);
		}
	});
	const d = decide(all, s);
	const rows = rowsFor(all, s);
	for (const row of rows) {
		if (!row.field) continue;
		row.cells.forEach((c, i) => {
			if (edited.has(`${all[i].id}:${row.field}`)) c.changed = true;
		});
	}
	const byId = new Map(d.paths.map((p) => [p.id, p]));

	const columns: Column[] = all.map((p) => {
		const r = byId.get(p.id);
		const state = r?.state ?? 'not-best';
		const against = r?.againstBest;
		const result =
			state === 'best'
				? 'best'
				: state === 'invalid'
					? 'not used'
					: against?.winner === d.best && against?.step
						? step(against.step)
						: d.status === 'decided'
							? 'see below'
							: '';
		return { id: p.id, from: p.kind === 'local' ? 'this router' : p.peer ? formatAddress(p.peer.value, p.peer.family) : '—', state, result };
	});
	for (const r of d.paths) {
		const a = r.againstBest;
		if (r.state !== 'not-best' || !a?.step || a.winner !== d.best) continue;
		const row = rows.find((x) => x.steps.includes(a.step as Step));
		const i = all.findIndex((p) => p.id === r.id);
		if (row) row.cells[i] = { ...row.cells[i], mark: 'lose' };
	}
	// What the router says about each path.
	const marks = parsed.paths.map((p) => (p.path.routerBest ? 'best' : p.multipath ? 'multipath' : (p.routerReason ?? (p.path.invalid ? 'not valid' : '—'))));
	if (marks.some((m) => m !== '—')) rows.push({ label: 'Router says', steps: [], cells: marks.map((text) => ({ text })) });

	const messages: Message[] = [];
	let headline: Message;
	const best = d.best;
	switch (d.status) {
		case 'decided':
			headline = parsed.unreadPaths
				? { tone: 'warn', text: `Path ${best} is the best of the paths that were read, but ${parsed.unreadPaths} of the output’s paths could not be read or ${parsed.unreadPaths === 1 ? 'is' : 'are'} missing, and could win.` }
				: { tone: 'ok', text: `Path ${best} is the best path.` };
			break;
		case 'depends-on-order':
			headline = { tone: 'warn', text: `The best path depends on the order the paths arrived in, which the output does not show: ${listed(d.candidates.map(pathName))} could each be best.` };
			break;
		case 'no-valid-path':
			headline = { tone: 'bad', text: 'No path is valid, so there is no best path.' };
			break;
		default:
			headline = { tone: 'warn', text: `Not decided: ${d.reasons.join(' ')}` };
	}

	const marked = all.filter((p) => p.routerBest).map((p) => p.id);
	// With changed values the router's mark is a fact about the real ones, not a check.
	if (changes.length) {
		messages.push({
			tone: 'warn',
			text: `These are your changed values. ${marked.length ? `On the real ones, the router chose ${paths(marked)}.` : ''}`.trim(),
		});
	} else if (best && d.agreesWithRouter === true) headline.detail = `The router chose path ${best} too.`;
	else if (best && d.agreesWithRouter === false) {
		messages.push({
			tone: 'bad',
			text: `The router chose ${paths(marked)}. Check the settings below: the router may have best-path settings that are not in the output. If they match, I would like to hear about it.`,
		});
	} else if (d.status !== 'decided' && marked.length) messages.push({ tone: '', text: `The router chose ${paths(marked)}.` });
	else if (parsed.noBest && best) {
		messages.push({ tone: 'bad', text: 'The router says it has no best path, and the output does not show why. What this tool gives is only what the listed values would decide.' });
	} else if (!marked.length && parsed.listedBest !== null) messages.push({ tone: 'warn', text: `The router chose path ${parsed.listedBest}, which was not read.` });
	else if (!marked.length) messages.push({ tone: '', text: 'The output does not mark a best path.' });

	if (d.usedRouterMarker) {
		messages.push({
			tone: '',
			text: 'Between two eBGP paths that are equal up to the router ID, NX-OS keeps the path it chose before. That is taken from the router’s own mark, so for that comparison the check above is not independent.',
		});
	}
	const arrivalMatters = s.platform === 'ios' || !s.deterministicMed;
	if (d.status === 'decided' && d.candidates.length > 1) {
		const others = d.candidates.filter((id) => id !== best);
		messages.push({
			tone: 'warn',
			text: `Had the paths arrived in another order, ${listed(others.map(pathName))} could be best instead: without deterministic MED, MED is compared only between some pairs, so the order of comparison decides. ${s.platform === 'ios' ? '"bgp deterministic-med"' : 'Removing "bestpath med non-deterministic"'} makes the choice the same in every order.`,
		});
	}
	if (d.status === 'decided' && arrivalMatters && !d.orderChecked) messages.push({ tone: '', text: `There are more than ${MAX_ORDER_CHECK} paths, so other orders of arrival were not tried.` });

	const mp = d.multipath;
	const routerMultipath = parsed.paths.filter((p) => p.multipath || (p.path.routerBest && parsed.paths.some((q) => q.multipath))).map((p) => p.path.id);
	if (mp?.status === 'decided' && mp.installed.length > 1) {
		messages.push({ tone: 'ok', text: `Multipath installs ${paths(mp.installed)}, path ${mp.installed[0]} first.` });
	} else if (mp?.status === 'not-modelled') {
		messages.push({ tone: 'warn', text: `Multipath is not modelled: ${mp.reason}` });
	} else if (mp && routerMultipath.length) {
		messages.push({ tone: '', text: `Multipath installs only the best path: ${mp.reason ?? 'no other path is equal to it.'}` });
	}
	if (!changes.length && mp && mp.status !== 'not-modelled' && routerMultipath.length && [...routerMultipath].sort().join() !== (mp.installed.length > 1 ? [...mp.installed].sort() : []).join()) {
		messages.push({ tone: 'bad', text: `The router marks ${paths(routerMultipath)} as multipath. Check maximum-paths and the other settings below.` });
	}

	const sentences: string[] = [];
	for (const r of d.paths) {
		if (r.state === 'invalid') {
			sentences.push(`Path ${r.id} is not used: ${r.invalid}.`);
			continue;
		}
		if (r.state === 'best' || !best || !r.againstBest) continue;
		const a = r.againstBest;
		if (a.winner === best && a.step) sentences.push(`Path ${r.id} loses to path ${best} at ${step(a.step)}: ${a.detail}.`);
		else if (a.winner === r.id && a.step) {
			const lost = d.trace.find((o) => o.loser === r.id);
			sentences.push(
				`Path ${r.id} would beat path ${best} at ${step(a.step)} (${a.detail}), but it lost earlier${lost?.winner && lost.step ? ` to path ${lost.winner} at ${step(lost.step)}` : ''}, and path ${best} went on to win: the order of comparison decides here.`,
			);
		} else if (a.step) sentences.push(`Path ${r.id} against path ${best}: ${step(a.step)} is not modelled. ${a.detail}`);
		else sentences.push(a.detail);
	}
	if (mp) for (const l of mp.left) sentences.push(`Path ${l.id} is not a multipath: ${l.reason}.`);

	const trace = d.trace.map((o) =>
		o.winner && o.loser && o.step ? `Path ${o.winner} beats path ${o.loser} at ${step(o.step)}: ${o.detail}.` : o.detail,
	);
	return { problems: [], headline, messages, columns, rows, sentences, trace, notes, decision: d, paths: all, changes };
}

// The answer as text, for a change ticket: the verdict, the visitor's changes if any, then each
// path with its reason.
export function findingsText(v: View, prefix: string | null): string {
	if (v.problems.length) return v.problems.join('\n');
	return [
		`${prefix ? `${prefix}: ` : ''}${v.headline.text}${v.headline.detail ? ` ${v.headline.detail}` : ''}`,
		...v.messages.map((m) => m.text),
		...v.changes.map((c) => `Changed here: ${c}`),
		...v.sentences,
	].join('\n');
}
