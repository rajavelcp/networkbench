// "How could this path win?": the single changes to a path's attributes that make it the best
// path, each one checked by running the best-path engine again.
//
// - Levers, in the order of the steps: weight, local preference, AS path (prepending on the paths
//   ahead), origin, MED, IGP metric. Router ID, cluster list, neighbor address, eBGP over iBGP
//   and the arrival or current-best rules belong to the peers and the sessions, so they are
//   explained, never offered.
// - Each lever is tried at every value where the outcome can change (the other paths' values,
//   one beyond them, and one step from the path's own), so the value offered is the smallest
//   change that works: one step less does not.
// - A change counts when the target is then best in every order of arrival the engine tries. A
//   change that wins only in some orders is offered with that said, and only when no change of
//   the same kind wins in every order.
// - Route-map lines (a prefix-list, its match line and a set line) are given for the changes made
//   by inbound policy on this router: weight, local preference, MED and origin IGP. They are the
//   lines to add to the inbound route-map for that neighbor, not a whole route-map: a route-map
//   applied on its own would drop every other route without a final permit.
import { formatAddress, parseAddress } from '../ip';
import { numbered } from '../format';
import { type BgpPath, type Decision, type Settings, type Step, asPathLength, asPathSegments, comparePaths, decide } from './decide';

export type Lever = 'weight' | 'local-pref' | 'prepend' | 'origin' | 'med' | 'igp';

export interface Change {
	id: string;
	// What changed, as it reads: "local preference 100 to 201".
	text: string;
}

export interface Suggestion {
	lever: Lever;
	// "local preference 201 or more", "MED 9 or less".
	summary: string;
	// Where the change is made: "inbound policy from 192.0.2.13".
	where: string;
	changes: Change[];
	// The paths with the change applied, for the page to show the result.
	paths: BgpPath[];
	// Whether the target wins in every order of arrival.
	allOrders: boolean;
	// Lines for the inbound route-map, when the change is made there.
	lines?: string[];
}

export interface WhatIf {
	target: string;
	status: 'best' | 'invalid' | 'not-decided' | 'found' | 'none';
	suggestions: Suggestion[];
	// Why the target loses now, when that step cannot be changed by policy on the path.
	fixed?: string;
	reason?: string;
}

const MAX_U16 = 65535;
const MAX_U32 = 4294967295;

type Outcome = 'all' | 'some' | 'no';

function outcome(paths: BgpPath[], s: Settings, target: string): Outcome {
	const d = decide(paths, s);
	if (d.status === 'decided' && d.best === target) return d.candidates.length === 1 && d.orderChecked ? 'all' : 'some';
	if (d.status === 'depends-on-order' && d.candidates.includes(target)) return 'some';
	return 'no';
}

const withChange = (paths: BgpPath[], id: string, change: Partial<BgpPath>) => paths.map((p) => (p.id === id ? { ...p, ...change } : p));

// The values to try for a number that is better higher (weight, local preference): one above
// the path's own, and each other path's value and one above it, smallest first.
function upward(own: number, others: number[], max: number): number[] {
	const set = new Set([own + 1, ...others.flatMap((v) => [v, v + 1])]);
	return [...set].filter((v) => v > own && v <= max).sort((a, b) => a - b);
}

// For a number that is better lower (MED, IGP metric): largest first.
function downward(own: number, others: number[]): number[] {
	const set = new Set([own - 1, ...others.flatMap((v) => [v, v - 1])]);
	return [...set].filter((v) => v < own && v >= 0).sort((a, b) => b - a);
}

// The first value that wins in every order; failing that, the first that wins in some.
function firstWinning<T>(values: T[], test: (v: T) => Outcome): { value: T; allOrders: boolean } | null {
	let some: T | null = null;
	for (const v of values) {
		const o = test(v);
		if (o === 'all') return { value: v, allOrders: true };
		if (o === 'some' && some === null) some = v;
	}
	return some === null ? null : { value: some, allOrders: false };
}

const FIXED: Partial<Record<Step, string>> = {
	local: 'the best path is originated by this router, and a locally originated path wins before AS path, origin and MED are compared',
	'peer-type': 'it is learned over iBGP and the best path over eBGP',
	oldest: 'the best path arrived earlier, and IOS-XE keeps the older of two eBGP paths',
	'current-best': 'NX-OS keeps its current best of two equal eBGP paths',
	'router-id': 'the best path’s router ID is lower',
	cluster: 'the best path has the shorter cluster list',
	neighbor: 'the best path’s neighbor address is lower',
};

// The prefix as the route-map lines name it, or null when it is not a plain prefix (a VPN
// prefix with a route distinguisher).
function plainPrefix(prefix: string | null): { text: string; family: 4 | 6 } | null {
	const m = prefix?.match(/^([0-9a-fA-F:.]+)\/(\d{1,3})$/);
	if (!m) return null;
	const a = parseAddress(m[1]);
	return a ? { text: `${m[1].toLowerCase()}/${m[2]}`, family: a.family } : null;
}

export const prefixListName = (prefix: string) => `WHATIF-${prefix.replace(/[.:/]+/g, '-').replace(/-+$/, '')}`;

function routeMapLines(prefix: string | null, set: string): string[] | undefined {
	const p = plainPrefix(prefix);
	if (!p) return undefined;
	const name = prefixListName(p.text);
	const ip = p.family === 4 ? 'ip' : 'ipv6';
	return [`${ip} prefix-list ${name} seq 5 permit ${p.text}`, `match ${ip} address prefix-list ${name}`, set];
}

const fromWhom = (p: BgpPath) => (p.kind === 'local' ? 'this router' : p.peer ? formatAddress(p.peer.value, p.peer.family) : 'the neighbor');

export function whatIf(all: BgpPath[], s: Settings, targetId: string, prefix: string | null): WhatIf {
	const target = all.find((p) => p.id === targetId);
	if (!target) return { target: targetId, status: 'not-decided', suggestions: [], reason: `There is no path ${targetId}.` };
	if (target.invalid) return { target: targetId, status: 'invalid', suggestions: [], reason: `Path ${targetId} is not used: ${target.invalid}. No attribute change makes it valid.` };
	const now: Decision = decide(all, s);
	if (now.status === 'decided' && now.best === targetId && now.candidates.length === 1) return { target: targetId, status: 'best', suggestions: [] };
	if (now.status !== 'decided') return { target: targetId, status: 'not-decided', suggestions: [], reason: 'The best path is not decided now, so a change cannot be checked against it.' };

	const others = all.filter((p) => p.id !== targetId && !p.invalid);
	const test = (paths: BgpPath[]) => outcome(paths, s, targetId);
	const inbound = target.kind === 'local' ? 'the route-map on the network, redistribute or aggregate-address line of this router' : `inbound policy from ${fromWhom(target)}`;
	const suggestions: Suggestion[] = [];
	const add = <T,>(lever: Lever, found: { value: T; allOrders: boolean } | null, make: (v: T) => Omit<Suggestion, 'lever' | 'allOrders'>) => {
		if (found) suggestions.push({ lever, allOrders: found.allOrders, ...make(found.value) });
	};

	// Weight, local to this router.
	add(
		'weight',
		firstWinning(upward(target.weight, others.map((p) => p.weight), MAX_U16), (v) => test(withChange(all, targetId, { weight: v }))),
		(v: number) => ({
			summary: `weight ${v} or more`,
			where: inbound,
			changes: [{ id: targetId, text: `weight ${target.weight} to ${v}` }],
			paths: withChange(all, targetId, { weight: v }),
			lines: routeMapLines(prefix, `set weight ${v}`),
		}),
	);

	// Local preference. IOS-XE gives a path without one the default; NX-OS always shows it.
	const lp = (p: BgpPath) => p.localPref ?? s.defaultLocalPref;
	add(
		'local-pref',
		firstWinning(upward(lp(target), others.map(lp), MAX_U32), (v) => test(withChange(all, targetId, { localPref: v }))),
		(v: number) => ({
			summary: `local preference ${v} or more`,
			where: inbound,
			changes: [{ id: targetId, text: `local preference ${lp(target)} to ${v}` }],
			paths: withChange(all, targetId, { localPref: v }),
			lines: routeMapLines(prefix, `set local-preference ${v}`),
		}),
	);

	// AS path: the target's cannot get shorter, so the paths that beat it are prepended, by their
	// first AS, to as long as the target's (a tie), or one longer; all the other paths only when
	// that is not enough.
	if (!(s.platform === 'ios' && s.asPathIgnore)) {
		const len = (p: BgpPath) => asPathLength(asPathSegments(p.asPath) ?? []);
		const own = len(target);
		const beats = new Set(others.filter((p) => comparePaths(p, target, s).winner === p.id).map((p) => p.id));
		const prepended = (goal: number, only: Set<string> | null) => {
			const changes: Change[] = [];
			const paths = all.map((p) => {
				if (p.id === targetId || p.invalid || len(p) >= goal || (only && !only.has(p.id))) return p;
				const first = asPathSegments(p.asPath)?.[0];
				if (!first || first.type !== 'seq') return p;
				const as = first.asns[0];
				const extra = goal - len(p);
				changes.push({ id: p.id, text: `AS path prepended ${extra === 1 ? 'once' : `${extra} times`} with ${as}` });
				return { ...p, asPath: `${Array(extra).fill(as).join(' ')} ${p.asPath}` };
			});
			return { changes, paths };
		};
		const tries = [own, own + 1].flatMap((goal) => [{ goal, only: beats }, { goal, only: null }]);
		add(
			'prepend',
			firstWinning(tries, ({ goal, only }) => {
				const { changes, paths } = prepended(goal, only);
				return changes.length ? test(paths) : 'no';
			}),
			({ goal, only }: { goal: number; only: Set<string> | null }) => {
				const { changes, paths } = prepended(goal, only);
				return {
					summary: `${numbered('path', changes.map((c) => c.id))} prepended to an AS path length of ${goal}, ${goal === own ? 'the same as' : 'one more than'} path ${targetId}’s`,
					where: 'the outbound policy of the neighbors that send those paths, or inbound policy at the border where they enter',
					changes,
					paths,
				};
			},
		);
	}

	// Origin: IGP is the best there is.
	if (target.origin !== 'igp') {
		add(
			'origin',
			firstWinning(['igp'], () => test(withChange(all, targetId, { origin: 'igp' }))),
			() => ({
				summary: 'origin IGP',
				where: inbound,
				changes: [{ id: targetId, text: `origin ${target.origin === 'egp' ? 'EGP' : 'incomplete'} to IGP` }],
				paths: withChange(all, targetId, { origin: 'igp' }),
				lines: routeMapLines(prefix, 'set origin igp'),
			}),
		);
	}

	// MED: only where it is compared, which the engine decides.
	const ownMed = target.med ?? (s.medMissingAsWorst ? MAX_U32 : 0);
	add(
		'med',
		firstWinning(downward(ownMed, others.map((p) => p.med ?? 0)), (v) => test(withChange(all, targetId, { med: v }))),
		(v: number) => ({
			summary: `MED ${v} or less`,
			where: inbound,
			changes: [{ id: targetId, text: `MED ${target.med === null ? 'not set' : target.med} to ${v}` }],
			paths: withChange(all, targetId, { med: v }),
			lines: routeMapLines(prefix, `set metric ${v}`),
		}),
	);

	// IGP metric to the next hop: changed in the IGP, not in BGP.
	if (!(s.platform === 'nxos' && s.igpMetricIgnore)) {
		add(
			'igp',
			firstWinning(downward(target.igpMetric, others.map((p) => p.igpMetric)), (v) => test(withChange(all, targetId, { igpMetric: v }))),
			(v: number) => ({
				summary: `IGP metric ${v} or less to the next hop`,
				where: 'the IGP costs on the way to the next hop',
				changes: [{ id: targetId, text: `IGP metric ${target.igpMetric} to ${v}` }],
				paths: withChange(all, targetId, { igpMetric: v }),
			}),
		);
	}

	const against = now.paths.find((p) => p.id === targetId)?.againstBest;
	const why = against?.step && against.winner === now.best ? FIXED[against.step] : undefined;
	const fixed = why ? `Path ${targetId} loses now because ${why}.` : undefined;
	if (!suggestions.length) {
		return {
			target: targetId,
			status: 'none',
			suggestions,
			fixed,
			reason: `No single change to path ${targetId}, or prepending on the paths ahead, makes it the best path.`,
		};
	}
	return { target: targetId, status: 'found', suggestions, fixed };
}

