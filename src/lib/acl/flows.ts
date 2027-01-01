// A list of flows against an access list, for a firewall request: each line names a source, a
// destination, a protocol and its ports, and the answer is what the list does with all of that
// traffic. A flow can be a whole network, so it is walked through the lines as boxes (space.ts), not
// as one packet, and a flow that is only partly permitted is said to be so.
//
// What a flow leaves out is not assumed away: without a source port it is every source port, and
// without a DSCP a line that matches by DSCP is one that may decide. One thing is assumed, and the page
// says it: a TCP flow is a new connection, without ACK or RST, unless it says "established".
// Tests: tests/acl-flows.test.ts.
import { parseAddress } from '../ip';
import { readDscpValue } from './analyze';
import { apart, changeWords, described } from './compare';
import { icmpMatch, portNumber } from './fields';
import type { Acl, Action } from './model';
import { PROTOCOLS } from './names';
import { ALL_COS, ALL_DSCP, ALL_ICMP, ALL_PORTS, ALL_PROTOCOLS, ALL_STATES, ANY, type Box, type Family, type Interval, type Pattern, TooComplex, interBoxes, intersects, maskOf, overlaps, prefixPattern, subtract } from './space';
import { Reject, Tokens, isDotted, isNumber, reject } from './tokens';

export const MAX_FLOWS = 1000;

export interface Flow {
	// Null when both ends are "any", which either family has.
	family: Family | null;
	boxes: Box[];
	// A DSCP was given, so lines that match by it can be decided.
	dscp: boolean;
	notes: string[];
}

export interface FlowPart {
	// The line that decides this part of the flow.
	index: number;
	action: Action;
	// The part in words, when the flow has more than one answer.
	traffic: string[];
}

export interface FlowResult {
	// 1-based line in the box of flows.
	line: number;
	text: string;
	verdict: 'permit' | 'deny' | 'partly' | 'cannot tell' | 'not read';
	parts: FlowPart[];
	// Lines that could decide some of the flow the other way, and why that is not known.
	pending: { index: number; why: string }[];
	notes: string[];
}

// Names people write in a request that Cisco has no keyword for.
const SERVICES: Record<string, number> = { http: 80, https: 443, ssh: 22, rdp: 3389, dns: 53 };
const PROTOCOL_WORDS: Record<string, number> = { ...PROTOCOLS, icmpv6: 58, icmp6: 58 };
// Words that say nothing by themselves.
const FILLER = /^(?:host|eq|port|ports|and|permit|allow|->|=>|→|-+>|>)$/i;

export const flowLines = (text: string) =>
	text.split(/\r\n?|\n/).flatMap((raw, i) => {
		const line = raw.split(/[#!]/)[0].trim();
		return line ? [{ line: i + 1, text: line }] : [];
	});

// "255.255.255.0" or "0.0.0.255" after an address, as a prefix length; null when it is neither.
function maskLength(word: string | undefined): number | null {
	if (!isDotted(word) || !/^(?:255|0)\./.test(word!)) return null;
	const value = parseAddress(word!)?.value;
	if (value === undefined || value === 0n) return null;
	const mask = word!.startsWith('255.') ? value : ~value & maskOf(4);
	const wildcard = ~mask & maskOf(4);
	return (wildcard & (wildcard + 1n)) === 0n ? 32 - (wildcard ? wildcard.toString(2).length : 0) : null;
}

function interval(word: string, protocol: number): Interval | null {
	const ends = /^(\d+)-(\d+)$/.exec(word);
	const number = (text: string) => portNumber(text, protocol) ?? (Object.hasOwn(SERVICES, text.toLowerCase()) ? SERVICES[text.toLowerCase()] : null);
	if (!ends) {
		const port = number(word);
		return port === null ? null : { lo: port, hi: port };
	}
	const [lo, hi] = [number(ends[1]), number(ends[2])];
	if (lo === null || hi === null) return null;
	return lo <= hi ? { lo, hi } : reject(`The port range ${word} runs backwards.`);
}

// Ports as ranges that do not overlap: "443 443 400-500" is one.
function union(ports: Interval[]): Interval[] {
	const out: Interval[] = [];
	for (const p of [...ports].sort((a, b) => a.lo - b.lo)) {
		const last = out.at(-1);
		if (last && p.lo <= last.hi + 1) last.hi = Math.max(last.hi, p.hi);
		else out.push({ ...p });
	}
	return out;
}

// Reads one flow, or says why it cannot be read. The order of the words is free, except that the source
// comes before the destination: "10.1.0.0/16 192.0.2.10 tcp 443", "tcp 10.1.1.5 -> 192.0.2.10:443",
// "10.1.1.5, 192.0.2.10, tcp/80, tcp/443".
export function parseFlow(text: string): Flow | string {
	try {
		return read(text);
	} catch (error) {
		if (error instanceof Reject) return error.message;
		throw error;
	}
}

function read(text: string): Flow {
	const words = text
		.replace(/["']/g, '')
		.replace(/(\d)\s+(?:-|–|to)\s+(?=\d+(?:[\s,;]|$))/gi, '$1-')
		.split(/[\s,;|]+/)
		.filter((word) => word && !/^(?:-|–)$/.test(word));
	const t = new Tokens(words);
	const ends: { src?: Pattern; dst?: Pattern } = {};
	let family: Family | null = null;
	let protocol: number | 'ip' | null = null;
	let established = false;
	let dscp: number | null = null;
	const notes: string[] = [];
	// Ports and ICMP messages, read once the protocol is known.
	const ports: { sport: string[]; dport: string[] } = { sport: [], dport: [] };
	let side: 'sport' | 'dport' = 'dport';
	let next: 'src' | 'dst' | null = null;

	const setProtocol = (to: number | 'ip') => {
		if (protocol !== null && protocol !== to) reject('The line has two protocols. Give each its own line.');
		protocol = to;
	};
	const setEnd = (pattern: Pattern, word: string) => {
		const at = next ?? (ends.src ? 'dst' : 'src');
		if (ends[at]) reject(`“${word}” is one address too many: a flow has one source and one destination. Give each pair its own line.`);
		ends[at] = pattern;
		next = null;
	};
	const address = (word: string): boolean => {
		if (/^any[46]?$/i.test(word)) {
			setEnd(ANY, word);
			if (/\d$/.test(word)) setFamily(Number(word.at(-1)) as Family);
			return true;
		}
		if (/^\d+(?:\.\d+){3}\s*[-–]\s*\d+/.test(word)) reject(`Write the range ${word} as one or more prefixes, each on its own line.`);
		const withPort = /^(\d+(?:\.\d+){3}):(\d+)$/.exec(word);
		const [host, length, ...more] = (withPort?.[1] ?? word).split('/');
		const parsed = parseAddress(host);
		if (!parsed || more.length) return false;
		const bits = parsed.family === 4 ? 32 : 128;
		let size = bits;
		if (length !== undefined) {
			if (!/^\d{1,3}$/.test(length) || Number(length) > bits) reject(`“${word}” has no prefix length this tool can read.`);
			size = Number(length);
		} else if (parsed.family === 4) {
			if (parsed.value === 0n) reject('Write “any” for every address, not 0.0.0.0.');
			const mask = maskLength(t.peek());
			if (mask !== null) {
				size = mask;
				t.next();
			}
		}
		setFamily(parsed.family);
		const pattern = prefixPattern(parsed.value, size, parsed.family);
		if (pattern.value !== parsed.value) notes.push(`${host}/${size} has host bits set, so its whole network is tested.`);
		setEnd(pattern, word);
		if (withPort) ports[ends.dst ? 'dport' : 'sport'].push(withPort[2]);
		return true;
	};
	const setFamily = (to: Family) => {
		if (family !== null && family !== to) reject('The source and the destination are of different IP versions.');
		family = to;
	};

	while (!t.done()) {
		const word = t.next()!;
		const lower = word.toLowerCase();
		if (FILLER.test(word)) continue;
		if (lower === 'from' || lower === 'to') next = lower === 'from' ? 'src' : 'dst';
		else if (lower === 'deny' || lower === 'block') reject(`A flow is traffic to test, so it has no “${word}”.`);
		else if (lower === 'sport' || lower === 'dport') side = lower;
		else if (lower === 'range' && isNumber(t.peek()) && isNumber(t.peek(1))) ports[side].push(`${t.next()}-${t.next()}`);
		else if (lower === 'established' || lower === 'est') established = true;
		else if (lower === 'dscp') dscp = readDscpValue(t.next() ?? '') ?? reject('The DSCP must be 0 to 63 or a name such as ef.');
		else if (lower === 'ip' || lower === 'ipv6') {
			setProtocol('ip');
			if (lower === 'ipv6') setFamily(6);
		} else if (/^proto(?:col)?$/.test(lower) && isNumber(t.peek())) {
			const number = Number(t.next());
			setProtocol(number <= 255 ? number : reject('The protocol number must be 0 to 255.'));
		} else if (/^tcp[/+&]udp$|^udp[/+&]tcp$/.test(lower)) reject('The line has two protocols. Give each its own line.');
		else if (Object.hasOwn(PROTOCOL_WORDS, lower)) setProtocol(PROTOCOL_WORDS[lower]);
		else {
			// "tcp/443", "443/tcp", "udp:53".
			const joined = /^(tcp|udp)[/:_-](\S+)$/i.exec(word) ?? /^(\S+)\/(tcp|udp)$/i.exec(word);
			if (joined) {
				const first = /^(?:tcp|udp)$/i.test(joined[1]);
				setProtocol(PROTOCOLS[joined[first ? 1 : 2].toLowerCase()]);
				ports[side].push(joined[first ? 2 : 1]);
			} else if (!address(word)) ports[side].push(word);
		}
	}

	if (!ends.src || !ends.dst) {
		const odd = ports.dport.find((word) => !isNumber(word) && !/^\d+-\d+$/.test(word));
		reject(odd ? `“${odd}” is not an address, a protocol or a port this tool knows. Host names are not looked up.` : `The line has no ${ends.src ? 'destination' : 'source'} address.`);
	}
	if (protocol === null) reject('The line has no protocol. Add one, such as tcp, udp, icmp or ip.');
	// Cisco names ICMPv6 "icmp" in an IPv6 list.
	if (protocol === 1 && family === 6) protocol = 58;
	if (protocol === 58 && family === 4) reject('ICMPv6 is not used between IPv4 addresses.');
	if (protocol === 58) family = 6;
	if (established && protocol !== 6) reject('“established” only applies to TCP.');

	const number = protocol as unknown as number | 'ip';
	let sports = [ALL_PORTS];
	let dports = [ALL_PORTS];
	let icmp: Interval = ALL_ICMP;
	if (number === 6 || number === 17) {
		const all = (from: string[]) =>
			from.length ? union(from.map((word) => interval(word, number) ?? reject(`“${word}” is not a ${number === 6 ? 'TCP' : 'UDP'} port number or name.`))) : [ALL_PORTS];
		sports = all(ports.sport);
		dports = all(ports.dport);
	} else if (number === 1 || number === 58) {
		const message = new Tokens([...ports.sport, ...ports.dport].map((word) => (/^ping$/i.test(word) ? (number === 1 ? 'echo' : 'echo-request') : word)));
		icmp = icmpMatch(message, number === 1 ? 4 : 6);
		if (!message.done()) reject(`“${message.peek()}” is not an ICMP type, code or name this tool knows.`);
	} else if (ports.sport.length || ports.dport.length) {
		const word = [...ports.sport, ...ports.dport][0];
		reject(isNumber(word) ? `Only tcp and udp have ports, so “${word}” cannot be read.` : `“${word}” is not a word this tool knows.`);
	}
	const base = {
		proto: number === 'ip' ? ALL_PROTOCOLS : { lo: number, hi: number },
		src: ends.src!,
		dst: ends.dst!,
		icmp,
		// "ip" holds TCP too, so there as well a new connection.
		est: number === 6 || number === 'ip' ? (established ? { lo: 1, hi: 1 } : { lo: 0, hi: 0 }) : ALL_STATES,
		dscp: dscp === null ? ALL_DSCP : { lo: dscp, hi: dscp },
		cos: ALL_COS,
	};
	return { family, boxes: sports.flatMap((sport) => dports.map((dport): Box => ({ ...base, sport, dport }))), dscp: dscp !== null, notes };
}

// What the list does with a flow: first match, for every packet of it at once.
export function testFlow(acl: Acl, flow: Flow): Pick<FlowResult, 'verdict' | 'parts' | 'pending'> {
	let left = flow.boxes;
	const decided: { index: number; action: Action; hit: Box[] }[] = [];
	// Lines that may take some of the flow first, with what they could take.
	const waiting: { index: number; action: Action | null; could: Box[]; why: string; matters: boolean }[] = [];
	for (let index = 0; index < acl.entries.length && left.length; index++) {
		const entry = acl.entries[index];
		if (entry.rejected) continue;
		const wait = (could: Box[], why: string) => waiting.push({ index, action: entry.unclear ? null : entry.action, could, why, matters: !!entry.unclear });
		if (!entry.boxes) {
			const p = entry.protocols;
			const could = p ? left.filter((box) => box.proto.lo <= p.hi && p.lo <= box.proto.hi) : left;
			if (could.length) wait(could, 'was not analyzed');
			continue;
		}
		// Without a DSCP in the flow, a line that matches by it may or may not take the traffic.
		const byDscp = !flow.dscp && !!entry.dscp;
		const boxes = byDscp ? entry.boxes.map((box) => ({ ...box, dscp: ALL_DSCP })) : entry.boxes;
		if (!overlaps(left, boxes)) continue;
		const whole = apart(boxes);
		const hit = left.flatMap((a) => whole.filter((b) => intersects(a, b)).map((b) => interBoxes(a, b)!));
		if (byDscp || entry.conditions.length) {
			wait(hit, `matches only ${[...(byDscp ? [`with ${entry.dscp}`] : []), ...(entry.conditions.length ? [`while a condition holds (${entry.conditions.join(', ')})`] : [])].join(' and ')}`);
			continue;
		}
		decided.push({ index, action: entry.action, hit });
		// A line that may come first is of no consequence where this one does the same.
		for (const w of waiting) if (!w.matters && w.action !== entry.action && overlaps(w.could, hit)) w.matters = true;
		left = subtract(left, whole);
	}
	const pending = waiting.filter((w) => w.matters).map(({ index, why }) => ({ index, why }));
	const mixed = new Set(decided.map((d) => d.action)).size > 1;
	// Every packet of the flow is in the same TCP state and CoS, which its words need not repeat.
	const say = (hit: Box[]) => {
		const { traffic, except } = changeWords(described(hit.map((box) => ({ ...box, est: ALL_STATES }))), acl.family);
		return [...traffic, ...except.map((text) => `except ${text}`)];
	};
	const parts = decided.map(({ index, action, hit }) => ({ index, action, traffic: mixed ? say(hit) : [] }));
	return { verdict: pending.length ? 'cannot tell' : mixed ? 'partly' : decided[0].action, parts, pending };
}

export function testFlows(acl: Acl, lines: { line: number; text: string }[]): FlowResult[] {
	return lines.map(({ line, text }) => {
		const none = { line, text, parts: [], pending: [] };
		const flow = parseFlow(text);
		if (typeof flow === 'string') return { ...none, verdict: 'not read', notes: [flow] };
		if (flow.family !== null && flow.family !== acl.family) return { ...none, verdict: 'not read', notes: [`This is an IPv${flow.family} flow and ${acl.name} is an IPv${acl.family} list.`] };
		try {
			return { line, text, ...testFlow(acl, flow), notes: flow.notes };
		} catch (error) {
			if (!(error instanceof TooComplex)) throw error;
			return { ...none, verdict: 'cannot tell', notes: ['The flow overlaps too many lines to work out exactly. Split it into smaller ones.'] };
		}
	});
}

// --- Words

export const VERDICT_WORD: Record<FlowResult['verdict'], string> = { permit: 'permit', deny: 'deny', partly: 'partly', 'cannot tell': 'cannot tell', 'not read': 'not read' };

// "seq 10: permit tcp any any eq 443", or that the router adds the line.
export function flowLineWords(acl: Acl, index: number): { by: string; text: string } {
	const entry = acl.entries[index];
	if (entry.empty) return { by: 'No line, as an empty list permits everything', text: '' };
	const text = entry.text.trim().replace(/^access-list\s+\d+\s+/i, '').replace(/^(?:sequence\s+)?\d+\s+/i, '');
	return entry.implicit ? { by: 'The line the router adds at the end', text } : { by: `seq ${entry.seq}`, text };
}

export function flowsSummary(results: FlowResult[]): string {
	const count = (verdict: FlowResult['verdict']) => results.filter((r) => r.verdict === verdict).length;
	const words: [FlowResult['verdict'], string][] = [['permit', 'permitted'], ['deny', 'denied'], ['partly', 'partly permitted'], ['cannot tell', 'cannot tell'], ['not read', 'not read']];
	return `${words.flatMap(([verdict, text]) => (count(verdict) || verdict === 'permit' || verdict === 'deny' ? [`${count(verdict).toLocaleString('en')} ${text}`] : [])).join(', ')}.`;
}

// As text, for the change ticket the flows came from.
export function flowsText(acl: Acl, results: FlowResult[]): string {
	const line = (index: number) => {
		const { by, text } = flowLineWords(acl, index);
		return text ? `${by}: ${text}` : by;
	};
	const rows = results.flatMap(({ text, verdict, parts, pending, notes }) => [
		`${VERDICT_WORD[verdict]}: ${text}`,
		...pending.map(({ index, why }) => `  ${line(index)} ${why}, and could decide first`),
		...(pending.length && parts.length ? ['  Otherwise:'] : []),
		...parts.flatMap((part) => [`  ${parts.length > 1 ? `${part.action} by ` : ''}${line(part.index)}`, ...part.traffic.map((t) => `    ${t}`)]),
		...notes.map((note) => `  ${note}`),
	]);
	return [`${acl.name}: ${flowsSummary(results)}`, '', ...rows].join('\n');
}
