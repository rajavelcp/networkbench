// Exact set arithmetic for packet filters. What one access list line matches is a union of
// "boxes": a box fixes a range or pattern in each dimension of a packet. Whether a line can ever
// match comes down to whether its boxes are covered by the union of earlier lines' boxes, which
// is worked out by subtracting box from box until nothing, or something, is left.
//
// Addresses are bit patterns (the bits that must match, and their values), not ranges, because
// a wildcard mask need not be contiguous: 10.0.0.1 0.255.255.254 is a valid IOS match for odd
// addresses and is not a range. A prefix is the special case where the cared-for bits are the
// leading ones.
//
// Some dimensions only mean something for some protocols: ports for TCP and UDP, ICMP type and
// code for ICMP, the established state for TCP. DSCP applies to every packet; precedence is
// its top three bits, so "precedence 5" is the DSCP range 40 to 47. CoS, the 802.1Q priority,
// is 0 to 7, and 8 for an untagged frame; access lists never narrow it, QoS classes do. A line's boxes always cover every value of a
// dimension that does not apply to its protocol, so a real packet is either wholly inside a box
// or wholly outside it, and coverage in boxes is exactly coverage in packets.

export type Family = 4 | 6;

export interface Pattern {
	value: bigint;
	// The bits that must equal value. 0n is "any".
	care: bigint;
}

export interface Interval {
	lo: number;
	hi: number;
}

export interface Box {
	proto: Interval;
	src: Pattern;
	dst: Pattern;
	sport: Interval;
	dport: Interval;
	// ICMP type and code as one number, type * 256 + code.
	icmp: Interval;
	// TCP "established": 1 when ACK or RST is set.
	est: Interval;
	// The DSCP, the top six bits of the IPv4 ToS byte or the IPv6 traffic class.
	dscp: Interval;
	// The 802.1Q priority, 0 to 7, or UNTAGGED.
	cos: Interval;
}

export const ANY: Pattern = { value: 0n, care: 0n };
export const ALL_PROTOCOLS: Interval = { lo: 0, hi: 255 };
export const ALL_PORTS: Interval = { lo: 0, hi: 65535 };
export const ALL_ICMP: Interval = { lo: 0, hi: 65535 };
export const ALL_STATES: Interval = { lo: 0, hi: 1 };
export const ALL_DSCP: Interval = { lo: 0, hi: 63 };
export const UNTAGGED = 8;
export const ALL_COS: Interval = { lo: 0, hi: UNTAGGED };

export const bitsOf = (family: Family) => (family === 4 ? 32 : 128);
export const maskOf = (family: Family) => (1n << BigInt(bitsOf(family))) - 1n;

export function prefixPattern(network: bigint, length: number, family: Family): Pattern {
	const bits = bitsOf(family);
	const care = length === 0 ? 0n : (maskOf(family) >> BigInt(bits - length)) << BigInt(bits - length);
	return { value: network & care, care };
}

// --- Intervals

const interIntervals = (a: Interval, b: Interval): Interval | null => {
	const lo = Math.max(a.lo, b.lo);
	const hi = Math.min(a.hi, b.hi);
	return lo <= hi ? { lo, hi } : null;
};

function subtractInterval(a: Interval, b: Interval): Interval[] {
	if (!interIntervals(a, b)) return [a];
	const out: Interval[] = [];
	if (a.lo < b.lo) out.push({ lo: a.lo, hi: b.lo - 1 });
	if (a.hi > b.hi) out.push({ lo: b.hi + 1, hi: a.hi });
	return out;
}

// --- Patterns

export const patternMatches = (p: Pattern, address: bigint) => (address & p.care) === p.value;

function interPatterns(a: Pattern, b: Pattern): Pattern | null {
	if ((a.value ^ b.value) & a.care & b.care) return null;
	return { value: a.value | b.value, care: a.care | b.care };
}

// a minus b: for each bit b fixes and a leaves free, the addresses that disagree with b on that
// bit (and agree on the bits before it) are outside b. At most one piece per address bit.
function subtractPattern(a: Pattern, b: Pattern): Pattern[] {
	if (!interPatterns(a, b)) return [a];
	let free = b.care & ~a.care;
	const out: Pattern[] = [];
	let current = a;
	while (free) {
		const bit = 1n << BigInt(free.toString(2).length - 1);
		free &= ~bit;
		out.push({ care: current.care | bit, value: current.value | (~b.value & bit) });
		current = { care: current.care | bit, value: current.value | (b.value & bit) };
	}
	return out;
}

// --- Boxes

const INTERVAL_DIMS = ['proto', 'sport', 'dport', 'icmp', 'est', 'dscp', 'cos'] as const;
const PATTERN_DIMS = ['src', 'dst'] as const;

export function interBoxes(a: Box, b: Box): Box | null {
	const out = { ...a };
	for (const d of INTERVAL_DIMS) {
		const v = interIntervals(a[d], b[d]);
		if (!v) return null;
		out[d] = v;
	}
	for (const d of PATTERN_DIMS) {
		const v = interPatterns(a[d], b[d]);
		if (!v) return null;
		out[d] = v;
	}
	return out;
}

// Whether two boxes share any packet, without building their intersection. Most pairs of lines
// do not overlap, so this check runs far more often than any other.
export function intersects(a: Box, b: Box): boolean {
	return (
		a.proto.lo <= b.proto.hi && b.proto.lo <= a.proto.hi &&
		a.dport.lo <= b.dport.hi && b.dport.lo <= a.dport.hi &&
		a.sport.lo <= b.sport.hi && b.sport.lo <= a.sport.hi &&
		a.icmp.lo <= b.icmp.hi && b.icmp.lo <= a.icmp.hi &&
		a.est.lo <= b.est.hi && b.est.lo <= a.est.hi &&
		a.dscp.lo <= b.dscp.hi && b.dscp.lo <= a.dscp.hi &&
		a.cos.lo <= b.cos.hi && b.cos.lo <= a.cos.hi &&
		((a.src.value ^ b.src.value) & a.src.care & b.src.care) === 0n &&
		((a.dst.value ^ b.dst.value) & a.dst.care & b.dst.care) === 0n
	);
}

// Whether a lies wholly inside b.
function within(a: Box, b: Box): boolean {
	return (
		a.proto.lo >= b.proto.lo && a.proto.hi <= b.proto.hi &&
		a.dport.lo >= b.dport.lo && a.dport.hi <= b.dport.hi &&
		a.sport.lo >= b.sport.lo && a.sport.hi <= b.sport.hi &&
		a.icmp.lo >= b.icmp.lo && a.icmp.hi <= b.icmp.hi &&
		a.est.lo >= b.est.lo && a.est.hi <= b.est.hi &&
		a.dscp.lo >= b.dscp.lo && a.dscp.hi <= b.dscp.hi &&
		a.cos.lo >= b.cos.lo && a.cos.hi <= b.cos.hi &&
		(b.src.care & ~a.src.care) === 0n && ((a.src.value ^ b.src.value) & b.src.care) === 0n &&
		(b.dst.care & ~a.dst.care) === 0n && ((a.dst.value ^ b.dst.value) & b.dst.care) === 0n
	);
}

// a minus b, as boxes that do not overlap. Each dimension in turn: the part of a outside b in
// that dimension (with the dimensions before it already narrowed to b) is a piece.
export function subtractBox(a: Box, b: Box): Box[] {
	if (!intersects(a, b)) return [a];
	if (within(a, b)) return [];
	const out: Box[] = [];
	let current = a;
	for (const d of INTERVAL_DIMS) {
		for (const piece of subtractInterval(current[d], b[d])) out.push({ ...current, [d]: piece });
		current = { ...current, [d]: interIntervals(current[d], b[d])! };
	}
	for (const d of PATTERN_DIMS) {
		for (const piece of subtractPattern(current[d], b[d])) out.push({ ...current, [d]: piece });
		current = { ...current, [d]: interPatterns(current[d], b[d])! };
	}
	return out;
}

// Splitting can multiply boxes; past this many the answer is "too complex", never a guess.
export const MAX_BOXES = 20000;

export class TooComplex extends Error {}

// What is left of `boxes` after taking `remove` away.
export function subtract(boxes: Box[], remove: Box[]): Box[] {
	let left = boxes;
	for (const b of remove) {
		const next: Box[] = [];
		for (const a of left) {
			if (!intersects(a, b)) next.push(a);
			else for (const piece of subtractBox(a, b)) next.push(piece);
		}
		if (next.length > MAX_BOXES) throw new TooComplex();
		left = next;
		if (!left.length) break;
	}
	return left;
}

export const overlaps = (a: Box[], b: Box[]) => a.some((x) => b.some((y) => intersects(x, y)));

// A packet, written as a point in the same dimensions.
export interface Point {
	proto: number;
	src: bigint;
	dst: bigint;
	sport: number;
	dport: number;
	icmp: number;
	est: number;
	dscp: number;
	cos: number;
}

const inInterval = (v: number, i: Interval) => v >= i.lo && v <= i.hi;

export const boxContains = (b: Box, p: Point) =>
	inInterval(p.proto, b.proto) &&
	patternMatches(b.src, p.src) &&
	patternMatches(b.dst, p.dst) &&
	inInterval(p.sport, b.sport) &&
	inInterval(p.dport, b.dport) &&
	inInterval(p.icmp, b.icmp) &&
	inInterval(p.est, b.est) &&
	inInterval(p.dscp, b.dscp) &&
	inInterval(p.cos, b.cos);
