// What each line of an access list or prefix-list does in practice, and what a given packet or
// route meets. Findings are never guesses: a line is only reported when the set arithmetic in
// space.ts proves it, and lines that cannot be analyzed are said to be so.
import { type Range, parseAddress, subtractRanges } from '../ip';
import type { Acl, AclEntry, PrefixList, PrefixListEntry } from './cisco';
import { DSCP } from './names';
import { ALL_DSCP, ALL_ICMP, ALL_PORTS, ALL_STATES, type Box, type Family, type Point, TooComplex, bitsOf, boxContains, maskOf, overlaps, subtract } from './space';

export type Status =
	// Matches some traffic, and removing it would change the result.
	| 'ok'
	// Never matches: earlier lines take all its traffic, some of it with the opposite action.
	| 'shadowed'
	// Never matches: earlier lines take all its traffic with the same action.
	| 'redundant'
	// Matches traffic, but later lines would treat that traffic the same way without it.
	| 'unneeded'
	// Could not be analyzed: the line was not understood, or the arithmetic grew too large.
	| 'unknown'
	// The router refuses the line, so it is not part of the list and is left out of the analysis.
	| 'rejected';

export interface Finding {
	status: Status;
	// Indexes into the list's entries: the lines that take this line's traffic (shadowed,
	// redundant) or would take it instead (unneeded).
	by: number[];
	message?: string;
}

// A line with conditions (time-range, fragments...) matches at most its boxes: it may be found never to
// match, but it never stands as proof that another line never matches.
const exact = (e: AclEntry) => e.boxes !== null && e.conditions.length === 0;

// Fragments after the first carry no ports, ICMP type or TCP flags. The IOS-XE guide ("Access List
// Processing of Fragments") says how an IPv4 line that looks at those meets one: a permit takes it
// by its addresses and protocol alone, and a deny passes over it, even with "range 0 65535". This is
// the list as such a fragment meets it. For IPv6 and NX-OS, and for "undetermined-transport", what
// these lines do is not relied on (`known` false): they prove nothing and settle nothing.
const FRAGMENTS = /^fragments$/i;
const UNDETERMINED = /^undetermined-transport$/i;
const has = (e: AclEntry, condition: RegExp) => e.conditions.some((c) => condition.test(c));

function withoutLayer4(entries: AclEntry[], option: RegExp, known: boolean): AclEntry[] {
	return entries.map((e) => {
		const conditions = e.conditions.filter((c) => !option.test(c));
		if (!e.boxes || !e.layer4) return { ...e, conditions };
		if (known && e.action === 'deny') return { ...e, boxes: [] };
		const boxes = e.boxes.map((b) => ({ ...b, sport: ALL_PORTS, dport: ALL_PORTS, icmp: ALL_ICMP, est: ALL_STATES }));
		return { ...e, boxes, conditions: known ? conditions : [...conditions, 'layer 4'] };
	});
}

export function analyzeAcl(acl: Acl): Finding[] {
	let fragments: AclEntry[] | undefined;
	const known = acl.platform === 'ios' && acl.family === 4;
	const asFragment = (i: number) => analyzeEntry((fragments ??= withoutLayer4(acl.entries, FRAGMENTS, known)), i);
	const anyLayer4 = acl.entries.some((e) => e.layer4);
	const analyze = (entry: AclEntry, i: number): Finding => {
		if (has(entry, UNDETERMINED)) return analyzeEntry(withoutLayer4(acl.entries, UNDETERMINED, false), i);
		if (has(entry, FRAGMENTS)) return asFragment(i);
		const whole = analyzeEntry(acl.entries, i);
		// Later fragments reach a line too, so what holds for whole packets has to hold for them. A line
		// with ports is still called shadowed when only fragments get to it, as whole packets are
		// what it was written for; it just may not be called one to remove.
		if (whole.status === 'ok' || !anyLayer4 || (entry.layer4 && (!known || whole.status === 'shadowed'))) return whole;
		const later = asFragment(i);
		if (later.status === 'ok' || whole.status === later.status) return later.status === 'ok' ? later : whole;
		return whole.status === 'unneeded' || later.status === 'redundant' ? whole : later;
	};
	return acl.entries.map((entry, i) => {
		if (entry.implicit) return { status: 'ok', by: [] };
		if (entry.rejected) return { status: 'rejected', by: [], message: entry.problem };
		if (!entry.boxes) return { status: 'unknown', by: [], message: entry.problem };
		try {
			return analyze(entry, i);
		} catch (error) {
			if (!(error instanceof TooComplex)) throw error;
			return { status: 'unknown', by: [], message: 'The overlaps with other lines are too many to work out exactly.' };
		}
	});
}

function analyzeEntry(entries: AclEntry[], i: number): Finding {
	const entry = entries[i];

	// What reaches this line: its traffic, minus what earlier lines take, in order.
	let left: Box[] = entry.boxes!;
	const takenBy: number[] = [];
	for (let j = 0; j < i && left.length; j++) {
		const earlier = entries[j];
		if (!exact(earlier) || !overlaps(left, earlier.boxes!)) continue;
		takenBy.push(j);
		left = subtract(left, earlier.boxes!);
	}
	if (!left.length) {
		const opposite = takenBy.some((j) => entries[j].action !== entry.action);
		return { status: opposite ? 'shadowed' : 'redundant', by: takenBy };
	}

	// Would later lines decide what reaches this line the same way? Only explicit lines count:
	// an explicit final deny is often kept on purpose for its hit counter.
	if (entry.logs) return { status: 'ok', by: [] };
	let rest = left;
	const instead: number[] = [];
	for (let k = i + 1; k < entries.length && rest.length; k++) {
		const later = entries[k];
		if (later.implicit) break;
		if (later.rejected) continue;
		if (!later.boxes) {
			// Not understood: it might match, so it settles nothing unless it agrees, or its
			// protocol rules it out.
			const p = later.protocols;
			if (p && !rest.some((b) => b.proto.lo <= p.hi && p.lo <= b.proto.hi)) continue;
			if (later.unclear || later.action !== entry.action) return { status: 'ok', by: [] };
			continue;
		}
		if (!overlaps(rest, later.boxes)) continue;
		if (later.action !== entry.action) return { status: 'ok', by: [] };
		if (later.conditions.length) continue;
		instead.push(k);
		rest = subtract(rest, later.boxes);
	}
	return rest.length ? { status: 'ok', by: [] } : { status: 'unneeded', by: instead };
}

// --- Packets

export interface Packet {
	family: Family;
	// IP protocol number: 6 TCP, 17 UDP, 1 ICMP, 58 ICMPv6.
	protocol: number;
	src: bigint;
	dst: bigint;
	sport?: number;
	dport?: number;
	icmpType?: number;
	icmpCode?: number;
	// TCP with ACK or RST set, as "established" matches.
	established?: boolean;
	// 0 to 63. Left out, the packet's DSCP is not known: a line that matches by DSCP is then
	// conditional, never decided by guessing one.
	dscp?: number;
}

export interface PacketResult {
	// The line that decides, always set: the implicit deny if nothing else.
	decided: number;
	// Earlier lines that match only if their conditions hold (time-range...), or only if the
	// packet's DSCP is theirs when the packet gives none.
	conditional: number[];
	// Earlier lines that could not be analyzed and might match.
	unknown: number[];
}

export function testPacket(acl: Acl, packet: Packet): PacketResult {
	const ported = packet.protocol === 6 || packet.protocol === 17;
	const icmp = packet.protocol === 1 || packet.protocol === 58;
	const point: Point = {
		proto: packet.protocol,
		src: packet.src,
		dst: packet.dst,
		sport: ported ? (packet.sport ?? 0) : 0,
		dport: ported ? (packet.dport ?? 0) : 0,
		icmp: icmp ? (packet.icmpType ?? 0) * 256 + (packet.icmpCode ?? 0) : 0,
		est: packet.protocol === 6 && packet.established ? 1 : 0,
		dscp: packet.dscp ?? 0,
		// Access lists never narrow the CoS, so any value stands for all of them.
		cos: 0,
	};
	const anyDscp = packet.dscp === undefined;
	const conditional: number[] = [];
	const unknown: number[] = [];
	for (let i = 0; i < acl.entries.length; i++) {
		const entry = acl.entries[i];
		if (entry.rejected) continue;
		if (!entry.boxes) {
			const p = entry.protocols;
			if (!p || (point.proto >= p.lo && point.proto <= p.hi)) unknown.push(i);
			continue;
		}
		if (!entry.boxes.some((box) => boxContains(anyDscp ? { ...box, dscp: ALL_DSCP } : box, point))) continue;
		if (entry.conditions.length || (anyDscp && entry.dscp)) {
			conditional.push(i);
			continue;
		}
		return { decided: i, conditional, unknown };
	}
	// The implicit deny matches everything, so this is not reached.
	return { decided: acl.entries.length - 1, conditional, unknown };
}

// What a conditional line in a packet test waits on: its conditions, and its DSCP when the
// packet gives none.
export const pendingConditions = (entry: AclEntry, packet: Packet) => [...(packet.dscp === undefined && entry.dscp ? [entry.dscp] : []), ...entry.conditions];

// A DSCP as typed in the packet test: 0 to 63 or a name such as ef; null when it is neither.
export function readDscpValue(text: string): number | null {
	const t = text.trim().toLowerCase();
	if (/^\d{1,2}$/.test(t)) return Number(t) <= 63 ? Number(t) : null;
	return Object.hasOwn(DSCP, t) ? DSCP[t] : null;
}

// --- IPv6 neighbor discovery

// IPv6 ACLs end with hidden permits for neighbor discovery, but they come after every explicit
// line. An explicit deny that catches ND traffic first (a final "deny ipv6 any any", carried over
// from IPv4 habit) cuts the interface off from its neighbors. Each ND message the platform lets
// through is tested with typical addresses: link-local source, and the multicast or link-local
// destination it is sent to.
const ND_DESTINATIONS: Record<number, string> = {
	135: 'ff02::1:ff00:10',
	136: 'fe80::2',
};

const ND_NAMES: Record<number, string> = {
	135: 'neighbor solicitations',
	136: 'neighbor advertisements',
};

// For each explicit deny line that blocks neighbor discovery: the ND messages it blocks.
export function blocksNeighborDiscovery(acl: Acl): Map<number, string[]> {
	const blocked = new Map<number, string[]>();
	if (acl.family !== 6) return blocked;
	for (const entry of acl.entries) {
		if (!entry.implicit || entry.action !== 'permit' || !entry.boxes) continue;
		const type = Math.floor(entry.boxes[0].icmp.lo / 256);
		const destination = ND_DESTINATIONS[type];
		if (!destination) continue;
		const result = testPacket(acl, {
			family: 6,
			protocol: 58,
			src: parseAddress('fe80::1')!.value,
			dst: parseAddress(destination)!.value,
			icmpType: type,
			icmpCode: 0,
		});
		const decider = acl.entries[result.decided];
		if (!decider.implicit && decider.action === 'deny') blocked.set(result.decided, [...(blocked.get(result.decided) ?? []), ND_NAMES[type]]);
	}
	return blocked;
}

// --- Prefix-lists

const rangeOf = (e: PrefixListEntry, family: Family): Range => ({
	family,
	start: e.network,
	end: e.network + (1n << BigInt(bitsOf(family) - e.length)) - 1n,
});

const usable = (e: PrefixListEntry) => !e.problem;

// A prefix-list line matches routes inside its prefix with a length in lo..hi. For each such
// length, the routes it would match are covered when its address range is inside the union of
// the earlier lines that match that length, which is exact because routes of one length are
// aligned blocks.
export function analyzePrefixList(list: PrefixList): Finding[] {
	const { family } = list;
	return list.entries.map((entry, i) => {
		if (entry.rejected) return { status: 'rejected', by: [], message: entry.problem };
		if (entry.problem) return { status: 'unknown', by: [], message: entry.problem };
		const takenBy = new Set<number>();
		const reaching = new Map<number, Range[]>();
		for (let length = entry.lo; length <= entry.hi; length++) {
			let left: Range[] = [rangeOf(entry, family)];
			for (let j = 0; j < i && left.length; j++) {
				const earlier = list.entries[j];
				if (!usable(earlier) || length < earlier.lo || length > earlier.hi) continue;
				const r = rangeOf(earlier, family);
				if (!left.some((l) => l.start <= r.end && r.start <= l.end)) continue;
				takenBy.add(j);
				left = subtractRanges(left, [r]);
			}
			if (left.length) reaching.set(length, left);
		}
		if (!reaching.size) {
			const by = [...takenBy].sort((a, b) => a - b);
			return { status: by.some((j) => list.entries[j].action !== entry.action) ? 'shadowed' : 'redundant', by };
		}

		const instead = new Set<number>();
		for (const [length, left] of reaching) {
			let rest = left;
			for (let k = i + 1; k < list.entries.length && rest.length; k++) {
				const later = list.entries[k];
				if (later.rejected) continue;
				if (length < later.lo || length > later.hi) continue;
				if (!usable(later)) {
					if (later.action !== entry.action) return { status: 'ok', by: [] };
					continue;
				}
				const r = rangeOf(later, family);
				if (!rest.some((l) => l.start <= r.end && r.start <= l.end)) continue;
				if (later.action !== entry.action) return { status: 'ok', by: [] };
				instead.add(k);
				rest = subtractRanges(rest, [r]);
			}
			if (rest.length) return { status: 'ok', by: [] };
		}
		return { status: 'unneeded', by: [...instead].sort((a, b) => a - b) };
	});
}

// A prefix-list with no line the router accepts permits every route, as the NX-OS route policy
// guide says; the implicit deny comes only with a first line.
export const emptyPrefixList = (list: PrefixList) => list.entries.every((e) => e.rejected);

export interface RouteResult {
	// The entry that decides, or null for the implicit deny at the end.
	decided: number | null;
	// Earlier lines that could not be analyzed and might match.
	unknown: number[];
}

export function testRoute(list: PrefixList, network: bigint, length: number): RouteResult {
	const bits = bitsOf(list.family);
	const unknown: number[] = [];
	for (let i = 0; i < list.entries.length; i++) {
		const e = list.entries[i];
		if (e.rejected) continue;
		if (!usable(e)) {
			unknown.push(i);
			continue;
		}
		if (length < e.lo || length > e.hi) continue;
		const mask = e.length === 0 ? 0n : (maskOf(list.family) >> BigInt(bits - e.length)) << BigInt(bits - e.length);
		if ((network & mask) === e.network) return { decided: i, unknown };
	}
	return { decided: null, unknown };
}


// --- Cleaning up

// The lines that can go without changing any decision. Removing one line can make another one
// needed (two lines can each be unneeded only because of the other), so unneeded lines go one at
// a time with the list analyzed again after each; that keeps a broad line and drops the narrow
// ones it already covers. Redundant lines never match, so they then go together. Shadowed lines
// stay: they never match either, but they usually point to a mistake to fix, not to delete.
export function removableLines(list: Acl | PrefixList): number[] {
	const analyze = (keep: number[]) =>
		list.kind === 'acl'
			? analyzeAcl({ ...list, entries: keep.map((i) => list.entries[i]) })
			: analyzePrefixList({ ...list, entries: keep.map((i) => list.entries[i]) });
	let keep = list.entries.map((_, i) => i);
	for (;;) {
		const findings = analyze(keep);
		const unneeded = findings.findIndex((f) => f.status === 'unneeded');
		if (unneeded < 0) {
			const redundant = new Set(findings.flatMap((f, k) => (f.status === 'redundant' ? [keep[k]] : [])));
			keep = keep.filter((i) => !redundant.has(i));
			break;
		}
		keep = keep.filter((_, k) => k !== unneeded);
	}
	const kept = new Set(keep);
	return list.entries.flatMap((_, i) => (kept.has(i) ? [] : [i]));
}

// The list as configuration text, leaving out the given lines and their remarks, and the lines the
// router refuses: with a line gone, its number is free, and a refused one would be taken.
export function listText(list: Acl | PrefixList, leaveOut: number[] = []): string {
	const skip = new Set(leaveOut);
	if (list.kind === 'prefix-list') return list.entries.filter((e, i) => !skip.has(i) && !e.rejected).map((e) => e.text).join('\n');
	const named = list.header !== undefined;
	const lines = named ? [list.header!, ...list.settings.map((s) => ` ${s}`)] : [];
	const remarks = (text = '') => {
		if (text) for (const remark of text.split('\n')) lines.push(named ? ` remark ${remark}` : `access-list ${list.name} remark ${remark}`);
	};
	list.entries.forEach((e, i) => {
		if (e.implicit || e.rejected || skip.has(i)) return;
		remarks(e.remark);
		lines.push(named ? ` ${e.text}` : e.text);
	});
	remarks(list.endRemark);
	return lines.join('\n');
}
