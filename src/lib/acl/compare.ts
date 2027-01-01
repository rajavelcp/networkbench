// What changes between two versions of an access list: the traffic one permits and the other
// denies, with the line that decides it in each. Exact, by the set arithmetic in space.ts, so a
// reordered or rewritten list that treats every packet the same has no change.
//
// Lines the tool cannot decide by (not analyzed, or with a condition such as time-range or
// fragments) are left out of both versions and named. The answer then holds for traffic those
// lines do not match, and the page says so. Tests: tests/acl-compare.test.ts.
import type { Acl, AclEntry, Action, FilterList } from './model';
import { formatAddress } from '../ip';
import { curly } from '../quotes';
import { PROTOCOLS } from './names';
import { ALL_DSCP, ALL_ICMP, ALL_PORTS, type Box, type Family, type Interval, type Pattern, TooComplex, interBoxes, intersects, maskOf, overlaps, subtract } from './space';

export interface Change {
	// What the new version does with the traffic; the old one did the opposite.
	now: Action;
	// Indexes of the deciding lines in each version.
	before: number;
	after: number;
	traffic: Box[];
	// The same traffic as one box with exceptions, where that takes fewer boxes to say.
	except?: { all: Box; not: Box[] };
}

export interface LeftOut {
	version: 'before' | 'after';
	index: number;
	// Whether the other version lacks this line. A line both have is listed once, as 'before'.
	changed: boolean;
	reason: string;
}

export interface AclComparison {
	before: Acl;
	after: Acl;
	changes: Change[];
	leftOut: LeftOut[];
}

const decides = (e: AclEntry) => e.boxes !== null && !e.conditions.length && !e.rejected;

// The same traffic as boxes that do not overlap: an object group's members may.
export function apart(boxes: Box[]): Box[] {
	const out: Box[] = [];
	for (const b of boxes) out.push(...(overlaps([b], out) ? subtract([b], out) : [b]));
	return out;
}

// The traffic each line of `list` with this action decides that `other` treats the opposite way.
function opposed(list: Acl, other: Acl, action: Action, found: (line: number, otherLine: number, traffic: Pick<Change, 'traffic' | 'except'>) => void, failed: (line: number) => void) {
	list.entries.forEach((entry, i) => {
		if (entry.action !== action || !decides(entry)) return;
		try {
			// What reaches this line, then line by line through the other version.
			let left = apart(entry.boxes!);
			for (let j = 0; j < i && left.length; j++) {
				const earlier = list.entries[j];
				if (decides(earlier) && overlaps(left, earlier.boxes!)) left = subtract(left, earlier.boxes!);
			}
			const hits: [number, Box[]][] = [];
			for (let j = 0; j < other.entries.length && left.length; j++) {
				const line = other.entries[j];
				if (!decides(line) || !overlaps(left, line.boxes!)) continue;
				if (line.action !== action) {
					const boxes = apart(line.boxes!);
					hits.push([j, left.flatMap((a) => boxes.filter((b) => intersects(a, b)).map((b) => interBoxes(a, b)!))]);
				}
				left = subtract(left, line.boxes!);
			}
			for (const [j, traffic] of hits) found(i, j, described(traffic));
		} catch (error) {
			if (!(error instanceof TooComplex)) throw error;
			failed(i);
		}
	});
}

// A line without its sequence number, to tell whether the other version has it too.
const wording = (e: AclEntry) =>
	e.text
		.trim()
		.replace(/^(sequence )?\d+ /i, '')
		.replace(/ sequence \d+$/i, '')
		.replace(/^access-list \S+ /i, '')
		.replace(/\s+/g, ' ')
		.toLowerCase();

export function compareAcls(before: Acl, after: Acl): AclComparison {
	const changes: Change[] = [];
	const leftOut: LeftOut[] = [];
	for (const [version, list, other] of [['before', before, after], ['after', after, before]] as const) {
		const theirs = new Set(other.entries.map(wording));
		list.entries.forEach((e, index) => {
			if (decides(e)) return;
			const changed = !theirs.has(wording(e));
			if (e.rejected) {
				// Not in the router's list, so it changes nothing, which whoever wrote it should hear.
				if (version === 'after') leftOut.push({ version, index, changed, reason: `is not in the list, so it has no effect. ${curly(e.problem ?? '').replace(/\.$/, '')}` });
				return;
			}
			if (changed || version === 'before') leftOut.push({ version, index, changed, reason: e.boxes ? `matches only while a condition holds (${e.conditions.join(', ')})` : 'was not analyzed' });
		});
	}
	const tooComplex = (version: LeftOut['version']) => (index: number) => leftOut.push({ version, index, changed: true, reason: 'overlaps too many other lines to work out exactly' });
	opposed(after, before, 'permit', (a, b, traffic) => changes.push({ now: 'permit', before: b, after: a, ...traffic }), tooComplex('after'));
	opposed(before, after, 'permit', (b, a, traffic) => changes.push({ now: 'deny', before: b, after: a, ...traffic }), tooComplex('before'));
	return { before, after, changes, leftOut };
}

export interface ListPairs {
	pairs: [Acl, Acl][];
	// Lists only one version has.
	removed: string[];
	added: string[];
	// Whether either version holds prefix-lists, which are not compared.
	prefixLists: boolean;
}

// The lists to compare: those of the same name and family. A single list on each side is compared
// whatever its name, as a new version is often written under a new one.
export function pairLists(before: FilterList[], after: FilterList[]): ListPairs {
	const acls = (lists: FilterList[]) => lists.filter((l): l is Acl => l.kind === 'acl');
	const [a, b] = [acls(before), acls(after)];
	const prefixLists = a.length < before.length || b.length < after.length;
	if (a.length === 1 && b.length === 1 && a[0].family === b[0].family) return { pairs: [[a[0], b[0]]], removed: [], added: [], prefixLists };
	const same = (x: Acl) => (y: Acl) => y.name === x.name && y.family === x.family;
	return {
		pairs: a.flatMap((x) => b.filter(same(x)).slice(0, 1).map((y): [Acl, Acl] => [x, y])),
		removed: a.filter((x) => !b.some(same(x))).map((x) => x.name),
		added: b.filter((y) => !a.some(same(y))).map((y) => y.name),
		prefixLists,
	};
}

// --- Fewer boxes for the same traffic, for reading

const INTERVALS = ['proto', 'sport', 'dport', 'icmp', 'est', 'dscp', 'cos'] as const;
const sameInterval = (a: Interval, b: Interval) => a.lo === b.lo && a.hi === b.hi;
const samePattern = (a: Pattern, b: Pattern) => a.care === b.care && a.value === b.value;

// Two boxes as one, when they differ in one dimension and meet there; otherwise null.
function join(a: Box, b: Box): Box | null {
	const intervals = INTERVALS.filter((d) => !sameInterval(a[d], b[d]));
	const patterns = (['src', 'dst'] as const).filter((d) => !samePattern(a[d], b[d]));
	if (intervals.length + patterns.length !== 1) return null;
	if (intervals.length) {
		const d = intervals[0];
		const [low, high] = a[d].lo < b[d].lo ? [a[d], b[d]] : [b[d], a[d]];
		return low.hi + 1 === high.lo ? { ...a, [d]: { lo: low.lo, hi: high.hi } } : null;
	}
	const d = patterns[0];
	const bit = a[d].value ^ b[d].value;
	if (a[d].care !== b[d].care || (bit & (bit - 1n)) !== 0n) return null;
	const care = a[d].care & ~bit;
	return { ...a, [d]: { care, value: a[d].value & care } };
}

// More than this many are shown as they are: joining looks at every pair.
const MAX_JOIN = 400;

function joined(boxes: Box[]): Box[] {
	if (boxes.length > MAX_JOIN) return boxes;
	const out = [...boxes];
	for (let i = 0; i < out.length; i++) {
		for (let j = i + 1; j < out.length; j++) {
			const one = join(out[i], out[j]);
			if (!one) continue;
			out[i] = one;
			out.splice(j, 1);
			// The larger box may now meet one looked at before.
			i = -1;
			break;
		}
	}
	return out;
}

// The smallest single box around them all.
const around = (boxes: Box[]): Box =>
	boxes.reduce((a, b) => {
		const out = { ...a };
		for (const d of INTERVALS) out[d] = { lo: Math.min(a[d].lo, b[d].lo), hi: Math.max(a[d].hi, b[d].hi) };
		for (const d of ['src', 'dst'] as const) {
			const care = a[d].care & b[d].care & ~(a[d].value ^ b[d].value);
			out[d] = { care, value: a[d].value & care };
		}
		return out;
	});

// "Any but 10.0.0.0/8" is eight prefixes, and reads better as one box with an exception.
export function described(boxes: Box[]): Pick<Change, 'traffic' | 'except'> {
	const traffic = joined(boxes);
	if (traffic.length < 3 || traffic.length > MAX_JOIN) return { traffic };
	const all = around(traffic);
	try {
		const not = joined(subtract([all], traffic));
		return not.length + 1 < traffic.length ? { traffic, except: { all, not } } : { traffic };
	} catch (error) {
		if (error instanceof TooComplex) return { traffic };
		throw error;
	}
}

// --- Words

const PROTOCOL_NAMES = new Map(Object.entries(PROTOCOLS).map(([name, n]) => [n, name]));
const span = ({ lo, hi }: Interval) => (lo === hi ? String(lo) : `${lo} to ${hi}`);
const full = (a: Interval, all: Interval) => sameInterval(a, all);

function addressWords({ value, care }: Pattern, family: Family): string {
	if (care === 0n) return 'any';
	const all = maskOf(family);
	const wildcard = all & ~care;
	if (wildcard === 0n) return formatAddress(value, family);
	if ((wildcard & (wildcard + 1n)) === 0n) return `${formatAddress(value, family)}/${(family === 4 ? 32 : 128) - wildcard.toString(2).length}`;
	return `${formatAddress(value, family)} ${formatAddress(wildcard, family)}`;
}

function protocolWords(p: Interval, family: Family): string {
	if (p.lo === 0 && p.hi === 255) return family === 4 ? 'ip' : 'ipv6';
	if (p.lo !== p.hi) return `IP protocols ${span(p)}`;
	if (p.lo === 58) return 'icmpv6';
	return PROTOCOL_NAMES.get(p.lo) ?? `IP protocol ${p.lo}`;
}

const portWords = (p: Interval) => `port${p.lo === p.hi ? '' : 's'} ${span(p)}`;

function icmpWords({ lo, hi }: Interval): string {
	const [type, last] = [lo >> 8, hi >> 8];
	if (type !== last) return (lo & 255) === 0 && (hi & 255) === 255 ? `types ${type} to ${last}` : `type ${type} code ${lo & 255} to type ${last} code ${hi & 255}`;
	return (lo & 255) === 0 && (hi & 255) === 255 ? `type ${type}` : `type ${type} code ${span({ lo: lo & 255, hi: hi & 255 })}`;
}

// "tcp from 10.0.0.0/8 to 192.0.2.10 port 443"
export function trafficWords(b: Box, family: Family): string {
	return [
		protocolWords(b.proto, family),
		`from ${addressWords(b.src, family)}`,
		!full(b.sport, ALL_PORTS) && portWords(b.sport),
		`to ${addressWords(b.dst, family)}`,
		!full(b.dport, ALL_PORTS) && portWords(b.dport),
		!full(b.icmp, ALL_ICMP) && icmpWords(b.icmp),
		b.est.lo === b.est.hi && (b.est.lo ? 'with ACK or RST set' : 'without ACK or RST'),
		!full(b.dscp, ALL_DSCP) && `DSCP ${span(b.dscp)}`,
	]
		.filter(Boolean)
		.join(' ');
}

// The traffic of a change, a line for each box, and what is excepted from it.
export function changeWords({ traffic, except }: Pick<Change, 'traffic' | 'except'>, family: Family): { traffic: string[]; except: string[] } {
	const say = (boxes: Box[]) => boxes.map((b) => trafficWords(b, family));
	return except ? { traffic: say([except.all]), except: say(except.not) } : { traffic: say(traffic), except: [] };
}

// A line as the comparison names it: its text, or that the router adds it.
export const lineWords = (e: AclEntry) => (e.empty ? 'having no lines, as an empty list permits everything' : e.implicit ? `the hidden “${e.text}”` : `“${e.text.trim()}”`);

// The line under a comparison's title: what changed, and how far that can be relied on.
export function verdict({ changes, leftOut }: AclComparison): string {
	const [permits, denies] = (['permit', 'deny'] as const).map((now) => changes.some((c) => c.now === now));
	const what = permits && denies ? 'Some traffic is newly permitted and some newly denied.' : permits ? 'Some traffic is newly permitted; none is newly denied.' : denies ? 'Some traffic is newly denied; none is newly permitted.' : 'Both versions permit and deny the same traffic.';
	return leftOut.length ? `${what} This leaves out the lines named below, so check them by hand.` : what;
}

// As text, for a change ticket.
export function comparisonText(c: AclComparison): string {
	const title = c.before.name === c.after.name ? c.after.name : `${c.before.name} to ${c.after.name}`;
	const lines = [`${title}: ${verdict(c)}`];
	for (const change of c.changes) {
		const { traffic, except } = changeWords(change, c.after.family);
		lines.push('', `Now ${change.now === 'permit' ? 'permitted' : 'denied'}:`, ...traffic.map((t) => `- ${t}`), ...except.map((t) => `- except ${t}`));
		lines.push(`Before, by ${lineWords(c.before.entries[change.before])}`, `Now, by ${lineWords(c.after.entries[change.after])}`);
	}
	if (c.leftOut.length) lines.push('', 'Left out:', ...c.leftOut.map((l) => `- ${leftOutWords(c, l)}`));
	return lines.join('\n');
}

export function leftOutWords(c: AclComparison, l: LeftOut): string {
	return `${!l.changed ? 'Both versions' : l.version === 'before' ? 'Current version' : 'New version'}, ${lineWords(c[l.version].entries[l.index])}: ${l.reason}.`;
}
