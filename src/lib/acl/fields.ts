// The parts of an access list line that an object group's members have too: addresses, ports, the
// protocol and the ICMP type.
import { formatAddress, parseAddress } from '../ip';
import type { Note } from './model';
import { ICMP4, ICMP6, PROTOCOLS, TCP_PORTS, UDP_PORTS } from './names';
import { ALL_ICMP, ALL_PORTS, ALL_PROTOCOLS, ANY, type Family, type Interval, type Pattern, bitsOf, maskOf, prefixPattern } from './space';
import { type Tokens, hostBits, isDotted, isNumber, otherFamily, reject } from './tokens';

// The object groups a line can name (groups.ts).
export interface GroupLookup {
	network(name: string | undefined, family: Family, used: string): { patterns: Pattern[]; notes: Note[] };
	ports(name: string | undefined, protocol: number): Interval[];
}

// --- Addresses

// One address in a line: a pattern, or several for an object group.
export function readAddress(t: Tokens, family: Family, notes: Note[], groups: GroupLookup): Pattern[] {
	const word = t.next();
	if (word === undefined) return reject('The line ends where an address was expected.');
	const lower = word.toLowerCase();
	if (lower === 'any') return [ANY];
	if (lower === 'object-group' || lower === 'addrgroup') {
		const group = groups.network(t.next(), family, word);
		for (const n of group.notes) if (!notes.some((m) => m.message === n.message)) notes.push(n);
		if (!group.patterns.length) return reject(`Object group "${t.list[t.i - 1]}" has no addresses the router accepts, so the line matches nothing.`);
		return group.patterns;
	}
	return [readOneAddress(word, t, family, notes)];
}

function readOneAddress(word: string, t: Tokens, family: Family, notes: Note[]): Pattern {
	const lower = word.toLowerCase();
	if (lower === 'host') {
		const hostText = t.next() ?? '';
		const host = parseAddress(hostText);
		if (host && host.family !== family) return reject(otherFamily(hostText, 'address', host.family, family, 'access-list'));
		if (!host) return reject(`"host" needs an IPv${family} address.`);
		return { value: host.value, care: maskOf(family) };
	}

	if (word.includes('/')) {
		const [addr, len] = word.split('/');
		const parsed = parseAddress(addr);
		const length = Number(len);
		if (parsed && parsed.family !== family) return reject(otherFamily(word, 'prefix', parsed.family, family, 'access-list'));
		if (!parsed || !isNumber(len) || length > bitsOf(family)) return reject(`"${word}" is not an IPv${family} prefix.`);
		const pattern = prefixPattern(parsed.value, length, family);
		if (parsed.value !== pattern.value) notes.push(hostBits(word, `${formatAddress(pattern.value, family)}/${length}`));
		return pattern;
	}

	const parsed = parseAddress(word);
	if (parsed && parsed.family !== family) return reject(otherFamily(word, 'address', parsed.family, family, 'access-list'));
	if (!parsed) return reject(`"${word}" is not an IPv${family} address.`);
	if (family === 6) return reject(`An IPv6 address needs a prefix length or "host": "${word}".`);
	// An IPv4 address with a wildcard mask, or a bare address in a standard ACL (one host).
	if (!isDotted(t.peek())) return { value: parsed.value, care: maskOf(4) };
	const wildcardText = t.next();
	const wildcard = parseAddress(wildcardText)!.value;
	const care = ~wildcard & maskOf(4);
	const pattern = { value: parsed.value & care, care };
	if (parsed.value !== pattern.value) notes.push(hostBits(`${word} ${wildcardText}`, `${formatAddress(pattern.value, 4)} ${wildcardText}`));
	const free = wildcard;
	if ((free & (free + 1n)) !== 0n) {
		notes.push({
			level: 'note',
			message: `The wildcard ${wildcardText} is not contiguous, so it matches scattered addresses rather than a range. That can be deliberate; if it is a typo for a prefix, the line does not match what it looks like.`,
		});
	}
	return pattern;
}

// --- Ports

export function portNumber(word: string | undefined, protocol: number): number | null {
	if (word === undefined) return null;
	if (isNumber(word)) {
		const n = Number(word);
		return n <= 65535 ? n : null;
	}
	const table = protocol === 6 ? TCP_PORTS : UDP_PORTS;
	return Object.hasOwn(table, word.toLowerCase()) ? table[word.toLowerCase()] : null;
}

export const PORT_OPERATORS = ['eq', 'neq', 'lt', 'gt', 'range'];

// Port match after an address, for TCP and UDP. Returns the allowed ranges. An IOS service group
// can leave out eq (`bare`): "tcp smtp".
export function readPorts(t: Tokens, protocol: number, groups: GroupLookup, bare = false): Interval[] {
	const op = t.peekLower();
	if (op === 'portgroup') {
		t.next();
		return groups.ports(t.next(), protocol);
	}
	if (bare && portNumber(op, protocol) !== null) {
		const port = portNumber(t.next(), protocol)!;
		return [{ lo: port, hi: port }];
	}
	if (!op || !PORT_OPERATORS.includes(op)) return [ALL_PORTS];
	t.next();
	const one = () => {
		const word = t.next();
		const n = portNumber(word, protocol);
		if (n === null) return reject(`"${word ?? ''}" is not a ${protocol === 6 ? 'TCP' : 'UDP'} port number or name.`);
		return n;
	};
	switch (op) {
		case 'eq': {
			// IOS-XE takes several ports after eq; each one is matched.
			const ports = [one()];
			while (portNumber(t.peek(), protocol) !== null && !isDotted(t.peek())) ports.push(one());
			return ports.map((p) => ({ lo: p, hi: p }));
		}
		case 'neq': {
			const p = one();
			return [
				{ lo: 0, hi: p - 1 },
				{ lo: p + 1, hi: 65535 },
			].filter((i) => i.lo <= i.hi);
		}
		case 'lt': {
			const p = one();
			if (p === 0) return reject('"lt 0" matches no port.');
			return [{ lo: 0, hi: p - 1 }];
		}
		case 'gt': {
			const p = one();
			if (p === 65535) return reject('"gt 65535" matches no port.');
			return [{ lo: p + 1, hi: 65535 }];
		}
		default: {
			const lo = one();
			const hi = one();
			if (lo > hi) return reject(`"range ${lo} ${hi}" runs backwards.`);
			return [{ lo, hi }];
		}
	}
}

// --- Protocol and ICMP type

export function icmpMatch(t: Tokens, family: Family): Interval {
	const word = t.peekLower();
	if (word === undefined) return ALL_ICMP;
	const table = family === 4 ? ICMP4 : ICMP6;
	if (Object.hasOwn(table, word)) {
		t.next();
		const [type, code] = table[word];
		return code === undefined ? { lo: type * 256, hi: type * 256 + 255 } : { lo: type * 256 + code, hi: type * 256 + code };
	}
	if (isNumber(word)) {
		const type = Number(t.next());
		if (type > 255) return reject(`ICMP type ${type} is out of range.`);
		if (isNumber(t.peek())) {
			const code = Number(t.next());
			if (code > 255) return reject(`ICMP code ${code} is out of range.`);
			return { lo: type * 256 + code, hi: type * 256 + code };
		}
		return { lo: type * 256, hi: type * 256 + 255 };
	}
	return ALL_ICMP;
}

export function readProtocol(word: string | undefined, family: Family): Interval & { number: number | null } {
	const lower = word?.toLowerCase();
	if (lower === undefined) return reject('The line ends where a protocol was expected.');
	if ((family === 4 && lower === 'ip') || (family === 6 && lower === 'ipv6')) return { ...ALL_PROTOCOLS, number: null };
	if (family === 6 && lower === 'icmp') return { lo: 58, hi: 58, number: 58 };
	if (isNumber(lower) && Number(lower) <= 255) return { lo: Number(lower), hi: Number(lower), number: Number(lower) };
	if (Object.hasOwn(PROTOCOLS, lower)) return { lo: PROTOCOLS[lower], hi: PROTOCOLS[lower], number: PROTOCOLS[lower] };
	return reject(`"${word}" is not a protocol name or number this tool knows.`);
}
