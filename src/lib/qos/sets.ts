// What each class-map matches, as sets of packets in the ACL analyzer's box arithmetic (space.ts),
// one pair per address family: the packets surely in the class, and the packets that may be in it,
// which adds those a line cannot tell about. They follow classify.ts exactly: a packet is in
// `sure` when classify says yes, and in `maybe` when it does not say no. The tests hold them to it.
//
// Every packet here has a DSCP and a CoS (0 to 7, or untagged): the "not given" of the packet test
// has no place in a set.
import type { Acl } from '../acl/cisco';
import {
	ALL_COS,
	ALL_DSCP,
	ALL_ICMP,
	ALL_PORTS,
	ALL_PROTOCOLS,
	ALL_STATES,
	ANY,
	type Box,
	type Family,
	type Interval,
	MAX_BOXES,
	TooComplex,
	UNTAGGED,
	interBoxes,
	subtract,
} from '../acl/space';
import { CLASS_DEFAULT, type MatchLine, type QosConfig } from './cisco';
import { aclLookup } from './classify';

export interface Bounds {
	sure: Box[];
	maybe: Box[];
}

export type Sets = Record<Family, Bounds>;

export const FAMILIES: Family[] = [4, 6];

export const ALL: Box = {
	proto: ALL_PROTOCOLS,
	src: ANY,
	dst: ANY,
	sport: ALL_PORTS,
	dport: ALL_PORTS,
	icmp: ALL_ICMP,
	est: ALL_STATES,
	dscp: ALL_DSCP,
	cos: ALL_COS,
};

const NONE: Bounds = { sure: [], maybe: [] };
const UNKNOWN: Bounds = { sure: [], maybe: [ALL] };
const both = (b: Bounds): Sets => ({ 4: b, 6: b });

// Consecutive values as intervals: 40, 41, 42 is 40 to 42.
function intervals(values: number[]): Interval[] {
	const out: Interval[] = [];
	for (const v of [...values].sort((a, b) => a - b)) {
		const last = out[out.length - 1];
		if (last && v <= last.hi + 1) last.hi = Math.max(last.hi, v);
		else out.push({ lo: v, hi: v });
	}
	return out;
}

const along = (dim: 'dscp' | 'cos', values: number[]): Box[] => intervals(values).map((i) => ({ ...ALL, [dim]: i }));

export function union(...sets: Box[][]): Box[] {
	const out = sets.flat();
	if (out.length > MAX_BOXES) throw new TooComplex();
	return out;
}

export function intersect(a: Box[], b: Box[]): Box[] {
	const out: Box[] = [];
	for (const x of a)
		for (const y of b) {
			const z = interBoxes(x, y);
			if (z) out.push(z);
			if (out.length > MAX_BOXES) throw new TooComplex();
		}
	return out;
}

export const complement = (a: Box[]): Box[] => subtract([ALL], a);
export const isEmpty = (a: Box[]) => a.length === 0;
// Whether a and b hold the same packets.
export const same = (a: Box[], b: Box[]) => isEmpty(subtract(a, b)) && isEmpty(subtract(b, a));

// An ACL's lines as a set. IOS-XE counts permit lines only, and one with a deny or log line is
// not modelled; NX-OS counts every line (classify.ts). Lines with conditions, lines not analyzed
// (within their protocol, when known) and the hidden IPv6 neighbor discovery permits may match.
function aclBounds(list: Acl): Bounds {
	const sure: Box[] = [];
	const maybe: Box[] = [];
	for (const e of list.entries) {
		if (e.rejected) continue;
		if (e.implicit) {
			if (e.action === 'permit' && e.boxes) maybe.push(...e.boxes);
			continue;
		}
		if (!e.boxes) maybe.push(e.protocols ? { ...ALL, proto: e.protocols } : ALL);
		else if (e.conditions.length) maybe.push(...e.boxes);
		else sure.push(...e.boxes);
	}
	return { sure, maybe: union(sure, maybe) };
}

function lineSets(config: QosConfig, line: MatchLine, stack: string[], memo: Map<string, Sets>): Sets {
	const c = line.criterion;
	let sets: Sets;
	switch (c.kind) {
		case 'unknown':
			sets = both(UNKNOWN);
			break;
		case 'any':
			sets = both({ sure: [ALL], maybe: [ALL] });
			break;
		case 'dscp': {
			const v4 = along('dscp', c.values);
			sets = { 4: { sure: v4, maybe: v4 }, 6: c.ipv4Only ? NONE : { sure: v4, maybe: v4 } };
			break;
		}
		case 'precedence': {
			const v4 = along('dscp', c.values.flatMap((p) => Array.from({ length: 8 }, (_, k) => p * 8 + k)));
			sets = { 4: { sure: v4, maybe: v4 }, 6: c.ipv4Only ? NONE : UNKNOWN };
			break;
		}
		case 'cos': {
			const b = { sure: along('cos', c.values), maybe: along('cos', [...c.values, UNTAGGED]) };
			sets = both(b);
			break;
		}
		case 'acl': {
			const { lists, notModelled } = aclLookup(config, c.name, c.numbered);
			if (!lists.length) {
				sets = both(UNKNOWN);
				break;
			}
			const of = (family: Family): Bounds => {
				const list = lists.find((a) => a.family === family);
				if (!list) return NONE;
				return notModelled.has(list) ? UNKNOWN : aclBounds(list);
			};
			sets = { 4: of(4), 6: of(6) };
			break;
		}
		case 'class':
			sets = classSets(config, c.name, stack, memo);
			break;
	}
	if (!line.not) return sets;
	const turn = (b: Bounds): Bounds => ({ sure: complement(b.maybe), maybe: complement(b.sure) });
	return { 4: turn(sets[4]), 6: turn(sets[6]) };
}

// Lines combined as their class-map combines them.
export function combineSets(mode: 'any' | 'all', lines: Sets[]): Sets {
	const out = {} as Sets;
	for (const f of FAMILIES) {
		const sure = lines.map((l) => l[f].sure);
		const maybe = lines.map((l) => l[f].maybe);
		out[f] =
			mode === 'any'
				? { sure: union(...sure), maybe: union(...maybe) }
				: { sure: sure.reduce((a, b) => intersect(a, b)), maybe: maybe.reduce((a, b) => intersect(a, b)) };
	}
	return out;
}

// Each match line of a class-map as sets, for the findings about single lines.
export function matchSets(config: QosConfig, line: MatchLine, memo = new Map<string, Sets>()): Sets {
	return lineSets(config, line, [], memo);
}

// What a class matches. Missing, empty and self-containing class-maps may match anything, as
// classify.ts cannot tell for them; class-default matches everything.
export function classSets(config: QosConfig, name: string, stack: string[] = [], memo = new Map<string, Sets>()): Sets {
	if (name.toLowerCase() === CLASS_DEFAULT) return both({ sure: [ALL], maybe: [ALL] });
	// Only sets computed from the top are kept: inside a loop of match class-map lines, a class
	// comes out differently than on its own.
	const known = stack.length ? undefined : memo.get(name);
	if (known) return known;
	const map = config.classMaps.get(name);
	if (!map || stack.includes(name) || !map.matches.length) return both(UNKNOWN);
	const sets = combineSets(
		map.mode,
		map.matches.map((m) => lineSets(config, m, [...stack, name], memo)),
	);
	if (!stack.length) memo.set(name, sets);
	return sets;
}
