// Findings for pasted route policy: route-map sequences that can never match, and problems in the
// lists they use. The rule is the ACL analyzer's: a finding is reported only when it is proven.
//
// What a sequence matches is worked out as a union of boxes, reusing the ACL analyzer's exact box
// arithmetic (space.ts) with route dimensions in place of packet ones:
//
//   proto  the address family (4 or 6)      sport  the prefix length
//   src    the prefix's network bits        dport  the tag
//   icmp   the local preference             est    the MED
//
// A sequence never matches when the boxes of the earlier sequences that decide first cover all of
// its own. Matches that cannot be compared exactly (AS path, communities, next hop, lists that are
// missing or not readable, and a prefix-list of the other address family) are handled by identity:
// an earlier sequence covers such a match only if it has no match of that kind, or the same kind
// with the same or more lists, which then decides the same way whatever the router does. Anything
// else makes the earlier sequence count as covering nothing, which can miss a finding but never
// invents one.
//
// After a sequence with continue, a route can arrive having skipped earlier sequences, with
// attributes changed on the way, so later sequences are not analyzed.
import { analyzePrefixList, emptyPrefixList } from '../acl/analyze';
import type { PrefixList } from '../acl/cisco';
import { ALL_COS, ALL_DSCP, ANY, type Box, type Family, type Interval, TooComplex, interBoxes, overlaps, prefixPattern, subtract } from '../acl/space';
import { type MatchClause, type Policy, type RouteMap, type Sequence, prefixListKey } from './cisco';

const U32: Interval = { lo: 0, hi: 0xffffffff };
const base = (family: Family): Box => ({
	proto: { lo: family, hi: family },
	src: ANY,
	dst: ANY,
	sport: { lo: 0, hi: family === 4 ? 32 : 128 },
	dport: U32,
	icmp: U32,
	est: U32,
	dscp: ALL_DSCP,
	cos: ALL_COS,
});

// --- Results

export type SequenceStatus = 'ok' | 'never' | 'shadowed' | 'redundant' | 'not analyzed';

export interface SequenceFinding {
	map: string;
	seq: number;
	line: number;
	status: SequenceStatus;
	// The earlier sequences that take its routes.
	by: number[];
	// Set when the finding holds for one address family only: the sequence matches only on a
	// prefix-list of that family, and what it does with the other family is not documented.
	family?: Family;
	// One of `by` that has no match lines and so takes every route.
	catchAll?: number;
	reason?: string;
}

export interface PolicyNote {
	level: 'bad' | 'warning' | 'note';
	line: number;
	map?: string;
	seq?: number;
	message: string;
}

export type ListKind = 'prefix-list' | 'as-path' | 'community';

export interface ListLineFinding {
	kind: ListKind;
	name: string;
	family?: Family;
	line: number;
	text: string;
	status: 'shadowed' | 'redundant' | 'unneeded' | 'not analyzed' | 'rejected';
	// Lines (1-based in the paste) of the list's other lines that take its routes, or would.
	by: number[];
	message?: string;
}

export interface UnusedList {
	kind: ListKind;
	name: string;
	family?: Family;
	line: number;
}

export interface PolicyAnalysis {
	sequences: SequenceFinding[];
	notes: PolicyNote[];
	listLines: ListLineFinding[];
	unused: UnusedList[];
}

// --- Match groups

// A sequence's match lines, gathered by kind: AND across groups, OR within one.
interface Group {
	key: string;
	kind: MatchClause['kind'];
	family?: Family;
	names: Set<string>;
	values: Set<number>;
}

function groupsOf(s: Sequence): { groups: Map<string, Group>; unknown: MatchClause[] } {
	const groups = new Map<string, Group>();
	const unknown: MatchClause[] = [];
	for (const m of s.matches) {
		if (m.kind === 'unknown' || m.problem) {
			unknown.push(m);
			continue;
		}
		const key = `${m.kind}${m.family ? ` ${m.family}` : ''}${m.exact ? ' exact' : ''}`;
		const g = groups.get(key) ?? { key, kind: m.kind, family: m.family, names: new Set(), values: new Set() };
		for (const n of m.names) g.names.add(n);
		for (const v of m.values) g.values.add(v);
		groups.set(key, g);
	}
	return { groups, unknown };
}

const subset = <T>(a: Set<T>, b: Set<T>) => [...a].every((x) => b.has(x));

const VALUE_DIM = { tag: 'dport', 'local-preference': 'icmp', metric: 'est' } as const;

function valueBoxes(g: Group, family: Family): Box[] {
	const dim = VALUE_DIM[g.kind as keyof typeof VALUE_DIM];
	return [...g.values].map((v) => ({ ...base(family), [dim]: { lo: v, hi: v } }));
}

function intersectAll(a: Box[], b: Box[]): Box[] {
	const out: Box[] = [];
	for (const x of a) for (const y of b) {
		const z = interBoxes(x, y);
		if (z) out.push(z);
	}
	return out;
}

// --- Prefix-lists as boxes

// The routes a prefix-list permits, or null when a line cannot be read.
function permitted(list: PrefixList): Box[] | null {
	if (emptyPrefixList(list)) return null;
	const out: Box[] = [];
	const earlier: Box[] = [];
	for (const e of list.entries) {
		if (e.rejected) continue;
		if (e.problem) return null;
		const box: Box = { ...base(list.family), src: prefixPattern(e.network, e.length, list.family), sport: { lo: e.lo, hi: e.hi } };
		if (e.action === 'permit') out.push(...subtract([box], earlier));
		earlier.push(box);
	}
	return out;
}

class Lists {
	private cache = new Map<string, Box[] | null>();
	constructor(private policy: Policy) {}
	// Known routes the list permits, or null if it is missing or not readable.
	prefix(family: Family, name: string): Box[] | null {
		const key = prefixListKey(family, name);
		if (!this.cache.has(key)) {
			const list = this.policy.prefixLists.get(key);
			this.cache.set(key, list ? permitted(list) : null);
		}
		return this.cache.get(key)!;
	}
}

// --- Sequences

// Every route of this family that the sequence could match (an upper bound).
function upper(s: Sequence, family: Family, lists: Lists): Box[] {
	let boxes = [base(family)];
	for (const g of groupsOf(s).groups.values()) {
		if (g.kind === 'prefix' && g.family === family) {
			const union: Box[] = [];
			for (const name of g.names) union.push(...(lists.prefix(family, name) ?? [base(family)]));
			boxes = intersectAll(boxes, union);
		} else if (g.kind in VALUE_DIM) boxes = intersectAll(boxes, valueBoxes(g, family));
		if (!boxes.length) break;
	}
	return boxes;
}

// Routes of this family, among those S could match, that the earlier sequence E surely matches
// (a lower bound), or null when E cannot be shown to match any of them.
function lower(e: Sequence, s: Sequence, family: Family, lists: Lists): Box[] | null {
	const mine = groupsOf(e);
	if (mine.unknown.length || e.unread.length) return null;
	const theirs = groupsOf(s).groups;
	let boxes = [base(family)];
	for (const g of mine.groups.values()) {
		const same = theirs.get(g.key);
		if (same && (g.kind in VALUE_DIM ? subset(same.values, g.values) : subset(same.names, g.names))) continue;
		if (g.kind === 'prefix' && g.family === family) {
			const union: Box[] = [];
			for (const name of g.names) union.push(...(lists.prefix(family, name) ?? []));
			boxes = intersectAll(boxes, union);
		} else if (g.kind in VALUE_DIM) boxes = intersectAll(boxes, valueBoxes(g, family));
		else return null;
		if (!boxes.length) return null;
	}
	return boxes;
}

const setTexts = (s: Sequence) => s.sets.map((x) => x.text.replace(/\s+/g, ' ').toLowerCase());
const sameSets = (a: Sequence, b: Sequence) => {
	const [x, y] = [setTexts(a), setTexts(b)];
	return x.length === y.length && x.every((t, i) => t === y[i]);
};

// Whether a sequence's matches say nothing provable about routes of this family: it matches on a
// prefix-list of the other family only.
function crossOnly(s: Sequence, family: Family) {
	const kinds = [...groupsOf(s).groups.values()].filter((g) => g.kind === 'prefix');
	return kinds.length > 0 && kinds.every((g) => g.family !== family);
}

type Verdict = Omit<SequenceFinding, 'map' | 'seq' | 'line'>;

// What the sequences before it leave of a sequence, for each family of routes.
function judge(sequences: Sequence[], i: number, lists: Lists): Verdict {
	const s = sequences[i];
	// The families no route of which gets here, and whether the sequence could match none at all.
	const dead = new Map<Family, { empty: boolean }>();
	const by = new Set<number>();
	for (const family of [4, 6] as Family[]) {
		const up = upper(s, family, lists);
		if (!up.length) {
			dead.set(family, { empty: true });
			continue;
		}
		const remove: Box[] = [];
		for (let j = 0; j < i; j++) {
			const l = lower(sequences[j], s, family, lists);
			if (l && overlaps(up, l)) {
				by.add(j);
				remove.push(...l);
			}
		}
		if (!subtract(up, remove).length) dead.set(family, { empty: false });
	}
	if (!dead.size) return { status: 'ok', by: [] };
	const [family] = dead.keys();
	// Dead for one family only: said when the sequence is about that family.
	if (dead.size === 1 && !crossOnly(s, family === 4 ? 6 : 4)) return { status: 'ok', by: [] };
	const only = dead.size === 1 ? family : undefined;
	const earlier = [...by].sort((a, b) => a - b).map((j) => sequences[j]);
	if (!earlier.length || [...dead.values()].every((d) => d.empty)) return { status: 'never', by: [], family: only, catchAll: undefined };
	const redundant = earlier.every((e) => e.action === s.action && (s.action === 'deny' || sameSets(e, s)));
	return { status: redundant ? 'redundant' : 'shadowed', by: earlier.map((e) => e.seq), family: only, catchAll: earlier.find((e) => !e.matches.length)?.seq };
}

function analyzeMap(map: RouteMap, lists: Lists): SequenceFinding[] {
	const jump = map.sequences.findIndex((s) => s.continue);
	const verdict = (i: number): Verdict => {
		if (map.unread.length) return { status: 'not analyzed', by: [], reason: `Line ${map.unread[0].line} of the paste is not read, so a sequence may be missing.` };
		if (map.sequences[i].unread.length) return { status: 'not analyzed', by: [], reason: 'It has a line that is not read.' };
		if (jump >= 0 && i > jump)
			return { status: 'not analyzed', by: [], reason: `Sequence ${map.sequences[jump].seq} has continue, so a route can arrive here having skipped earlier sequences.` };
		try {
			return judge(map.sequences, i, lists);
		} catch (error) {
			if (!(error instanceof TooComplex)) throw error;
			return { status: 'not analyzed', by: [], reason: 'Too complex to work out.' };
		}
	};
	return map.sequences.map((s, i) => ({ map: map.name, seq: s.seq, line: s.line, ...verdict(i) }));
}

// --- Notes on route-maps

function mapNotes(policy: Policy, map: RouteMap): PolicyNote[] {
	const notes: PolicyNote[] = [];
	const at = (s: Sequence, line: number, level: PolicyNote['level'], message: string) => notes.push({ level, line, map: map.name, seq: s.seq, message });
	for (const u of map.unread) notes.push({ level: 'warning', line: u.line, map: map.name, message: u.reason });
	for (const s of map.sequences) {
		for (const u of s.unread) at(s, u.line, 'warning', u.reason);
		for (const m of s.matches) {
			const missing = m.names.filter((n) =>
				m.kind === 'prefix' || m.kind === 'next-hop'
					? !policy.prefixLists.has(prefixListKey(m.family!, n))
					: m.kind === 'as-path'
						? !policy.asPathLists.has(n)
						: m.kind === 'community'
							? !policy.communityLists.has(n)
							: false,
			);
			const what = m.kind === 'as-path' ? 'AS-path list' : m.kind === 'community' ? 'Community list' : `IPv${m.family} prefix-list`;
			for (const n of missing) at(s, m.line, 'bad', `${what} ${n} is not in the paste. If it is not on the router either, what the match does is not documented.`);
			if (m.kind === 'unknown' || m.problem) at(s, m.line, 'note', `Not modelled: ${m.problem}`);
		}
		for (const set of s.sets) {
			if (set.kind === 'comm-list-delete' && !policy.communityLists.has(set.name)) at(s, set.line, 'bad', `Community list ${set.name} is not in the paste.`);
			if (set.kind === 'unknown' && s.action === 'permit') at(s, set.line, 'note', `Not modelled: ${set.problem}`);
		}
		if (s.action === 'deny' && s.sets.length) at(s, s.sets[0].line, 'warning', 'Set lines in a deny sequence do nothing: the route is dropped.');
		for (const problem of s.problems) at(s, s.continue?.line ?? s.line, 'warning', problem);
		const families = new Set(s.matches.filter((m) => m.kind === 'prefix').map((m) => m.family));
		if (families.size > 1) at(s, s.line, 'warning', 'This sequence matches both IPv4 and IPv6 prefix-lists. Cisco recommends a separate sequence for each address family.');
	}
	return notes;
}

// --- Lists

// The lines of a list whose routes the first earlier line that covers them takes. Lines that
// cannot be read are left out on both sides.
function takenLines<Entry extends { line: number; text: string; action: 'permit' | 'deny' }>(
	kind: ListKind,
	list: { name: string; entries: Entry[] },
	readable: (entry: Entry) => boolean,
	covers: (earlier: Entry, entry: Entry) => boolean,
): ListLineFinding[] {
	const entries = list.entries.filter(readable);
	return entries.flatMap((e, i) => {
		const earlier = entries.slice(0, i).find((x) => covers(x, e));
		return earlier ? [{ kind, name: list.name, line: e.line, text: e.text, status: earlier.action === e.action ? 'redundant' : 'shadowed', by: [earlier.line] }] : [];
	});
}

// A standard community-list line never matches when an earlier line needs only communities it
// also needs: every route it would match is taken by that line first. That is exact: a route
// carrying exactly this line's communities matches an earlier line only in that case. It does not
// hold for a list used with exact-match, nor for one that says what to delete.
function communityLines(policy: Policy): ListLineFinding[] {
	const other = new Set<string>();
	for (const map of policy.routeMaps.values()) {
		for (const s of map.sequences) {
			for (const m of s.matches) if (m.kind === 'community' && m.exact) for (const n of m.names) other.add(n);
			for (const set of s.sets) if (set.kind === 'comm-list-delete') other.add(set.name);
		}
	}
	return [...policy.communityLists.values()]
		.filter((list) => list.type === 'standard' && !other.has(list.name))
		.flatMap((list) => takenLines('community', list, (e) => !e.problem, (earlier, e) => earlier.communities.every((c) => e.communities.includes(c))));
}

// AS-path lines: only an exact repeat, or a line after one that matches every path. Whether one
// expression covers another is not worked out.
const MATCH_ALL = new Set(['.*', '^.*', '.*$', '^.*$']);
const pathSource = ({ text }: { text: string }) => text.replace(/^.*?\b(permit|deny)\s+/i, '').replace(/^"(.*)"$/, '$1').trim();
function asPathLines(policy: Policy): ListLineFinding[] {
	const covers = (earlier: { text: string }, e: { text: string }) => pathSource(earlier) === pathSource(e) || MATCH_ALL.has(pathSource(earlier));
	return [...policy.asPathLists.values()].flatMap((list) => takenLines('as-path', list, (e) => !!e.regex, covers));
}

function prefixLines(policy: Policy): ListLineFinding[] {
	const out: ListLineFinding[] = [];
	for (const list of policy.prefixLists.values()) {
		analyzePrefixList(list).forEach((f, i) => {
			if (f.status === 'ok') return;
			const e = list.entries[i];
			out.push({
				kind: 'prefix-list',
				name: list.name,
				family: list.family,
				line: e.line,
				text: e.text,
				status: f.status === 'unknown' ? 'not analyzed' : f.status,
				by: f.by.map((j) => list.entries[j].line),
				message: f.message,
			});
		});
	}
	return out;
}

// Lists that nothing in the paste refers to. Route-maps are not the only users: neighbor
// prefix-list and filter-list, distribute-list and others count too.
function unusedLists(policy: Policy, text: string): UnusedList[] {
	const used = { prefix: new Set<string>(), asPath: new Set<string>(), community: new Set<string>() };
	for (const map of policy.routeMaps.values()) {
		for (const s of map.sequences) {
			for (const m of s.matches) {
				for (const n of m.names) {
					if (m.kind === 'prefix' || m.kind === 'next-hop') used.prefix.add(prefixListKey(m.family!, n));
					if (m.kind === 'as-path') used.asPath.add(n);
					if (m.kind === 'community') used.community.add(n);
				}
			}
			for (const set of s.sets) if (set.kind === 'comm-list-delete') used.community.add(set.name);
		}
	}
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (/^(ip|ipv6) (prefix-list|as-path|community-list)\b/i.test(line) ) continue;
		for (const m of line.matchAll(/\bprefix-list\s+(\S+)/gi)) for (const f of [4, 6]) used.prefix.add(prefixListKey(f as Family, m[1]));
		for (const m of line.matchAll(/\b(?:distribute-list|filter-list) prefix\s+(\S+)/gi)) for (const f of [4, 6]) used.prefix.add(prefixListKey(f as Family, m[1]));
		for (const m of line.matchAll(/\bfilter-list\s+(\S+)/gi)) used.asPath.add(m[1]);
	}
	const out: UnusedList[] = [];
	for (const list of policy.prefixLists.values()) if (!used.prefix.has(prefixListKey(list.family, list.name))) out.push({ kind: 'prefix-list', name: list.name, family: list.family, line: list.line });
	for (const list of policy.asPathLists.values()) if (!used.asPath.has(list.name)) out.push({ kind: 'as-path', name: list.name, line: list.line });
	for (const list of policy.communityLists.values()) if (!used.community.has(list.name)) out.push({ kind: 'community', name: list.name, line: list.line });
	return out.sort((a, b) => a.line - b.line);
}

export function analyzePolicy(policy: Policy, text: string): PolicyAnalysis {
	const lists = new Lists(policy);
	const maps = [...policy.routeMaps.values()];
	return {
		sequences: maps.flatMap((m) => analyzeMap(m, lists)),
		notes: [...policy.unread.map((u): PolicyNote => ({ level: 'warning', line: u.line, message: u.reason })), ...maps.flatMap((m) => mapNotes(policy, m))],
		listLines: [...prefixLines(policy), ...asPathLines(policy), ...communityLines(policy)].sort((a, b) => a.line - b.line),
		unused: unusedLists(policy, text),
	};
}
