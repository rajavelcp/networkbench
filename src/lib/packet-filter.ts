// Wireshark display filters for the packet decoder: read, said back in plain words, and tested
// against decoded packets, naming the header each match came from.
//
// The syntax is a subset of Wireshark's own, written from the wireshark-filter(4) manual page
// for version 4.4, so a filter pastes both ways:
// - "and" / "&&", "or" / "||", "not" / "!", parentheses; "not" binds tighter than "and", and
//   "and" tighter than "or".
// - == != ~= === !== < > <= >=, the word forms (eq ne gt lt ge le, any_eq all_ne any_ne all_eq),
//   and "in {…}" with commas between the members (a space alone was refused in 4.0) and ".."
//   ranges.
// - The layer operator, ip.src#2 (Wireshark 4.0): the field in the second IPv4 header only.
// - A field that occurs more than once (two IP headers in a tunnel, the header an ICMP error
//   quotes, ip.addr holding both addresses): == and the ordering operators hold when any
//   occurrence does; != when the field is there and no occurrence is equal; ~= and !== when some
//   occurrence differs; === when every occurrence is equal. A packet without the field matches
//   none of them, != included: checked in Wireshark on 2026-12-10 (tcp.port != 443 left out the
//   UDP, ICMP and ARP packets). "not tcp.port == 443" is the way to include them.
// - A bare field tests whether the field is there: tcp.flags.syn is every TCP packet.
// Anything else is refused with its reason, never half-applied.
//
// Values come from the bytes, at each header's fixed offsets, never from the decoder's display
// strings. Where Wireshark would decode something this decoder does not, or may decode it
// differently, the answer is "cannot tell" (null), with the reason, never a guess:
// - a header cut short by the capture, except TCP and UDP, whose fields are read as far as the
//   bytes go and are missing after that, as Wireshark reads the 8 bytes an ICMP error quotes
//   (checked 2026-12-10: tcp.flags.syn left out such a packet);
// - anything inside a fragment, as Wireshark decodes it on the frame that completes the packet;
// - what UDP carries when this decoder chose it by another port than Wireshark would (Wireshark
//   tries the lower of the two ports first), and mDNS and LLMNR on 5353 and 5355;
// - DNS over TCP, which this decoder does not read;
// - an MPLS payload that is not IP.
// Checked in Wireshark on 2026-12-10: "and" binds tighter than "or" ("udp or tcp and ip.src ==
// X" showed the UDP packets), and the two readings above.

import { type Family, bitsOf, formatAddress, maskFromPrefix, parseAddress } from './ip';
import { formatMac } from './mac';
import type { Packet } from './packet';
import { type Role, layerRoles } from './packet-explain';

/* ---------- What the filter knows ---------- */

type Kind = 'uint' | 'bool' | 'ipv4' | 'ipv6' | 'mac' | 'string';

interface ProtocolInfo {
	// What one of it is called in a sentence, with its article.
	noun: string;
	an: boolean;
}

// The protocols a bare name tests for, with what they are called in the reading.
const PROTOCOLS: Record<string, ProtocolInfo> = {
	eth: { noun: 'Ethernet header', an: true },
	vlan: { noun: '802.1Q VLAN tag', an: true },
	arp: { noun: 'ARP message', an: true },
	ip: { noun: 'IPv4 header', an: true },
	ipv6: { noun: 'IPv6 header', an: true },
	icmp: { noun: 'ICMP message', an: true },
	icmpv6: { noun: 'ICMPv6 message', an: true },
	tcp: { noun: 'TCP header', an: false },
	udp: { noun: 'UDP header', an: false },
	dns: { noun: 'DNS message', an: false },
	dhcp: { noun: 'DHCP message', an: false },
	vxlan: { noun: 'VXLAN header', an: false },
	gre: { noun: 'GRE header', an: false },
	erspan: { noun: 'ERSPAN header', an: true },
	esp: { noun: 'ESP header', an: true },
	mpls: { noun: 'MPLS label stack', an: true },
	stp: { noun: 'spanning tree BPDU', an: false },
	cdp: { noun: 'CDP message', an: false },
	lldp: { noun: 'LLDP message', an: true },
	lacp: { noun: 'LACP message', an: true },
};

interface FieldInfo {
	proto: string;
	kind: Kind;
	// Largest value, for whole numbers.
	max?: number;
	// Written in hex in the reading and the matches.
	hex?: number;
	// What it is called, after "with a", "with an" (an) or "with the" (the).
	noun: string;
	an?: boolean;
	the?: boolean;
	// Every header of its protocol has it, so testing for it alone tests for the protocol.
	always?: boolean;
}

export const FIELDS: Record<string, FieldInfo> = {
	'frame.number': { proto: 'frame', kind: 'uint', max: 0xffffffff, noun: 'packet number', the: true, always: true },
	'eth.src': { proto: 'eth', kind: 'mac', noun: 'source address', always: true },
	'eth.dst': { proto: 'eth', kind: 'mac', noun: 'destination address', always: true },
	'eth.addr': { proto: 'eth', kind: 'mac', noun: 'source or destination address', always: true },
	'eth.type': { proto: 'eth', kind: 'uint', max: 0xffff, hex: 4, noun: 'EtherType', an: true },
	'vlan.id': { proto: 'vlan', kind: 'uint', max: 4095, noun: 'VLAN ID', always: true },
	'ip.src': { proto: 'ip', kind: 'ipv4', noun: 'source address', always: true },
	'ip.dst': { proto: 'ip', kind: 'ipv4', noun: 'destination address', always: true },
	'ip.addr': { proto: 'ip', kind: 'ipv4', noun: 'source or destination address', always: true },
	'ip.proto': { proto: 'ip', kind: 'uint', max: 255, noun: 'protocol number', always: true },
	'ip.ttl': { proto: 'ip', kind: 'uint', max: 255, noun: 'TTL', always: true },
	'ip.dsfield.dscp': { proto: 'ip', kind: 'uint', max: 63, noun: 'DSCP value', always: true },
	'ipv6.src': { proto: 'ipv6', kind: 'ipv6', noun: 'source address', always: true },
	'ipv6.dst': { proto: 'ipv6', kind: 'ipv6', noun: 'destination address', always: true },
	'ipv6.addr': { proto: 'ipv6', kind: 'ipv6', noun: 'source or destination address', always: true },
	'ipv6.nxt': { proto: 'ipv6', kind: 'uint', max: 255, noun: 'next header number', always: true },
	'ipv6.hlim': { proto: 'ipv6', kind: 'uint', max: 255, noun: 'hop limit', always: true },
	'tcp.srcport': { proto: 'tcp', kind: 'uint', max: 65535, noun: 'source port', always: true },
	'tcp.dstport': { proto: 'tcp', kind: 'uint', max: 65535, noun: 'destination port', always: true },
	'tcp.port': { proto: 'tcp', kind: 'uint', max: 65535, noun: 'source or destination port', always: true },
	'tcp.flags.syn': { proto: 'tcp', kind: 'bool', noun: 'SYN flag', the: true, always: true },
	'tcp.flags.ack': { proto: 'tcp', kind: 'bool', noun: 'ACK flag', the: true, always: true },
	'tcp.flags.fin': { proto: 'tcp', kind: 'bool', noun: 'FIN flag', the: true, always: true },
	'tcp.flags.reset': { proto: 'tcp', kind: 'bool', noun: 'RST flag', the: true, always: true },
	'tcp.flags.push': { proto: 'tcp', kind: 'bool', noun: 'PSH flag', the: true, always: true },
	'udp.srcport': { proto: 'udp', kind: 'uint', max: 65535, noun: 'source port', always: true },
	'udp.dstport': { proto: 'udp', kind: 'uint', max: 65535, noun: 'destination port', always: true },
	'udp.port': { proto: 'udp', kind: 'uint', max: 65535, noun: 'source or destination port', always: true },
	'icmp.type': { proto: 'icmp', kind: 'uint', max: 255, noun: 'type', always: true },
	'icmp.code': { proto: 'icmp', kind: 'uint', max: 255, noun: 'code', always: true },
	'icmpv6.type': { proto: 'icmpv6', kind: 'uint', max: 255, noun: 'type', always: true },
	'icmpv6.code': { proto: 'icmpv6', kind: 'uint', max: 255, noun: 'code', always: true },
	'vxlan.vni': { proto: 'vxlan', kind: 'uint', max: 0xffffff, noun: 'VNI', always: true },
	'esp.spi': { proto: 'esp', kind: 'uint', max: 0xffffffff, hex: 8, noun: 'SPI', an: true, always: true },
	'dns.id': { proto: 'dns', kind: 'uint', max: 0xffff, hex: 4, noun: 'transaction ID', always: true },
	'dns.flags.response': { proto: 'dns', kind: 'bool', noun: 'response flag', the: true, always: true },
	'dns.qry.name': { proto: 'dns', kind: 'string', noun: 'query name' },
};

// The decoder's name for each field (`packet.ts`), by the order of its values in
// `packetFacts`: eth.addr holds the destination, then the source. Lets the page mark the row
// that matched in the Fields view.
export const DECODER_FIELDS: Record<string, string[]> = {
	'eth.src': ['Source'],
	'eth.dst': ['Destination'],
	'eth.addr': ['Destination', 'Source'],
	'eth.type': ['EtherType'],
	'vlan.id': ['VLAN'],
	'ip.src': ['Source'],
	'ip.dst': ['Destination'],
	'ip.addr': ['Source', 'Destination'],
	'ip.proto': ['Protocol'],
	'ip.ttl': ['Time to live'],
	'ip.dsfield.dscp': ['DSCP'],
	'ipv6.src': ['Source'],
	'ipv6.dst': ['Destination'],
	'ipv6.addr': ['Source', 'Destination'],
	'ipv6.nxt': ['Next header'],
	'ipv6.hlim': ['Hop limit'],
	'tcp.srcport': ['Source port'],
	'tcp.dstport': ['Destination port'],
	'tcp.port': ['Source port', 'Destination port'],
	'tcp.flags.syn': ['Flags'],
	'tcp.flags.ack': ['Flags'],
	'tcp.flags.fin': ['Flags'],
	'tcp.flags.reset': ['Flags'],
	'tcp.flags.push': ['Flags'],
	'udp.srcport': ['Source port'],
	'udp.dstport': ['Destination port'],
	'udp.port': ['Source port', 'Destination port'],
	'icmp.type': ['Type'],
	'icmp.code': ['Code'],
	'icmpv6.type': ['Type'],
	'icmpv6.code': ['Code'],
	'vxlan.vni': ['VNI'],
	'esp.spi': ['SPI'],
	'dns.id': ['Transaction ID'],
	'dns.flags.response': ['Message'],
	// The decoder shows the first question only.
	'dns.qry.name': ['Question'],
};

// Fields this filter does not read, with why, for the ones people are likely to try.
const REFUSED: [RegExp, string][] = [
	[/^(tcp|udp)\.stream$/, 'Wireshark numbers each conversation itself as it reads the whole capture; this filter does not number them yet.'],
	[/^tcp\.analysis\./, 'Wireshark works these out by following the whole conversation (retransmissions, lost segments, window problems); this filter reads one packet at a time.'],
	[/^frame\.(len|cap_len)$/, 'The length on the wire is not kept for every packet here: a hex dump does not have it, and the link header of a capture file is taken off.'],
	[/^frame\.time/, 'Packet times are not read yet.'],
	[/^_ws\./, 'Wireshark’s own columns and expert notes are not available here.'],
	[/^(tls|ssl|http|http2|quic)(\.|$)/, 'Wireshark finds these by reassembling TCP and by port preferences, which this decoder does not do, so it could not say the same.'],
	[/^(ieee8021ad)(\.|$)/, 'An 802.1ad outer tag is not read by this filter.'],
];

// tcpdump's words, which people type into a display filter by habit.
const CAPTURE_WORDS = new Set(['host', 'net', 'port', 'portrange', 'src', 'dst', 'ether', 'ip6', 'proto', 'less', 'greater']);

export const SUPPORTED_PROTOCOLS = Object.keys(PROTOCOLS);
export const SUPPORTED_FIELDS = Object.keys(FIELDS);

/* ---------- Reading the filter ---------- */

type Value = number | bigint | string;

interface Net {
	value: bigint;
	prefix: number;
}

// One value, or a range of them in a set.
type Literal = { lo: Value | Net; hi?: Value };

type Op = 'present' | 'eq' | 'all_ne' | 'any_ne' | 'all_eq' | 'lt' | 'le' | 'gt' | 'ge' | 'in';

export interface Test {
	k: 'test';
	// A field name, or a protocol name when `proto` is set.
	name: string;
	proto: boolean;
	layer?: number;
	op: Op;
	values: Literal[];
}

export type Node = Test | { k: 'and' | 'or'; items: Node[] } | { k: 'not'; item: Node };

export type Parsed = { ok: true; filter: Node } | { ok: false; error: string; start: number; end: number };

interface Token {
	t: string;
	text: string;
	start: number;
	end: number;
}

const OPS: Record<string, Op> = {
	'==': 'eq',
	eq: 'eq',
	any_eq: 'eq',
	'!=': 'all_ne',
	ne: 'all_ne',
	all_ne: 'all_ne',
	'~=': 'any_ne',
	'!==': 'any_ne',
	any_ne: 'any_ne',
	'===': 'all_eq',
	all_eq: 'all_eq',
	'<': 'lt',
	lt: 'lt',
	'<=': 'le',
	le: 'le',
	'>': 'gt',
	gt: 'gt',
	'>=': 'ge',
	ge: 'ge',
};

class FilterError extends Error {
	constructor(
		message: string,
		readonly start: number,
		readonly end: number,
	) {
		super(message);
	}
}

const WORD = /[A-Za-z0-9_:\-/.]/;

function tokenize(text: string): Token[] {
	const tokens: Token[] = [];
	let at = 0;
	while (at < text.length) {
		const ch = text[at];
		if (/\s/.test(ch)) {
			at++;
			continue;
		}
		const start = at;
		if (ch === '"') {
			let value = '';
			at++;
			for (;;) {
				if (at >= text.length) throw new FilterError('This string has no closing double quote.', start, text.length);
				if (text[at] === '"') break;
				if (text[at] === '\\') {
					const next = text[at + 1];
					if (next !== '"' && next !== '\\') throw new FilterError('Only \\" and \\\\ are read inside a string here.', at, at + 2);
					value += next;
					at += 2;
					continue;
				}
				value += text[at++];
			}
			at++;
			tokens.push({ t: 'string', text: value, start, end: at });
			continue;
		}
		const op = ['===', '!==', '==', '!=', '~=', '<=', '>=', '&&', '||', '^^', '..', '<', '>', '!', '(', ')', '{', '}', ',', '#', '[', ']', '~', '&', '|', '+', '*', '%', '$'].find((o) => text.startsWith(o, at));
		if (op) {
			at += op.length;
			tokens.push({ t: op, text: op, start, end: at });
			continue;
		}
		if (WORD.test(ch)) {
			// A word runs until a character that cannot be in a name or value, or "..".
			while (at < text.length && WORD.test(text[at]) && !text.startsWith('..', at)) at++;
			tokens.push({ t: 'word', text: text.slice(start, at), start, end: at });
			continue;
		}
		throw new FilterError(`“${ch}” cannot be read here.`, at, at + 1);
	}
	return tokens;
}

const NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

// What a name that is not supported is, and why.
function refusal(name: string): string {
	for (const [pattern, reason] of REFUSED) if (pattern.test(name)) return `“${name}” is not read here. ${reason}`;
	if (CAPTURE_WORDS.has(name)) {
		return `“${name}” is tcpdump’s capture filter syntax. A display filter names the field: ip.addr == 192.0.2.1, tcp.port == 443, ip.src == 10.0.0.0/8.`;
	}
	if (/^(AND|OR|NOT|And|Or|Not)$/.test(name)) return `Write “${name.toLowerCase()}” in lower case.`;
	const proto = name.split('.')[0];
	const known = SUPPORTED_FIELDS.filter((f) => f.startsWith(`${proto}.`));
	if (known.length) return `“${name}” is not a field this filter reads. Of ${proto}, it reads ${list(known)}.`;
	return `“${name}” is not a field or protocol this filter reads.`;
}

function list(items: string[], last = 'and'): string {
	return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} ${last} ${items.at(-1)}`;
}

function parseNumber(token: Token, info: FieldInfo, name: string): number {
	const text = token.text;
	let value: number;
	if (/^0x[0-9a-f]+$/i.test(text)) value = parseInt(text.slice(2), 16);
	else if (/^(0|[1-9]\d*)$/.test(text)) value = Number(text);
	else if (/^0\d+$/.test(text)) throw new FilterError(`Wireshark reads a number with a leading zero, such as ${text}, as octal. Write it without the zero, or in hex after 0x.`, token.start, token.end);
	else throw new FilterError(`${name} takes a whole number, not “${text}”.`, token.start, token.end);
	if (value > (info.max ?? 0xffffffff)) throw new FilterError(`${name} is at most ${info.max}.`, token.start, token.end);
	return value;
}

function parseValue(token: Token, info: FieldInfo, name: string): Value | Net {
	if (info.kind === 'string') {
		if (token.t !== 'string') throw new FilterError(`Write the name in double quotes: ${name} == "example.com".`, token.start, token.end);
		return token.text;
	}
	if (token.t === 'string') throw new FilterError(`Write the value without quotes.`, token.start, token.end);
	if (token.t !== 'word') throw new FilterError(`A value should come here.`, token.start, token.end);
	if (FIELDS[token.text] || PROTOCOLS[token.text]) throw new FilterError('Comparing one field with another is not supported here: compare a field with a value.', token.start, token.end);
	const text = token.text;
	switch (info.kind) {
		case 'uint':
			return parseNumber(token, info, name);
		case 'bool': {
			const lower = text.toLowerCase();
			if (lower === '1' || lower === 'true') return 1;
			if (lower === '0' || lower === 'false') return 0;
			throw new FilterError(`${name} is a flag: compare it with 1 or 0.`, token.start, token.end);
		}
		case 'ipv4':
		case 'ipv6': {
			const family: Family = info.kind === 'ipv4' ? 4 : 6;
			const [address, length, extra] = text.split('/');
			const parsed = parseAddress(address);
			if (extra !== undefined || !parsed || parsed.family !== family) {
				if (/[g-z]/i.test(address) && !address.includes(':')) {
					throw new FilterError(`Write an address, not a name: Wireshark would look “${address}” up in DNS, which this filter does not do.`, token.start, token.end);
				}
				throw new FilterError(`${name} takes an IPv${family} address${family === 4 ? ', such as 192.0.2.1 or 10.0.0.0/8' : ', such as 2001:db8::1 or 2001:db8::/32'}.`, token.start, token.end);
			}
			const bits = bitsOf(family);
			if (length === undefined) return { value: parsed.value, prefix: bits };
			if (!/^(0|[1-9]\d*)$/.test(length) || Number(length) > bits) throw new FilterError(`The prefix length is 0 to ${bits}.`, token.start, token.end);
			const prefix = Number(length);
			return { value: parsed.value & maskFromPrefix(prefix, bits), prefix };
		}
		case 'mac': {
			if (!/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(text) && !/^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/i.test(text)) {
				throw new FilterError(`${name} takes a MAC address, such as 00:00:5e:00:53:01.`, token.start, token.end);
			}
			return BigInt(`0x${text.replace(/[:.-]/g, '')}`);
		}
	}
}

class Parser {
	at = 0;
	constructor(
		readonly tokens: Token[],
		readonly text: string,
	) {}

	peek(): Token | undefined {
		return this.tokens[this.at];
	}

	next(): Token {
		const token = this.tokens[this.at++];
		if (!token) throw new FilterError('The filter ends too soon.', this.text.length, this.text.length);
		return token;
	}

	is(...kinds: string[]): boolean {
		const token = this.peek();
		return !!token && kinds.includes(token.t === 'word' ? token.text : token.t);
	}

	or(): Node {
		const items = [this.and()];
		while (this.is('or', '||')) {
			this.next();
			items.push(this.and());
		}
		return items.length === 1 ? items[0] : { k: 'or', items };
	}

	and(): Node {
		const items = [this.not()];
		while (this.is('and', '&&')) {
			this.next();
			items.push(this.not());
		}
		return items.length === 1 ? items[0] : { k: 'and', items };
	}

	not(): Node {
		if (this.is('not', '!')) {
			this.next();
			return { k: 'not', item: this.not() };
		}
		return this.primary();
	}

	primary(): Node {
		const token = this.next();
		if (token.t === '(') {
			const inner = this.or();
			const close = this.peek();
			if (!close || close.t !== ')') throw new FilterError('A “(” is not closed.', token.start, close?.start ?? this.text.length);
			this.next();
			return inner;
		}
		if (token.t !== 'word') throw new FilterError(`A field or protocol should come here, such as ip.addr or tcp.`, token.start, token.end);
		if (!NAME.test(token.text)) {
			throw new FilterError(`A filter starts with a field or protocol: ip.addr == ${token.text}, for one.`, token.start, token.end);
		}
		return this.test(token);
	}

	test(token: Token): Test {
		const name = token.text;
		const proto = !!PROTOCOLS[name];
		const info = FIELDS[name];
		if (this.is('(')) throw new FilterError('Functions are not supported here.', token.start, this.peek()!.end);
		if (!proto && !info) throw new FilterError(refusal(name), token.start, token.end);
		let layer: number | undefined;
		if (this.is('#')) {
			const hash = this.next();
			const n = this.peek();
			if (n?.t === '[') throw new FilterError('Layer ranges are not supported here: name one layer, as in ip.src#2.', hash.start, n.end);
			if (!n || n.t !== 'word' || !/^[1-9]\d?$/.test(n.text)) throw new FilterError('After # comes the layer number, 1 for the outermost: ip.src#2.', hash.start, n?.end ?? hash.end);
			this.next();
			layer = Number(n.text);
		}
		if (this.is('[')) throw new FilterError('Slices are not supported here.', this.peek()!.start, this.peek()!.end);
		const after = this.peek();
		if (after && (after.t === 'word' ? ['contains', 'matches'].includes(after.text) : ['~', '&'].includes(after.t))) {
			throw new FilterError(`“${after.text}” is not supported here: compare with ==, !=, ~=, <, >, <=, >= or in.`, after.start, after.end);
		}
		if (after && (after.t === '^^' || (after.t === 'word' && after.text === 'xor'))) {
			throw new FilterError('“xor” is not supported here: write it with and, or and not.', after.start, after.end);
		}
		if (after && ['+', '*', '%', '|'].includes(after.t)) throw new FilterError('Arithmetic is not supported here.', after.start, after.end);
		if (after?.t === 'word' && after.text === 'not' && this.tokens[this.at + 1]?.text === 'in') {
			throw new FilterError(`Write it as not (${name} in {…}).`, after.start, this.tokens[this.at + 1].end);
		}
		const opToken = after && (after.t === 'word' ? after.text : after.t);
		const op = opToken === 'in' ? 'in' : opToken ? OPS[opToken] : undefined;
		if (!op) return { k: 'test', name, proto, layer, op: 'present', values: [] };
		this.next();
		if (proto) throw new FilterError(`Compare a field of ${name}, such as ${SUPPORTED_FIELDS.find((f) => f.startsWith(`${name}.`)) ?? `${name}.something`}, not the protocol itself.`, token.start, after!.end);
		const label = layer ? `${name}#${layer}` : name;
		if (op === 'in') return { k: 'test', name, proto, layer, op, values: this.set(info, label) };
		const valueToken = this.next();
		const value = parseValue(valueToken, info, label);
		if (typeof value === 'object' && !isFull(value, info) && !['eq', 'all_ne', 'any_ne', 'all_eq'].includes(op)) {
			throw new FilterError('A prefix goes only with ==, !=, ~= or ===.', valueToken.start, valueToken.end);
		}
		if ((info.kind === 'string' || info.kind === 'bool') && ['lt', 'le', 'gt', 'ge'].includes(op)) {
			throw new FilterError(`${label} is compared with ==, !=, ~= or ===, not ${opToken}.`, after!.start, after!.end);
		}
		return { k: 'test', name, proto, layer, op, values: [{ lo: value }] };
	}

	set(info: FieldInfo, name: string): Literal[] {
		const open = this.next();
		if (open.t !== '{') throw new FilterError('After “in” comes a set in braces: {80, 443}.', open.start, open.end);
		const values: Literal[] = [];
		for (;;) {
			const token = this.next();
			if (token.t === '}' && values.length) break;
			const lo = parseValue(token, info, name);
			let hi: Value | undefined;
			if (this.is('..')) {
				this.next();
				const end = this.next();
				const top = parseValue(end, info, name);
				if (typeof lo === 'object' && !isFull(lo, info)) throw new FilterError('A range goes from one value to another, without prefixes.', token.start, end.end);
				if (typeof top === 'object' && !isFull(top, info)) throw new FilterError('A range goes from one value to another, without prefixes.', token.start, end.end);
				if (info.kind === 'string' || info.kind === 'bool') throw new FilterError(`${name} takes no ranges.`, token.start, end.end);
				hi = typeof top === 'object' ? top.value : top;
			}
			values.push({ lo, hi });
			const sep = this.next();
			if (sep.t === '}') break;
			if (sep.t !== ',') throw new FilterError('Put a comma between the members of a set, as Wireshark 4.0 and later require: {80, 443}.', sep.start, sep.end);
		}
		return values;
	}
}

const isFull = (net: Net, info: FieldInfo) => net.prefix === (info.kind === 'ipv4' ? 32 : 128);

export function parseFilter(text: string): Parsed {
	try {
		const tokens = tokenize(text);
		if (!tokens.length) return { ok: false, error: 'The filter is empty.', start: 0, end: 0 };
		const parser = new Parser(tokens, text);
		const filter = parser.or();
		const rest = parser.peek();
		if (rest) {
			const message =
				rest.t === ')'
					? 'This “)” has no “(” before it.'
					: rest.t === 'word' && /^(AND|OR|NOT|And|Or|Not)$/.test(rest.text)
						? `Write “${rest.text.toLowerCase()}” in lower case.`
						: rest.t === 'word' && CAPTURE_WORDS.has(rest.text)
							? refusal(rest.text)
							: 'Join tests with and or or.';
			throw new FilterError(message, rest.start, rest.end);
		}
		return { ok: true, filter };
	} catch (error) {
		if (error instanceof FilterError) return { ok: false, error: error.message, start: error.start, end: error.end };
		throw error;
	}
}

/* ---------- What a packet holds ---------- */

interface Header {
	proto: string;
	layer: number;
	role: Role;
	// Null when the header is there but its fields cannot be read as Wireshark would.
	values: Map<string, Value[] | null> | null;
	reason?: string;
	// Cut short: its fields are read from the bytes, but the decoder does not list them.
	cut?: boolean;
}

// A place where Wireshark may decode headers this decoder did not, of these protocols ("*": any).
interface Unknown {
	protos: Set<string> | '*';
	reason: string;
}

type Entry = Header | Unknown;
const isHeader = (e: Entry): e is Header => 'proto' in e;

export interface Facts {
	entries: Entry[];
	number?: number;
}

const LAYER_PROTOCOL: Record<string, string> = {
	Ethernet: 'eth',
	'802.1Q tag': 'vlan',
	ARP: 'arp',
	RARP: 'arp',
	IPv4: 'ip',
	'Not an IPv4 header': 'ip',
	IPv6: 'ipv6',
	'Not an IPv6 header': 'ipv6',
	ICMP: 'icmp',
	ICMPv6: 'icmpv6',
	TCP: 'tcp',
	UDP: 'udp',
	DNS: 'dns',
	DHCP: 'dhcp',
	'DHCP or BOOTP': 'dhcp',
	VXLAN: 'vxlan',
	GRE: 'gre',
	'ERSPAN type II': 'erspan',
	'ERSPAN type III': 'erspan',
	ESP: 'esp',
	MPLS: 'mpls',
	'Spanning tree': 'stp',
	CDP: 'cdp',
	LLDP: 'lldp',
	LACP: 'lacp',
};

// The UDP ports at which Wireshark and this decoder read one of the filter's protocols, or a
// protocol this decoder does not tell apart.
const UDP_APPS: Record<number, string> = { 53: 'dns', 5353: 'mdns', 5355: 'llmnr', 67: 'dhcp', 68: 'dhcp', 4789: 'vxlan', 4500: 'esp' };

const REASON = {
	cut: (noun: string) => `The ${noun} is cut short in this capture, so what Wireshark reads from it cannot be told.`,
	fragment: 'This packet is a fragment. Wireshark decodes what is inside on the frame that completes the packet, and only when it has every fragment, so what it shows here cannot be told.',
	udp: 'Wireshark picks what UDP carries by the lower of its two ports first, and this decoder picked by another, so the headers inside may differ in Wireshark.',
	mdns: 'Wireshark reads UDP port 5353 as mDNS and port 5355 as LLMNR, which it may not count as DNS.',
	dnsTcp: 'This TCP segment may carry DNS, which this decoder does not read over TCP.',
	mpls: 'This MPLS payload is not an IP packet, and Wireshark may decode it as a pseudowire, which this decoder does not.',
	notIp: 'This header does not start as an IP header should, so what Wireshark reads from it cannot be told.',
};

// Reads the fields the filter knows from the packet's bytes, header by header.
export function packetFacts(packet: Packet, number?: number): Facts {
	const b = packet.bytes;
	const u16 = (at: number) => (b[at] << 8) | b[at + 1];
	const u32 = (at: number) => ((b[at] << 24) | (b[at + 1] << 16) | u16(at + 2)) >>> 0;
	const big = (at: number, length: number) => {
		let value = 0n;
		for (let i = 0; i < length; i++) value = (value << 8n) | BigInt(b[at + i]);
		return value;
	};
	const roles = layerRoles(packet);
	const entries: Entry[] = [];
	const { layers } = packet;

	for (let i = 0; i < layers.length; i++) {
		const layer = layers[i];
		const quoted = layer.name.startsWith('Original ');
		const base = quoted ? layer.name.slice('Original '.length) : layer.name;
		const s = layer.start;
		let proto = LAYER_PROTOCOL[base];
		// 0x9100 is read by Wireshark as a VLAN tag, 0x88a8 as an 802.1ad tag, which the filter does not read.
		if (base === 'QinQ outer tag') proto = s >= 2 && u16(s - 2) === 0x9100 ? 'vlan' : '';
		// Wireshark decodes what follows a fragment header on the frame that completes the packet.
		if (base === 'IPv6 fragment header' && !quoted) {
			entries.push({ protos: '*', reason: REASON.fragment });
			break;
		}
		if (base === 'MPLS payload') {
			entries.push({ protos: '*', reason: REASON.mpls });
			continue;
		}
		if (!proto) continue;
		const header: Header = { proto, layer: i, role: roles[i] ?? '', values: new Map() };
		entries.push(header);
		const isCut = layer.fields.length === 1 && layer.fields[0].name === 'Captured';
		if (isCut && (proto === 'tcp' || proto === 'udp')) {
			header.cut = true;
			// Wireshark reads a cut TCP or UDP header as far as its bytes go: the ports of the 8 bytes
			// an ICMP error quotes, and no flags.
			const has = (at: number, length: number) => s + at + length <= layer.end;
			const ports: number[] = [];
			if (has(0, 2)) header.values!.set(`${proto}.srcport`, [u16(s)]), ports.push(u16(s));
			if (has(2, 2)) header.values!.set(`${proto}.dstport`, [u16(s + 2)]), ports.push(u16(s + 2));
			if (ports.length) header.values!.set(`${proto}.port`, ports);
			if (proto === 'tcp' && has(13, 1)) {
				const flags = b[s + 13];
				header.values!.set('tcp.flags.fin', [flags & 1]);
				header.values!.set('tcp.flags.syn', [(flags >> 1) & 1]);
				header.values!.set('tcp.flags.reset', [(flags >> 2) & 1]);
				header.values!.set('tcp.flags.push', [(flags >> 3) & 1]);
				header.values!.set('tcp.flags.ack', [(flags >> 4) & 1]);
			}
			continue;
		}
		if (isCut) {
			header.values = null;
			header.reason = REASON.cut(PROTOCOLS[proto].noun);
			continue;
		}
		if (base.startsWith('Not an')) {
			header.values = null;
			header.reason = REASON.notIp;
			continue;
		}
		const set = (name: string, ...values: Value[]) => header.values!.set(name, values);
		// Everything after this layer is left to Wireshark: stop reading the packet.
		let stop: Unknown | null = null;
		switch (proto) {
			case 'eth': {
				const dst = big(s, 6);
				const src = big(s + 6, 6);
				set('eth.dst', dst);
				set('eth.src', src);
				set('eth.addr', dst, src);
				if (u16(s + 12) > 1500) set('eth.type', u16(s + 12));
				break;
			}
			case 'vlan':
				set('vlan.id', u16(s) & 0xfff);
				break;
			case 'ip': {
				const src = big(s + 12, 4);
				const dst = big(s + 16, 4);
				set('ip.src', src);
				set('ip.dst', dst);
				set('ip.addr', src, dst);
				set('ip.proto', b[s + 9]);
				set('ip.ttl', b[s + 8]);
				set('ip.dsfield.dscp', b[s + 1] >> 2);
				const fragment = u16(s + 6);
				if (!quoted && fragment & 0x3fff) stop = { protos: '*', reason: REASON.fragment };
				break;
			}
			case 'ipv6': {
				const src = big(s + 8, 16);
				const dst = big(s + 24, 16);
				set('ipv6.src', src);
				set('ipv6.dst', dst);
				set('ipv6.addr', src, dst);
				set('ipv6.nxt', b[s + 6]);
				set('ipv6.hlim', b[s + 7]);
				break;
			}
			case 'tcp': {
				const sport = u16(s);
				const dport = u16(s + 2);
				const flags = b[s + 13];
				set('tcp.srcport', sport);
				set('tcp.dstport', dport);
				set('tcp.port', sport, dport);
				set('tcp.flags.fin', flags & 1);
				set('tcp.flags.syn', (flags >> 1) & 1);
				set('tcp.flags.reset', (flags >> 2) & 1);
				set('tcp.flags.push', (flags >> 3) & 1);
				set('tcp.flags.ack', (flags >> 4) & 1);
				const next = layers[i + 1];
				if ((sport === 53 || dport === 53) && next && next.name !== 'Trailer' && next.start >= layer.end) stop = { protos: new Set(['dns']), reason: REASON.dnsTcp };
				break;
			}
			case 'udp': {
				const sport = u16(s);
				const dport = u16(s + 2);
				set('udp.srcport', sport);
				set('udp.dstport', dport);
				set('udp.port', sport, dport);
				const next = layers[i + 1];
				const carries = !!next && next.name !== 'Trailer' && next.start >= layer.end;
				if (!carries) break;
				// What this decoder chose, in the order `udp()` in packet.ts tries.
				const either = (port: number) => sport === port || dport === port;
				const ours = dport === 4789 ? 'vxlan' : either(53) ? 'dns' : either(5353) ? 'mdns' : either(67) || either(68) ? 'dhcp' : either(4500) ? 'esp' : '';
				const low = Math.min(sport, dport);
				if (ours === 'mdns' || UDP_APPS[low] === 'mdns' || UDP_APPS[low] === 'llmnr' || UDP_APPS[Math.max(sport, dport)] === 'llmnr') {
					stop = { protos: '*', reason: REASON.mdns };
				} else if (ours ? UDP_APPS[low] !== ours : UDP_APPS[sport] || UDP_APPS[dport]) {
					stop = { protos: '*', reason: REASON.udp };
				}
				break;
			}
			case 'icmp':
			case 'icmpv6':
				set(`${proto}.type`, b[s]);
				set(`${proto}.code`, b[s + 1]);
				break;
			case 'gre':
				// ERSPAN type I has no header here, but Wireshark still names the protocol.
				if (u16(s + 2) === 0x88be && !(u16(s) & 0x1000)) entries.push({ ...header, proto: 'erspan' });
				break;
			case 'vxlan':
				set('vxlan.vni', (b[s + 4] << 16) | u16(s + 5));
				break;
			case 'esp':
				set('esp.spi', u32(s));
				break;
			case 'dns': {
				set('dns.id', u16(s));
				set('dns.flags.response', b[s + 2] >> 7);
				const names = questions(b, s, layer.end);
				header.values!.set('dns.qry.name', names);
				break;
			}
		}
		if (stop) {
			entries.push(stop);
			break;
		}
	}
	return { entries, number };
}

// The names in a DNS message's questions, or null when one cannot be read whole.
function questions(b: Uint8Array, start: number, end: number): string[] | null {
	const count = (b[start + 4] << 8) | b[start + 5];
	const names: string[] = [];
	let at = start + 12;
	for (let q = 0; q < count; q++) {
		const labels: string[] = [];
		let p = at;
		let after = -1;
		for (let hops = 0; ; hops++) {
			if (p >= end || hops > 64) return null;
			const length = b[p];
			if (length === 0) {
				if (after < 0) after = p + 1;
				break;
			}
			if ((length & 0xc0) === 0xc0) {
				if (p + 1 >= end) return null;
				if (after < 0) after = p + 2;
				p = start + (((length & 0x3f) << 8) | b[p + 1]);
				continue;
			}
			if (length > 63 || p + 1 + length > end) return null;
			labels.push(String.fromCharCode(...b.subarray(p + 1, p + 1 + length)));
			p += 1 + length;
		}
		if (after + 4 > end) return null;
		names.push(labels.join('.'));
		at = after + 4;
	}
	return names;
}

/* ---------- Testing a packet ---------- */

// true, false, or null: cannot tell.
export type Answer = boolean | null;

export interface Hit {
	field: string;
	value: string;
	// Index into the packet's layers, and which header of its protocol it is (1 for the first).
	layer: number;
	nth: number;
	role: Role;
	// The decoder's field in that layer, when the match was on a field it shows.
	decoderField?: string;
}

export interface Result {
	match: Answer;
	// What decided a match: the fields, in which header.
	hits: Hit[];
	// Why the answer cannot be told, when it cannot.
	reasons: string[];
}

interface Occurrence {
	value: Value;
	header: Header;
	nth: number;
	// Which of the header's values for the field it is.
	index: number;
}

interface Found {
	occurrences: Occurrence[];
	// Headers or places whose values cannot be read, with why.
	unknown: string[];
}

function find(facts: Facts, test: Test): Found {
	const proto = test.proto ? test.name : FIELDS[test.name].proto;
	const found: Found = { occurrences: [], unknown: [] };
	if (proto === 'frame') {
		if (facts.number === undefined) found.unknown.push('The packet number is not known here.');
		else found.occurrences.push({ value: facts.number, header: { proto: 'frame', layer: -1, role: '', values: null }, nth: 1, index: 0 });
		return found;
	}
	let nth = 0;
	for (const entry of facts.entries) {
		if (!isHeader(entry)) {
			if (entry.protos === '*' || entry.protos.has(proto)) found.unknown.push(entry.reason);
			// After it, which header is which cannot be counted.
			if (test.layer && nth < test.layer && found.unknown.length) return found;
			continue;
		}
		if (entry.proto !== proto) continue;
		nth++;
		if (test.layer && nth !== test.layer) continue;
		if (test.proto) found.occurrences.push({ value: 1, header: entry, nth, index: 0 });
		else if (!entry.values || entry.values.get(test.name) === null) found.unknown.push(entry.reason ?? REASON.cut(PROTOCOLS[proto].noun));
		else (entry.values.get(test.name) ?? []).forEach((value, index) => found.occurrences.push({ value, header: entry, nth, index }));
		if (test.layer) return found;
	}
	return found;
}

function equals(value: Value, literal: Literal, info: FieldInfo | undefined): boolean {
	const lo = literal.lo;
	if (literal.hi !== undefined) {
		const from = typeof lo === 'object' ? lo.value : lo;
		return value >= from && value <= literal.hi;
	}
	if (typeof lo === 'object') {
		const bits = info!.kind === 'ipv4' ? 32 : 128;
		return ((value as bigint) & maskFromPrefix(lo.prefix, bits)) === lo.value;
	}
	return value === lo;
}

function compare(value: Value, op: Op, literal: Literal): boolean {
	const lo = literal.lo as number | bigint;
	const v = value as number | bigint;
	const target = typeof lo === 'object' ? (lo as Net).value : lo;
	return op === 'lt' ? v < target : op === 'le' ? v <= target : op === 'gt' ? v > target : v >= target;
}

interface Run {
	answer: Answer;
	hits: Hit[];
	reasons: string[];
}

function runTest(test: Test, facts: Facts): Run {
	const info = FIELDS[test.name];
	const { occurrences, unknown } = find(facts, test);
	const any = (pick: (o: Occurrence) => boolean): Run => {
		const hits = occurrences.filter(pick);
		if (hits.length) return { answer: true, hits: hits.map((o) => hit(test, o)), reasons: [] };
		return unknown.length ? { answer: null, hits: [], reasons: unknown } : { answer: false, hits: [], reasons: [] };
	};
	switch (test.op) {
		case 'present':
			return any(() => true);
		case 'eq':
			return any((o) => equals(o.value, test.values[0], info));
		case 'in':
			return any((o) => test.values.some((l) => equals(o.value, l, info)));
		case 'all_ne': {
			// The field is there, and no occurrence is equal.
			if (occurrences.some((o) => equals(o.value, test.values[0], info))) return { answer: false, hits: [], reasons: [] };
			if (unknown.length) return { answer: null, hits: [], reasons: unknown };
			return occurrences.length ? { answer: true, hits: occurrences.map((o) => hit(test, o)), reasons: [] } : { answer: false, hits: [], reasons: [] };
		}
		case 'any_ne':
			return any((o) => !equals(o.value, test.values[0], info));
		case 'all_eq': {
			const differs = occurrences.some((o) => !equals(o.value, test.values[0], info));
			if (differs) return { answer: false, hits: [], reasons: [] };
			if (unknown.length) return { answer: null, hits: [], reasons: unknown };
			return occurrences.length ? { answer: true, hits: occurrences.map((o) => hit(test, o)), reasons: [] } : { answer: false, hits: [], reasons: [] };
		}
		default:
			return any((o) => compare(o.value, test.op, test.values[0]));
	}
}

function hit(test: Test, o: Occurrence): Hit {
	const names = DECODER_FIELDS[test.name];
	const decoderField = !o.header.cut && names && (names.length > 1 ? names[o.index] : o.index === 0 ? names[0] : undefined);
	return { field: test.name, value: test.proto ? '' : format(o.value, FIELDS[test.name]), layer: o.header.layer, nth: o.nth, role: o.header.role, ...(decoderField && { decoderField }) };
}

function run(node: Node, facts: Facts): Run {
	if (node.k === 'test') return runTest(node, facts);
	if (node.k === 'not') {
		const inner = run(node.item, facts);
		return { answer: inner.answer === null ? null : !inner.answer, hits: [], reasons: inner.reasons };
	}
	const runs = node.items.map((item) => run(item, facts));
	const decisive = node.k === 'and' ? false : true;
	if (runs.some((r) => r.answer === decisive)) {
		// An "or" is decided by the branches that hold; an "and" that fails has nothing to show.
		return decisive ? { answer: true, hits: runs.filter((r) => r.answer === true).flatMap((r) => r.hits), reasons: [] } : { answer: false, hits: [], reasons: [] };
	}
	if (runs.some((r) => r.answer === null)) return { answer: null, hits: [], reasons: runs.flatMap((r) => r.reasons) };
	return { answer: !decisive, hits: runs.flatMap((r) => r.hits), reasons: [] };
}

// Whether the packet matches the filter, which fields in which header decided it, or why it
// cannot be told. `number` is the packet's number in the list, for frame.number.
export function testPacket(filter: Node, packet: Packet | Facts, number?: number): Result {
	const facts = 'entries' in packet ? packet : packetFacts(packet, number);
	const result = run(filter, facts);
	return {
		match: result.answer,
		hits: result.answer ? dedupe(result.hits) : [],
		reasons: result.answer === null ? [...new Set(result.reasons)] : [],
	};
}

function dedupe(hits: Hit[]): Hit[] {
	const seen = new Set<string>();
	return hits.filter((h) => {
		const key = `${h.field} ${h.layer} ${h.value}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/* ---------- Saying it in words ---------- */

function format(value: Value | Net, info: FieldInfo | undefined): string {
	if (typeof value === 'string') return `“${value}”`;
	if (typeof value === 'object') {
		const family: Family = info!.kind === 'ipv4' ? 4 : 6;
		const text = formatAddress(value.value, family);
		return value.prefix === bitsOf(family) ? text : `${text}/${value.prefix}`;
	}
	if (info?.kind === 'mac') return formatMac((value as bigint).toString(16).padStart(12, '0'), 'colon');
	if (info?.kind === 'ipv4' || info?.kind === 'ipv6') return formatAddress(value as bigint, info.kind === 'ipv4' ? 4 : 6);
	if (info?.hex) return `0x${value.toString(16).padStart(info.hex, '0')}`;
	return String(value);
}

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const ordinal = (n: number) => ORDINALS[n - 1] ?? `${n}th`;

function literalWords(literal: Literal, info: FieldInfo): string {
	const lo = format(literal.lo, info);
	return literal.hi === undefined ? lo : `${lo} to ${format(literal.hi, info)}`;
}

// What the field must be, after its noun: "in 10.0.0.0/8", "of 1024 or more".
function predicate(test: Test, info: FieldInfo): string {
	const literal = test.values[0];
	const value = literal && literal.lo;
	const words = literal && literalWords(literal, info);
	const prefix = typeof value === 'object' && !isFull(value, info);
	if (info.kind === 'bool') {
		const set = value === 1;
		return test.op === 'any_ne' ? (set ? 'clear' : 'set') : set ? 'set' : 'clear';
	}
	switch (test.op) {
		case 'eq':
		case 'all_ne':
			return prefix ? `in ${words}` : `of ${words}`;
		case 'any_ne':
			return prefix ? `outside ${words}` : `other than ${words}`;
		case 'all_eq':
			return prefix ? `in ${words}` : `of ${words}`;
		case 'lt':
			return `below ${words}`;
		case 'le':
			return `of ${words} or less`;
		case 'gt':
			return `above ${words}`;
		case 'ge':
			return `of ${words} or more`;
		case 'in': {
			const items = test.values.map((l) => literalWords(l, info));
			const nets = info.kind === 'ipv4' || info.kind === 'ipv6';
			return `${nets ? 'in' : 'of'} ${list(items, 'or')}`;
		}
		default:
			return '';
	}
}

const articleOf = (info: FieldInfo) => (info.the ? 'the' : info.an ? 'an' : 'a');

// "an IPv4 header with a source address in 10.0.0.0/8", without its article, and the article.
function thing(test: Test): { an: boolean; text: string } {
	const proto = test.proto ? test.name : FIELDS[test.name].proto;
	if (proto === 'frame') return { an: false, text: '' };
	const p = PROTOCOLS[proto];
	const ord = test.layer ? ordinal(test.layer) : '';
	const noun = ord ? `${ord} ${p.noun}` : p.noun;
	const an = ord ? /^(eighth|eleventh|eighteenth)/.test(ord) : p.an;
	if (test.proto || test.op === 'present') {
		const info = FIELDS[test.name];
		const rest = info && !info.always ? ` with ${articleOf(info)} ${info.noun}` : '';
		return { an, text: `${noun}${rest}` };
	}
	const info = FIELDS[test.name];
	return { an, text: `${noun} with ${articleOf(info)} ${info.noun} ${predicate(test, info)}` };
}

// The test as a clause after "that": positive or negated.
function clause(test: Test, negated: boolean): string {
	const info = FIELDS[test.name];
	if (!test.proto && info.proto === 'frame') {
		if (test.op === 'present') return negated ? 'is no packet at all' : 'is any packet';
		const pred = predicate(test, info);
		const yes = test.op === 'all_ne' ? negated : !negated;
		return yes ? `is packet number ${pred.replace(/^of /, '')}` : `is not packet number ${pred.replace(/^of /, '')}`;
	}
	const { an, text } = thing(test);
	if (test.op === 'all_eq') {
		const p = PROTOCOLS[info.proto];
		const all = `every ${info.noun} in ${test.layer ? `its ${ordinal(test.layer)} ${p.noun}` : `its ${p.noun}s`} ${predicate(test, info).replace(/^(of|in) /, (m) => (m === 'of ' ? 'is ' : 'is in '))}`;
		return negated ? `does not have ${p.an ? 'an' : 'a'} ${p.noun} where ${all}` : `has ${p.an ? 'an' : 'a'} ${p.noun}, and ${all}`;
	}
	return negated ? `has no ${text}` : `has ${an ? 'an' : 'a'} ${text}`;
}

// != reads as what it is: the field is there, and no header has the value.
const expandNe = (node: Node): Node =>
	node.k === 'test'
		? node.op === 'all_ne' && FIELDS[node.name]?.proto !== 'frame'
			? { k: 'and', items: [{ ...node, op: 'present', values: [] }, { k: 'not', item: { ...node, op: 'eq' } }] }
			: node
		: node.k === 'not'
			? { k: 'not', item: expandNe(node.item) }
			: { k: node.k, items: node.items.map(expandNe) };

function words(node: Node, negated: boolean, nested: boolean): string {
	if (node.k === 'test') return clause(node, negated);
	if (node.k === 'not') return words(node.item, !negated, nested);
	// Negating "and" gives "or" of the negations, and the reverse (De Morgan).
	const kind = negated ? (node.k === 'and' ? 'or' : 'and') : node.k;
	const parts = node.items.map((item) => words(item, negated, true));
	const text = kind === 'and' ? parts.join(', and ') : `either ${parts.join(', or ')}`;
	return nested ? `(${text})` : text;
}

export interface Reading {
	text: string;
	notes: string[];
}

function tests(node: Node): Test[] {
	return node.k === 'test' ? [node] : node.k === 'not' ? tests(node.item) : node.items.flatMap(tests);
}

// The filter said back in plain words, with notes on what Wireshark does that may surprise.
export function describeFilter(filter: Node): Reading {
	const notes: string[] = [];
	const all = tests(filter);
	if (all.some((t) => !t.layer && !(FIELDS[t.name]?.proto === 'frame'))) {
		notes.push('Without #, a test holds when any header that has the field matches: the outer or inner header of a tunnel, or the header an ICMP error quotes. Add #1, #2 and so on to pick one, as in ip.src#2.');
	}
	if (all.some((t) => t.op === 'all_ne')) {
		const t = all.find((x) => x.op === 'all_ne')!;
		notes.push(`“!=” shows a packet that has the field and no header with that value; a packet without the field is not shown, as in Wireshark. To show those too, write “not” and “==”, as in not ${t.name} == ….`);
	}
	for (const t of all) {
		if (t.op !== 'present' || t.proto) continue;
		const info = FIELDS[t.name];
		if (!info.always || info.proto === 'frame') continue;
		const p = PROTOCOLS[info.proto];
		notes.push(
			info.kind === 'bool'
				? `“${t.name}” on its own asks only whether the field is there, and every ${p.noun} not cut short has it, set or not. To show packets with the flag set, write ${t.name} == 1.`
				: `“${t.name}” on its own asks only whether the field is there, and every ${p.noun} has it, so it is the same as “${info.proto}”.`,
		);
	}
	return { text: `Shows each packet that ${words(expandNe(filter), false, false)}.`, notes: [...new Set(notes)] };
}

/* ---------- Saying where a match came from ---------- */

// "the inner IPv4 header", "the IPv4 header quoted in the ICMP error", "the second TCP header".
export function hitWords(hit: Hit): string {
	const info = FIELDS[hit.field];
	const proto = info ? info.proto : hit.field;
	if (proto === 'frame') return `packet number ${hit.value}`;
	const noun = PROTOCOLS[proto].noun;
	const where = hit.role === 'quoted' ? `the ${noun} quoted in an ICMP error` : hit.role ? `the ${hit.role} ${noun}` : `the ${noun}`;
	return info ? `${info.noun} ${hit.value}, in ${where}` : where;
}
