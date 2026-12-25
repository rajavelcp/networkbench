// What an access list line matches: everything after "permit" or "deny", as boxes.
//
// DSCP is modelled: "dscp" on IPv4 and IPv6 lines, and "precedence" on IPv4 lines, as its top
// three bits. Cisco's IOS-XE and NX-OS documents list each as an option of an extended line but
// do not say whether one line may carry both, so a line with both (or either twice) keeps them as
// conditions, as before. Nor do they say what precedence means on an IPv6 line, which neither
// documents, or what the mask means in NX-OS's "dscp 33 30" (Nexus 9000, from 9.3(5)): the first
// stays a condition, the second is not analyzed. "tos" covers a bit of the ECN field, outside the
// DSCP, so it stays a condition.
import { PORT_OPERATORS, icmpMatch, readAddress, readPorts, readProtocol } from './fields';
import type { Groups, ServiceItem } from './groups';
import type { Note } from './model';
import { DSCP, PRECEDENCE } from './names';
import { ALL_COS, ALL_DSCP, ALL_ICMP, ALL_PORTS, ALL_PROTOCOLS, ALL_STATES, ANY, type Box, type Family, type Interval, type Pattern } from './space';
import { Tokens, isDotted, isNumber, reject } from './tokens';

// --- Options after the addresses

// Options that only narrow what a line matches, and how many words follow each one. Only
// options whose arguments are certain are listed; any other word stops the line being analyzed.
const CONDITIONS: Record<string, number> = {
	dscp: 1,
	precedence: 1,
	tos: 1,
	'time-range': 1,
	option: 1,
	fragments: 0,
	'undetermined-transport': 0,
	ack: 0,
	fin: 0,
	psh: 0,
	rst: 0,
	syn: 0,
	urg: 0,
	ttl: 2,
	'packet-length': 2,
	'flow-label': 1,
	vlan: 1,
};

// "log WORD" adds a cookie to the log message on IOS IPv4 lines. These words are options that can
// follow log (IPv6 and NX-OS list them after it), so they are never a cookie.
const NOT_A_COOKIE = ['established', 'match-all', 'match-any', 'log', 'log-input', 'reflect', 'sequence', 'capture', 'redirect', 'http-method', 'tcp-flags-mask', 'tcp-option-length', 'udf', 'vni', 'nve', 'load-share'];

function readOptions(t: Tokens, protocol: number | null, family: Family, state: { est: Interval; conditions: string[]; logs: boolean }) {
	while (!t.done()) {
		const word = t.next()!;
		const lower = word.toLowerCase();
		if (lower === 'log' || lower === 'log-input') {
			state.logs = true;
			const next = t.peekLower();
			if (family === 4 && next && !Object.hasOwn(CONDITIONS, next) && !NOT_A_COOKIE.includes(next)) t.next();
			continue;
		}
		if (lower === 'established') {
			if (protocol !== 6) return reject('"established" only applies to TCP.');
			state.est = { lo: 1, hi: 1 };
			continue;
		}
		if (lower === 'match-all' || lower === 'match-any') {
			const flags = [];
			while (t.peek() && /^[+-]/.test(t.peek()!)) flags.push(t.next());
			state.conditions.push(`${lower} ${flags.join(' ')}`);
			continue;
		}
		if (lower === 'reflect' || lower === 'evaluate') return reject(`"${word}" (reflexive ACLs) is not read.`);
		if (!Object.hasOwn(CONDITIONS, lower)) return reject(`"${word}" is not an option this tool knows, so the line is not analyzed.`);
		let count = CONDITIONS[lower];
		// ttl and packet-length take an operator and a value, or range and two values.
		if (count === 2 && t.peekLower() === 'range') count = 3;
		const args = [];
		for (let i = 0; i < count && !t.done(); i++) args.push(t.next());
		if (lower === 'dscp' && isNumber(t.peek()))
			return reject(`"dscp ${args[0]} ${t.peek()}" gives a DSCP mask, and Cisco's documents do not say which bits it leaves out, so the line is not analyzed.`);
		state.conditions.push([word, ...args].join(' '));
	}
}

// The DSCP range a lone dscp or precedence option matches, taken out of the conditions; every
// DSCP when there is none, or when it is not modelled (see the top of the file).
function readDscp(state: { conditions: string[] }, family: Family): { dscp: Interval; text?: string } {
	const marks = state.conditions.filter((c) => /^(dscp|precedence)\b/i.test(c));
	if (marks.length !== 1) return { dscp: ALL_DSCP };
	const [keyword, value = ''] = marks[0].split(' ');
	const lower = keyword.toLowerCase();
	const name = value.toLowerCase();
	if (lower === 'precedence' && family !== 4) return { dscp: ALL_DSCP };
	state.conditions = state.conditions.filter((c) => c !== marks[0]);
	if (lower === 'dscp') {
		const n = isNumber(name) ? Number(name) : Object.hasOwn(DSCP, name) ? DSCP[name] : null;
		if (n === null || n > 63) return reject(`"dscp ${value}" is not a DSCP value: it takes 0 to 63 or a name such as ef or af41.`);
		return { dscp: { lo: n, hi: n }, text: marks[0] };
	}
	const n = isNumber(name) ? Number(name) : Object.hasOwn(PRECEDENCE, name) ? PRECEDENCE[name] : null;
	if (n === null || n > 7) return reject(`"precedence ${value}" is not a precedence value: it takes 0 to 7 or a name such as critical.`);
	return { dscp: { lo: n * 8, hi: n * 8 + 7 }, text: marks[0] };
}

// --- The whole match

// A line using large groups on both sides becomes many boxes; past this, it is not analyzed.
const MAX_LINE_BOXES = 4096;

function product(items: { proto: Interval; sports: Interval[]; dports: Interval[]; icmp: Interval }[], srcs: Pattern[], dsts: Pattern[], est: Interval, dscp = ALL_DSCP): Box[] {
	const count = items.reduce((n, i) => n + i.sports.length * i.dports.length, 0) * srcs.length * dsts.length;
	if (count > MAX_LINE_BOXES) return reject(`Its object groups combine into ${count.toLocaleString('en')} separate matches, too many to analyze line by line.`);
	const boxes: Box[] = [];
	for (const item of items)
		for (const src of srcs)
			for (const dst of dsts)
				for (const sport of item.sports) for (const dport of item.dports) boxes.push({ proto: item.proto, src, dst, sport, dport, icmp: item.icmp, est, dscp, cos: ALL_COS });
	return boxes;
}

const LAYER4_WORDS = [...PORT_OPERATORS, 'portgroup', 'established'];

// An address of an extended line. Only a standard ACL takes a bare address for one host.
function readEnd(t: Tokens, family: Family, notes: Note[], groups: Groups): Pattern[] {
	if (family === 4 && isDotted(t.peek()) && !isDotted(t.peek(1))) return reject(`"${t.peek()}" needs "host" before it or a wildcard after it, so the line is not analyzed.`);
	return readAddress(t, family, notes, groups);
}

// Everything after permit or deny.
export function readMatch(words: string[], family: Family, type: 'standard' | 'extended', groups: Groups) {
	const t = new Tokens(words);
	const notes: Note[] = [];
	const state = { est: ALL_STATES, conditions: [] as string[], logs: false };

	if (type === 'standard') {
		const srcs = readAddress(t, 4, notes, groups);
		readOptions(t, null, 4, state);
		return { boxes: product([{ proto: ALL_PROTOCOLS, sports: [ALL_PORTS], dports: [ALL_PORTS], icmp: ALL_ICMP }], srcs, [ANY], ALL_STATES), notes, ...state, layer4: false, dscp: undefined };
	}

	// An IOS service group in place of the protocol: its protocols and ports, then two addresses.
	if (t.peekLower() === 'object-group') {
		t.next();
		const items = groups.service(t.next(), family);
		const srcs = readEnd(t, family, notes, groups);
		const dsts = readEnd(t, family, notes, groups);
		readOptions(t, null, family, state);
		const marked = readDscp(state, family);
		if (!items.length) return reject('Its service group has no entries, so the line matches nothing.');
		return { boxes: product(items, srcs, dsts, ALL_STATES, marked.dscp), notes, ...state, layer4: true, dscp: marked.text };
	}

	const proto = readProtocol(t.next(), family);
	const ported = proto.number === 6 || proto.number === 17;
	const srcs = readEnd(t, family, notes, groups);
	const sports = ported ? readPorts(t, proto.number!, groups) : [ALL_PORTS];
	const dsts = readEnd(t, family, notes, groups);
	const dports = ported ? readPorts(t, proto.number!, groups) : [ALL_PORTS];
	const icmp = proto.number === 1 || proto.number === 58 ? icmpMatch(t, family) : ALL_ICMP;
	if (!ported && PORT_OPERATORS.includes(t.peekLower() ?? '')) return reject(`Ports only apply to TCP and UDP, not to ${words[0]}.`);
	readOptions(t, proto.number, family, state);
	const marked = readDscp(state, family);
	if (!sports.length || !dports.length) return reject('Its port group has no ports, so the line matches nothing.');
	// Written, not only narrowed: "range 0 65535" is every port, and a fragment still has none.
	const layer4 = icmp !== ALL_ICMP || words.some((w) => LAYER4_WORDS.includes(w.toLowerCase()));
	return { boxes: product([{ proto: { lo: proto.lo, hi: proto.hi }, sports, dports, icmp }], srcs, dsts, state.est, marked.dscp), notes, ...state, layer4, dscp: marked.text };
}
