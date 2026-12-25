// Chooses the best of a prefix's BGP paths as Cisco documents it, and says why each path won or lost.
//
// Sources (read 2026-11-29):
// - IOS-XE: "Select BGP Best-path Algorithm", Cisco document 13753 (updated 2026-04-28), and
//   "How the bgp deterministic-med Command Differs from the bgp always-compare-med Command",
//   document 16046: without deterministic-med the paths are compared in pairs from the newest to
//   the oldest; with it, paths from the same AS are grouped and the groups' best paths compared.
// - NX-OS: Cisco Nexus 9000 Series NX-OS Unicast Routing Configuration Guide, Release 10.6(x)
//   (updated 2026-04-27): "BGP path selection" (comparing pairs of paths, the order of
//   comparisons, best-path change suppression), "Load sharing and multipath" and the bestpath
//   options under "Tune BGP".
//
// Where the documents are silent or disagree, the answer is "not modelled", with the reason:
// a decision is never made on a guess. Cases that are not modelled:
// - IOS-XE: MED between a confederation-only path and an internal one without med-confed; the
//   missing MED value with missing-as-worst, given as both 4,294,967,294 and 4,294,967,295; the
//   oldest-path rule without the order the paths arrived in.
// - NX-OS: a confederation peer against an internal or external one (the guide names only
//   those two); med confed on internal paths; multipath with more candidates than maximum-paths.
// - Both: AIGP, the cost community and other attributes a path carries that the algorithm here
//   does not compare (the caller lists them in `unmodelled`).
//
// Two readings of the documents, kept here so they can be revisited:
// - "Neighboring AS" for MED follows RFC 4271 9.1.2.2: a path with no AS path, or whose first
//   segment after the confederation segments is an AS_SET, is from the local AS.
// - NX-OS step 10 ("the path selected the last time") is read as: between two eBGP paths, the
//   router's current best path wins; between two others, router IDs decide. The current best is
//   taken from the router's own marker (`routerBest`), and the result says when it decided.
// - IOS-XE skips the oldest-path rule when there is no current best path (a neighbor went down);
//   the paths are taken to be steady, with a current best.
import type { Family } from '../acl/space';
import { formatAddress } from '../ip';
import { type Origin, normalizeAsPath } from '../policy/evaluate';

export type Platform = 'ios' | 'nxos';
// ebgp: an external peer; confed-ebgp: a peer in another member AS of the confederation.
export type PeerKind = 'ebgp' | 'confed-ebgp' | 'ibgp' | 'local';
// IOS-XE shows network and redistributed paths alike as "sourced", and ranks them together.
export type LocalSource = 'sourced' | 'aggregate';

export interface Address {
	family: Family;
	value: bigint;
}

export interface BgpPath {
	id: string;
	// As Cisco shows it: "65001 {64512,64513}", "(65010 65011) 65001", or "" for a local route.
	asPath: string;
	origin: Origin;
	// null: the path has no MED attribute.
	med: number | null;
	// null: no LOCAL_PREF received (IOS-XE then uses bgp default local-preference).
	localPref: number | null;
	weight: number;
	kind: PeerKind;
	// How a local path was originated (IOS-XE prefers network and redistribute to aggregate).
	source?: LocalSource;
	// The IGP metric to the BGP next hop.
	igpMetric: number;
	// The BGP router ID of the peer the path came from; ignored for local paths.
	routerId: bigint | null;
	originatorId: bigint | null;
	clusterListLength: number;
	// The neighbor's address; null for a local path (address 0).
	peer: Address | null;
	// When the path arrived: 0 for the first, higher for later. null: not known.
	received: number | null;
	// The router marks this path as its best.
	routerBest: boolean;
	// Why the router cannot use the path (next hop inaccessible, received only, ...).
	invalid?: string;
	// Attributes the path carries that change the decision and are not modelled (AIGP, ...).
	unmodelled?: string[];
}

export interface Settings {
	platform: Platform;
	// IOS-XE bgp always-compare-med; NX-OS bestpath always-compare-med.
	alwaysCompareMed: boolean;
	// IOS-XE bgp deterministic-med (off by default); NX-OS groups by default, and
	// bestpath med non-deterministic turns that off.
	deterministicMed: boolean;
	medMissingAsWorst: boolean;
	medConfed: boolean;
	// IOS-XE only: bgp bestpath as-path ignore.
	asPathIgnore: boolean;
	compareRouterId: boolean;
	// NX-OS only: bestpath igp-metric ignore.
	igpMetricIgnore: boolean;
	// NX-OS only: bestpath as-path multipath-relax.
	multipathRelax: boolean;
	// IOS-XE bgp default local-preference.
	defaultLocalPref: number;
	// maximum-paths (eBGP) and maximum-paths ibgp: the most paths installed, best included.
	maximumPaths: number;
	maximumPathsIbgp: number;
}

export const defaultSettings = (platform: Platform): Settings => ({
	platform,
	alwaysCompareMed: false,
	deterministicMed: platform === 'nxos',
	medMissingAsWorst: false,
	medConfed: false,
	asPathIgnore: false,
	compareRouterId: false,
	igpMetricIgnore: false,
	multipathRelax: false,
	defaultLocalPref: 100,
	maximumPaths: 1,
	maximumPathsIbgp: 1,
});

// Options that exist only in one platform's documents.
export function settingProblems(s: Settings): string[] {
	const problems: string[] = [];
	if (s.platform === 'nxos' && s.asPathIgnore) problems.push('NX-OS documents no "as-path ignore" for the best-path algorithm.');
	if (s.platform === 'ios' && s.igpMetricIgnore) problems.push('Cisco’s IOS-XE best-path document has no "igp-metric ignore".');
	if (s.platform === 'ios' && s.multipathRelax) problems.push('Cisco’s IOS-XE best-path document does not describe "as-path multipath-relax".');
	for (const [name, n] of [['maximum-paths', s.maximumPaths], ['maximum-paths ibgp', s.maximumPathsIbgp]] as const) {
		if (!Number.isInteger(n) || n < 1) problems.push(`${name} must be a whole number of 1 or more.`);
	}
	return problems;
}

// --- AS paths

interface Segment {
	type: 'seq' | 'set' | 'confed';
	asns: number[];
}

export function asPathSegments(text: string): Segment[] | null {
	const tidy = normalizeAsPath(text);
	if (tidy === null) return null;
	const segments: Segment[] = [];
	for (const token of tidy.match(/\{[^}]*\}|\([^)]*\)|\S+/g) ?? []) {
		const asns = (token.match(/\d+/g) ?? []).map(Number);
		if (token.startsWith('{')) segments.push({ type: 'set', asns });
		else if (token.startsWith('(')) segments.push({ type: 'confed', asns });
		else {
			const last = segments.at(-1);
			if (last?.type === 'seq') last.asns.push(...asns);
			else segments.push({ type: 'seq', asns });
		}
	}
	return segments;
}

// Both documents: an AS_SET counts as one, confederation segments are not counted.
export const asPathLength = (segments: Segment[]): number =>
	segments.reduce((n, s) => n + (s.type === 'seq' ? s.asns.length : s.type === 'set' ? 1 : 0), 0);

type Neighbor = { as: number } | 'internal' | 'confed-only';

function neighborOf(segments: Segment[]): Neighbor {
	const rest = segments.filter((s, i) => !(s.type === 'confed' && segments.slice(0, i).every((t) => t.type === 'confed')));
	if (rest.length === 0) return segments.length > 0 ? 'confed-only' : 'internal';
	return rest[0].type === 'seq' ? { as: rest[0].asns[0] } : 'internal';
}

const sameNeighbor = (x: Neighbor, y: Neighbor) =>
	typeof x === 'object' && typeof y === 'object' ? x.as === y.as : x === y;

// --- Comparing two paths

export type Step =
	| 'weight'
	| 'local-pref'
	| 'local'
	| 'as-path'
	| 'origin'
	| 'med'
	| 'peer-type'
	| 'igp'
	| 'oldest'
	| 'current-best'
	| 'router-id'
	| 'cluster'
	| 'neighbor';

export const STEP_NAMES: Record<Step, string> = {
	weight: 'Weight',
	'local-pref': 'Local preference',
	local: 'Locally originated',
	'as-path': 'AS path length',
	origin: 'Origin',
	med: 'MED',
	'peer-type': 'eBGP over iBGP',
	igp: 'IGP metric to the next hop',
	oldest: 'Oldest eBGP path',
	'current-best': 'Current best path',
	'router-id': 'Router ID',
	cluster: 'Cluster list length',
	neighbor: 'Neighbor address',
};

export const STEPS: Record<Platform, Step[]> = {
	ios: ['weight', 'local-pref', 'local', 'as-path', 'origin', 'med', 'peer-type', 'igp', 'oldest', 'router-id', 'cluster', 'neighbor'],
	nxos: ['weight', 'local-pref', 'local', 'as-path', 'origin', 'med', 'peer-type', 'igp', 'current-best', 'router-id', 'cluster', 'neighbor'],
};

// The result of one comparison. winner and loser are null when it is not modelled.
export interface Outcome {
	winner: string | null;
	loser: string | null;
	step: Step | null;
	// "weight 200 against 0", or why the comparison is not modelled.
	detail: string;
}

// -1: a is better, 1: b is better, 0: equal at this step, string: not modelled, with the reason.
type Verdict = -1 | 0 | 1 | string;

const lower = (x: number | bigint, y: number | bigint): Verdict => (x < y ? -1 : x > y ? 1 : 0);
// Read once per AS path text: trying every order compares the same paths many times.
const SEGMENTS = new Map<string, Segment[]>();
const segmentsOf = (p: BgpPath): Segment[] => {
	let s = SEGMENTS.get(p.asPath);
	if (!s) {
		const read = asPathSegments(p.asPath);
		if (!read) throw new Error(`Path ${p.id}: the AS path "${p.asPath}" cannot be read.`);
		if (SEGMENTS.size > 10000) SEGMENTS.clear();
		SEGMENTS.set(p.asPath, (s = read));
	}
	return s;
};

const MED_HIGH = 4294967294;
// The MED values a path may be compared with. IOS-XE's document gives two values for a missing
// MED with missing-as-worst, and says a received 4,294,967,295 is both changed to 4,294,967,294
// and kept; each case keeps both values, and a comparison they would decide differently is not
// modelled.
function medValues(p: BgpPath, s: Settings): number[] {
	if (p.med === null) {
		if (!s.medMissingAsWorst) return [0];
		return s.platform === 'ios' ? [MED_HIGH, MED_HIGH + 1] : [MED_HIGH + 1];
	}
	if (s.platform === 'ios' && p.med === MED_HIGH + 1) return [MED_HIGH, MED_HIGH + 1];
	return [p.med];
}

// Whether MED is compared between two paths: true, false, or not modelled.
export function medComparable(a: BgpPath, b: BgpPath, s: Settings): true | false | string {
	if (s.alwaysCompareMed) return true;
	let x = neighborOf(segmentsOf(a));
	let y = neighborOf(segmentsOf(b));
	if (s.platform === 'nxos') {
		// NX-OS c: only confederation segments, or those followed by an AS_SET: internal.
		if (x === 'confed-only') x = 'internal';
		if (y === 'confed-only') y = 'internal';
		if (s.medConfed && (x === 'internal' || y === 'internal')) {
			return 'NX-OS documents "med confed" in one line, which does not say how it compares MED on paths from inside the AS.';
		}
		return sameNeighbor(x, y);
	}
	if (x === 'confed-only' || y === 'confed-only') {
		if (x === y && s.medConfed) return true;
		if (typeof x === 'object' || typeof y === 'object') return false;
		return 'Cisco’s document does not say whether MED is compared between paths from inside the confederation without "bgp bestpath med confed".';
	}
	return sameNeighbor(x, y);
}

const isExternalIos = (p: BgpPath) => p.kind === 'ebgp';
const effectiveRouterId = (p: BgpPath): bigint | 'self' | null => (p.kind === 'local' ? 'self' : (p.originatorId ?? p.routerId));
const peerValue = (p: BgpPath): Address => p.peer ?? { family: 4, value: 0n };

const ORIGIN_RANK: Record<Origin, number> = { igp: 0, egp: 1, incomplete: 2 };
const KIND_NAME: Record<PeerKind, string> = { ebgp: 'eBGP', 'confed-ebgp': 'confederation eBGP', ibgp: 'iBGP', local: 'locally originated' };

interface StepRule {
	verdict(a: BgpPath, b: BgpPath, s: Settings): Verdict;
	show(p: BgpPath, s: Settings): string;
}

const RULES: Record<Step, StepRule> = {
	weight: { verdict: (a, b) => lower(b.weight, a.weight), show: (p) => `weight ${p.weight}` },
	'local-pref': {
		verdict(a, b, s) {
			if (s.platform === 'nxos' && (a.localPref === null || b.localPref === null)) {
				return 'The NX-OS guide does not say what local preference a path without one has.';
			}
			return lower(b.localPref ?? s.defaultLocalPref, a.localPref ?? s.defaultLocalPref);
		},
		show: (p, s) => (p.localPref === null ? `local preference ${s.defaultLocalPref} (the default)` : `local preference ${p.localPref}`),
	},
	local: {
		verdict(a, b, s) {
			const la = a.kind === 'local';
			const lb = b.kind === 'local';
			if (la !== lb) return la ? -1 : 1;
			if (!la || s.platform === 'nxos') return 0;
			if (!a.source || !b.source) return 'How a local path was originated is not known.';
			return lower(Number(a.source === 'aggregate'), Number(b.source === 'aggregate'));
		},
		show: (p) =>
			p.kind === 'local'
				? `locally originated${p.source === 'aggregate' ? ' (aggregate)' : p.source === 'sourced' ? ' (network or redistribute)' : ''}`
				: `learned from a ${KIND_NAME[p.kind]} peer`,
	},
	'as-path': {
		verdict: (a, b, s) => (s.platform === 'ios' && s.asPathIgnore ? 0 : lower(asPathLength(segmentsOf(a)), asPathLength(segmentsOf(b)))),
		show: (p) => `AS path length ${asPathLength(segmentsOf(p))}`,
	},
	origin: { verdict: (a, b) => lower(ORIGIN_RANK[a.origin], ORIGIN_RANK[b.origin]), show: (p) => `origin ${p.origin === 'incomplete' ? 'incomplete' : p.origin.toUpperCase()}` },
	med: {
		verdict(a, b, s) {
			const comparable = medComparable(a, b, s);
			if (comparable !== true) return comparable === false ? 0 : comparable;
			const verdicts = new Set(medValues(a, s).flatMap((x) => medValues(b, s).map((y) => lower(x, y))));
			if (verdicts.size > 1) return 'Cisco’s document gives two values for this MED (4,294,967,294 and 4,294,967,295), and the two would decide differently.';
			return [...verdicts][0];
		},
		show: (p, s) => (p.med === null ? `no MED (counted as ${s.medMissingAsWorst ? 'the highest' : '0'})` : `MED ${p.med}`),
	},
	'peer-type': {
		verdict(a, b, s) {
			if (s.platform === 'ios') return lower(Number(!isExternalIos(a)), Number(!isExternalIos(b)));
			const ca = a.kind === 'confed-ebgp';
			const cb = b.kind === 'confed-ebgp';
			if (ca !== cb) return 'The NX-OS guide compares internal and external peers only, not a confederation peer.';
			return lower(Number(a.kind !== 'ebgp'), Number(b.kind !== 'ebgp'));
		},
		show: (p) => KIND_NAME[p.kind],
	},
	igp: {
		verdict: (a, b, s) => (s.platform === 'nxos' && s.igpMetricIgnore ? 0 : lower(a.igpMetric, b.igpMetric)),
		show: (p) => `IGP metric ${p.igpMetric}`,
	},
	oldest: {
		verdict(a, b, s) {
			if (a.kind !== 'ebgp' || b.kind !== 'ebgp' || s.compareRouterId) return 0;
			if (a.routerId !== null && a.routerId === b.routerId) return 0;
			if (a.received === null || b.received === null) return 'The order the two eBGP paths arrived in is not known.';
			return lower(a.received, b.received);
		},
		show: (p) => (p.received === null ? 'arrival not known' : `received ${ordinal(p.received + 1)}`),
	},
	'current-best': {
		verdict(a, b, s) {
			if (a.kind !== 'ebgp' || b.kind !== 'ebgp' || s.compareRouterId || a.routerBest === b.routerBest) return 0;
			return a.routerBest ? -1 : 1;
		},
		show: (p) => (p.routerBest ? 'the current best path' : 'not the current best path'),
	},
	'router-id': {
		verdict(a, b) {
			const x = effectiveRouterId(a);
			const y = effectiveRouterId(b);
			if (x === 'self' || y === 'self') return x === y ? 0 : 'A local path’s router ID is not compared with a peer’s in Cisco’s documents.';
			if (x === null || y === null) return 'The router ID of the peer is not known.';
			return lower(x, y);
		},
		show: (p) =>
			p.kind === 'local'
				? 'this router’s own ID'
				: p.originatorId !== null
					? `originator ID ${formatAddress(p.originatorId, 4)}`
					: `router ID ${p.routerId === null ? 'not known' : formatAddress(p.routerId, 4)}`,
	},
	cluster: { verdict: (a, b) => lower(a.clusterListLength, b.clusterListLength), show: (p) => `cluster list length ${p.clusterListLength}` },
	neighbor: {
		verdict(a, b) {
			const x = peerValue(a);
			const y = peerValue(b);
			if (x.family !== y.family && x.value !== 0n && y.value !== 0n) return 'The two neighbors’ addresses are of different families, and Cisco’s documents do not say how they compare.';
			return lower(x.value, y.value);
		},
		show: (p) => (p.peer === null ? 'neighbor 0 (local)' : `neighbor ${formatAddress(p.peer.value, p.peer.family)}`),
	},
};

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;

export function comparePaths(a: BgpPath, b: BgpPath, s: Settings): Outcome {
	for (const step of STEPS[s.platform]) {
		const rule = RULES[step];
		const v = rule.verdict(a, b, s);
		if (typeof v === 'string') return { winner: null, loser: null, step, detail: v };
		if (v === 0) continue;
		const [w, l] = v < 0 ? [a, b] : [b, a];
		return { winner: w.id, loser: l.id, step, detail: `${rule.show(w, s)} against ${rule.show(l, s)}` };
	}
	return { winner: null, loser: null, step: null, detail: `Paths ${a.id} and ${b.id} are equal in every attribute this tool compares.` };
}

// --- Choosing the best path

export interface PathResult {
	id: string;
	state: 'best' | 'not-best' | 'invalid';
	invalid?: string;
	// The comparison with the best path, as the router would make it.
	againstBest?: Outcome;
}

export interface Multipath {
	// off: maximum-paths is 1 for the best path's kind, or the best path is local.
	status: 'decided' | 'off' | 'not-modelled';
	// The installed paths, the best first.
	installed: string[];
	reason?: string;
	// Paths that are not candidates, and why.
	left: { id: string; reason: string }[];
}

export interface Decision {
	status: 'decided' | 'depends-on-order' | 'not-modelled' | 'no-valid-path';
	best: string | null;
	reasons: string[];
	// The paths that would be best in some order of arrival or comparison (more than one when
	// the order matters).
	candidates: string[];
	// false when there are more paths than MAX_ORDER_CHECK and the orders were not tried.
	orderChecked: boolean;
	// Whether the order the router compares the paths in is known.
	orderKnown: boolean;
	// The comparisons in the router's order, when it is known.
	trace: Outcome[];
	paths: PathResult[];
	multipath: Multipath | null;
	// Whether the router marked the same path best; null when it marks none.
	agreesWithRouter: boolean | null;
	// NX-OS: the router's current best path decided a comparison.
	usedRouterMarker: boolean;
}

export const MAX_ORDER_CHECK = 7;

type Run = { best: BgpPath; trace: Outcome[] } | { reason: string; trace: Outcome[] };

function pickBest(paths: BgpPath[], s: Settings, trace: Outcome[]): BgpPath | string {
	let best = paths[0];
	for (const p of paths.slice(1)) {
		const o = comparePaths(best, p, s);
		trace.push(o);
		if (o.winner === null) return o.detail;
		if (o.winner === p.id) best = p;
	}
	return best;
}

// One run of the algorithm, with the paths in the order the router goes through them (for
// IOS-XE and non-deterministic NX-OS: newest first).
function run(paths: BgpPath[], s: Settings): Run {
	const trace: Outcome[] = [];
	if (!s.deterministicMed) {
		const best = pickBest(paths, s, trace);
		return typeof best === 'string' ? { reason: best, trace } : { best, trace };
	}
	const groups: BgpPath[][] = [];
	for (const p of paths) {
		let placed = false;
		for (const g of groups) {
			const c = medComparable(g[0], p, s);
			if (typeof c === 'string') return { reason: c, trace };
			if (c) {
				g.push(p);
				placed = true;
				break;
			}
		}
		if (!placed) groups.push([p]);
	}
	// Grouping is only sound if comparability is the same for every member of a group.
	for (const g of groups) {
		for (const other of groups) {
			for (const p of g) {
				for (const q of other) {
					const c = medComparable(p, q, s);
					if (typeof c === 'string') return { reason: c, trace };
					if (c !== (g === other)) return { reason: 'These paths cannot be split into groups that compare MED among themselves only.', trace };
				}
			}
		}
	}
	const winners: BgpPath[] = [];
	for (const g of groups) {
		const best = pickBest(g, s, trace);
		if (typeof best === 'string') return { reason: best, trace };
		winners.push(best);
	}
	const best = pickBest(winners, s, trace);
	return typeof best === 'string' ? { reason: best, trace } : { best, trace };
}

const newestFirst = (paths: BgpPath[]) => [...paths].sort((a, b) => (b.received ?? 0) - (a.received ?? 0));

function* permutations<T>(items: T[]): Generator<T[]> {
	if (items.length <= 1) {
		yield items;
		return;
	}
	for (let i = 0; i < items.length; i++) {
		const rest = [...items.slice(0, i), ...items.slice(i + 1)];
		for (const p of permutations(rest)) yield [items[i], ...p];
	}
}

// The order matters to IOS-XE twice: the router compares newest first, and the oldest-path rule
// looks at arrival. A permutation is read as an order of arrival, newest first, so both move
// together.
const asArrival = (order: BgpPath[]): BgpPath[] => order.map((p, i) => ({ ...p, received: order.length - 1 - i }));

export function decide(all: BgpPath[], settings: Settings): Decision {
	const problems = settingProblems(settings);
	const valid = all.filter((p) => !p.invalid);
	const marked = all.filter((p) => p.routerBest);
	const base: Decision = {
		status: 'not-modelled',
		best: null,
		reasons: [],
		candidates: [],
		orderChecked: false,
		orderKnown: false,
		trace: [],
		paths: all.map((p) => (p.invalid ? { id: p.id, state: 'invalid', invalid: p.invalid } : { id: p.id, state: 'not-best' })),
		multipath: null,
		agreesWithRouter: null,
		usedRouterMarker: false,
	};
	if (problems.length) return { ...base, reasons: problems };
	for (const p of all) {
		if (asPathSegments(p.asPath) === null) return { ...base, reasons: [`Path ${p.id}: the AS path "${p.asPath}" cannot be read.`] };
	}
	if (valid.length === 0) return { ...base, status: 'no-valid-path', reasons: ['No path is valid.'] };
	const unmodelled = valid.flatMap((p) => (p.unmodelled ?? []).map((u) => `Path ${p.id} carries ${u}, which this tool does not compare.`));
	if (unmodelled.length) return { ...base, reasons: unmodelled };

	// IOS-XE compares newest first, and so does NX-OS without deterministic MED ("the Cisco IOS
	// style"). NX-OS's grouping does not depend on the order within a group.
	const needsArrival = settings.platform === 'ios' || !settings.deterministicMed;
	const orderKnown = !needsArrival || valid.every((p) => p.received !== null);
	const ordered = needsArrival && orderKnown ? newestFirst(valid) : valid;

	const winners = new Set<string>();
	const orderChecked = valid.length <= MAX_ORDER_CHECK;
	let firstReason: string | null = null;
	if (orderChecked) {
		for (const order of permutations(valid)) {
			const r = run(needsArrival ? asArrival(order) : order, settings);
			if ('best' in r) winners.add(r.best.id);
			else firstReason ??= r.reason;
		}
	}

	let best: BgpPath | null = null;
	let trace: Outcome[] = [];
	if (orderKnown) {
		const r = run(ordered, settings);
		trace = r.trace;
		if ('reason' in r) return { ...base, reasons: [r.reason], trace, orderKnown };
		best = r.best;
	} else if (winners.size === 1 && firstReason === null) {
		best = valid.find((p) => winners.has(p.id)) ?? null;
	} else if (!orderChecked) {
		return { ...base, reasons: ['The order the paths arrived in is not known, and there are too many paths to try every order.'] };
	} else if (winners.size > 1) {
		return {
			...base,
			status: 'depends-on-order',
			reasons: ['The best path depends on the order the paths arrived in, which is not known.'],
			candidates: valid.filter((p) => winners.has(p.id)).map((p) => p.id),
			orderChecked,
		};
	} else {
		return { ...base, reasons: [firstReason ?? 'No order of the paths could be decided.'], orderChecked };
	}
	if (!best) return base;

	const winner = best;
	const candidates = orderChecked ? valid.filter((p) => winners.has(p.id) || p.id === winner.id).map((p) => p.id) : [winner.id];
	const paths: PathResult[] = all.map((p) => {
		if (p.invalid) return { id: p.id, state: 'invalid', invalid: p.invalid };
		if (p.id === winner.id) return { id: p.id, state: 'best' };
		return { id: p.id, state: 'not-best', againstBest: comparePaths(winner, p, settings) };
	});
	const usedRouterMarker =
		trace.some((o) => o.step === 'current-best') || paths.some((p) => p.againstBest?.step === 'current-best');
	return {
		status: 'decided',
		best: winner.id,
		reasons: [],
		candidates,
		orderChecked,
		orderKnown,
		trace,
		paths,
		multipath: multipath(winner, valid, settings),
		agreesWithRouter: marked.length ? marked.length === 1 && marked[0].id === winner.id : null,
		usedRouterMarker,
	};
}

// --- Multipath

const effectiveMed = (p: BgpPath, s: Settings) => medValues(p, s)[0];
const stripConfed = (p: BgpPath) =>
	segmentsOf(p)
		.filter((x) => x.type !== 'confed')
		.map((x) => (x.type === 'set' ? `{${x.asns.join(',')}}` : x.asns.join(' ')))
		.join(' ');

function multipath(best: BgpPath, valid: BgpPath[], s: Settings): Multipath {
	const external = (p: BgpPath) => p.kind === 'ebgp' || p.kind === 'confed-ebgp';
	if (best.kind === 'local') return { status: 'off', installed: [best.id], reason: 'The best path is locally originated.', left: [] };
	if (s.platform === 'nxos' && valid.some((p) => p.kind === 'confed-ebgp')) {
		return { status: 'not-modelled', installed: [best.id], reason: 'The NX-OS guide does not say how confederation peers take part in multipath.', left: [] };
	}
	if (s.platform === 'nxos' && s.igpMetricIgnore) {
		return { status: 'not-modelled', installed: [best.id], reason: 'The NX-OS guide lists the IGP cost among the attributes multipaths share, and does not say how "igp-metric ignore" changes that.', left: [] };
	}
	const max = external(best) ? s.maximumPaths : s.maximumPathsIbgp;
	const maxName = external(best) ? 'maximum-paths' : 'maximum-paths ibgp';
	if (max <= 1) return { status: 'off', installed: [best.id], reason: `${maxName} is 1.`, left: [] };

	const left: { id: string; reason: string }[] = [];
	const differs = (what: string, p: string, b: string) => `${what} ${p}, the best path has ${b}`;
	const candidates: BgpPath[] = [];
	for (const p of valid) {
		if (p.id === best.id) continue;
		const reasons: string[] = [];
		const sameKind = s.platform === 'ios' ? external(p) === external(best) : p.kind === best.kind;
		if (!sameKind) reasons.push(`a ${KIND_NAME[p.kind]} path, the best path is ${KIND_NAME[best.kind]}`);
		if (p.weight !== best.weight) reasons.push(differs('weight', String(p.weight), String(best.weight)));
		const lp = (x: BgpPath) => x.localPref ?? s.defaultLocalPref;
		if (lp(p) !== lp(best)) reasons.push(differs('local preference', String(lp(p)), String(lp(best))));
		// IOS-XE: the whole AS path, as document 13753 says for releases with eiBGP multipath, which
		// every IOS-XE has. Before that the same neighboring AS was enough.
		if (s.platform === 'ios') {
			if (normalizeAsPath(p.asPath) !== normalizeAsPath(best.asPath)) reasons.push(differs('AS path', `"${p.asPath}"`, `"${best.asPath}"`));
		} else if (s.multipathRelax) {
			const [x, y] = [asPathLength(segmentsOf(p)), asPathLength(segmentsOf(best))];
			if (x !== y) reasons.push(differs('AS path length', String(x), String(y)));
		} else if (stripConfed(p) !== stripConfed(best)) {
			reasons.push(differs('AS path', `"${stripConfed(p)}"`, `"${stripConfed(best)}"`));
		}
		if (p.origin !== best.origin) reasons.push(differs('origin', p.origin, best.origin));
		if (effectiveMed(p, s) !== effectiveMed(best, s)) reasons.push(differs('MED', String(effectiveMed(p, s)), String(effectiveMed(best, s))));
		if (p.igpMetric !== best.igpMetric) reasons.push(differs('IGP metric', String(p.igpMetric), String(best.igpMetric)));
		if (reasons.length) left.push({ id: p.id, reason: reasons.join('; ') });
		else candidates.push(p);
	}
	if (candidates.length + 1 <= max) return { status: 'decided', installed: [best.id, ...candidates.map((p) => p.id)], left };
	if (s.platform === 'nxos') {
		return { status: 'not-modelled', installed: [best.id], reason: `There are more candidates than ${maxName} allows, and the NX-OS guide does not say which are installed.`, left };
	}
	// IOS-XE installs the most recently received candidates.
	if (candidates.some((p) => p.received === null)) {
		return { status: 'not-modelled', installed: [best.id], reason: `There are more candidates than ${maxName} allows, and the order they arrived in is not known.`, left };
	}
	const chosen = newestFirst(candidates).slice(0, max - 1);
	for (const p of candidates) if (!chosen.includes(p)) left.push({ id: p.id, reason: `a candidate, but ${maxName} ${max} leaves room only for the ${max - 1} most recently received` });
	return { status: 'decided', installed: [best.id, ...chosen.map((p) => p.id)], left };
}
