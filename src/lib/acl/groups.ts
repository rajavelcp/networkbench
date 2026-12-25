// Object groups.
//
// IOS-XE: "object-group network NAME" (and v6-network) with host, "address netmask", prefixes,
// range, any and nested group-object; "object-group service NAME" with "tcp eq www",
// "tcp-udp eq domain", "icmp echo", source ports and nesting, used in place of the protocol.
// NX-OS: "object-group ip address NAME" (and ipv6) used as "addrgroup NAME", and
// "object-group ip port NAME" used as "portgroup NAME".
//
// In an IOS network group the second address is a netmask; in an NX-OS address group it is a
// wildcard, as in an ACL line. Groups can be defined anywhere in the pasted text.
import { formatAddress, parseAddress, rangeToPrefixes } from '../ip';
import { type GroupLookup, PORT_OPERATORS, icmpMatch, readAddress, readPorts, readProtocol } from './fields';
import type { Note } from './model';
import { ALL_ICMP, ALL_PORTS, type Family, type Interval, type Pattern, maskOf, prefixPattern } from './space';
import { Tokens, hostBits, isDotted, isNumber, reject } from './tokens';

type GroupKind = 'network' | 'service' | 'port';

interface RawGroup {
	kind: GroupKind;
	family: Family;
	name: string;
	line: number;
	style: 'ios' | 'nxos';
	members: { line: number; words: string[] }[];
}

export interface ServiceItem {
	proto: Interval;
	number: number | null;
	sports: Interval[];
	dports: Interval[];
	icmp: Interval;
}

export class Groups implements GroupLookup {
	private raw = new Map<string, RawGroup>();
	private resolving = new Set<string>();
	private networks = new Map<string, { patterns: Pattern[]; notes: Note[] }>();

	// A group opened again gets more members, as on the router.
	open(group: RawGroup): RawGroup {
		const found = this.raw.get(group.name);
		if (found && found.kind === group.kind && found.family === group.family && found.style === group.style) return found;
		this.raw.set(group.name, group);
		return group;
	}

	remove(name: string) {
		this.raw.delete(name);
	}

	private find(name: string | undefined, kind: GroupKind, used: string): RawGroup {
		if (!name) return reject(`"${used}" needs a group name.`);
		const group = this.raw.get(name);
		if (!group) return reject(`Object group "${name}" is not in the pasted configuration. Paste the group too.`);
		if (group.kind !== kind) return reject(`Object group "${name}" is a ${group.kind} group, not a ${kind} group.`);
		return group;
	}

	private guard<T>(name: string, work: () => T): T {
		if (this.resolving.has(name)) return reject(`Object group "${name}" contains itself through group-object, which the router does not allow.`);
		this.resolving.add(name);
		try {
			return work();
		} finally {
			this.resolving.delete(name);
		}
	}

	// The address patterns of a network group, and notes about its members.
	network(name: string | undefined, family: Family, used: string): { patterns: Pattern[]; notes: Note[] } {
		const group = this.find(name, 'network', used);
		if (group.family !== family) return reject(`Object group "${group.name}" holds IPv${group.family} addresses, not IPv${family}.`);
		const cached = this.networks.get(group.name);
		if (cached) return cached;
		const result = this.guard(group.name, () => {
			const patterns: Pattern[] = [];
			const notes: Note[] = [];
			for (const member of group.members) {
				const words = group.style === 'nxos' && isNumber(member.words[0]) ? member.words.slice(1) : member.words;
				const lower = words[0]?.toLowerCase();
				if (!lower || lower === 'description') continue;
				if (lower === 'group-object') {
					const nested = this.network(words[1], family, 'group-object');
					patterns.push(...nested.patterns);
					notes.push(...nested.notes);
					continue;
				}
				if (lower === 'range') {
					const a = parseAddress(words[1] ?? '');
					const b = parseAddress(words[2] ?? '');
					if (!a || !b || a.family !== family || b.family !== family || a.value > b.value) return reject(`"${words.join(' ')}" in object group "${group.name}" is not a range of IPv${family} addresses.`);
					for (const p of rangeToPrefixes({ family, start: a.value, end: b.value })) patterns.push(prefixPattern(p.network, p.prefix, family));
					continue;
				}
				// "address netmask" in an IOS group: a netmask, not a wildcard. A wildcard typed out of
				// ACL habit is refused by the router, so that member is not part of the group.
				if (group.style === 'ios' && family === 4 && isDotted(words[0]) && isDotted(words[1])) {
					const address = parseAddress(words[0])!.value;
					const mask = parseAddress(words[1])!.value;
					const host = ~mask & maskOf(4);
					if ((host & (host + 1n)) !== 0n) {
						const looksLikeWildcard = (mask & (mask + 1n)) === 0n;
						notes.push({
							level: 'warning',
							message: `Object group "${group.name}": "${words.join(' ')}" is ${looksLikeWildcard ? 'a wildcard, but an IOS network group takes a netmask (here ' + formatAddress(~mask & maskOf(4), 4) + ')' : 'not a valid netmask'}. The router rejects this member, so it is left out.`,
						});
						continue;
					}
					const care = mask;
					if ((address & ~care & maskOf(4)) !== 0n) notes.push(hostBits(`"${words.join(' ')}" in object group "${group.name}"`, `${formatAddress(address & care, 4)} ${words[1]}`));
					patterns.push({ value: address & care, care });
					continue;
				}
				// IOS also writes a prefix with a space before the slash: "10.0.0.0 /8".
				const joined = words.length === 2 && /^\/\d+$/.test(words[1]) ? [words[0] + words[1]] : words;
				if (!['host', 'any'].includes(lower) && !/^[\da-f]*[.:]/i.test(joined[0])) {
					return reject(`"${words.join(' ')}" in object group "${group.name}" is not something this tool reads.`);
				}
				const t = new Tokens(joined);
				const memberNotes: Note[] = [];
				patterns.push(...readAddress(t, family, memberNotes, this));
				if (!t.done()) return reject(`"${words.join(' ')}" in object group "${group.name}" is not something this tool reads.`);
				for (const n of memberNotes) notes.push({ ...n, message: `Object group "${group.name}": ${n.message}` });
			}
			return { patterns, notes };
		});
		this.networks.set(group.name, result);
		return result;
	}

	// The port ranges of an NX-OS port group, for the protocol of the line using it.
	ports(name: string | undefined, protocol: number): Interval[] {
		const group = this.find(name, 'port', 'portgroup');
		return this.guard(group.name, () =>
			group.members.flatMap((member) => {
				const words = isNumber(member.words[0]) ? member.words.slice(1) : member.words;
				if (!words.length || words[0].toLowerCase() === 'description') return [];
				const t = new Tokens(words);
				const ranges = readPorts(t, protocol, this);
				if (!t.done() || !PORT_OPERATORS.includes(words[0].toLowerCase())) return reject(`"${words.join(' ')}" in port group "${group.name}" is not something this tool reads.`);
				return ranges;
			}),
		);
	}

	// The protocols and ports of an IOS service group.
	service(name: string | undefined, family: Family): ServiceItem[] {
		const group = this.find(name, 'service', 'object-group');
		return this.guard(group.name, () =>
			group.members.flatMap((member): ServiceItem[] => {
				const words = member.words;
				const lower = words[0]?.toLowerCase();
				if (!lower || lower === 'description') return [];
				if (lower === 'group-object') return this.service(words[1], family);
				const protocols = lower === 'tcp-udp' ? ['tcp', 'udp'] : [words[0]];
				return protocols.map((word) => {
					const t = new Tokens(words.slice(1));
					const proto = readProtocol(word, family);
					const ported = proto.number === 6 || proto.number === 17;
					let sports: Interval[] = [ALL_PORTS];
					let dports: Interval[] = [ALL_PORTS];
					let icmp = ALL_ICMP;
					if (ported) {
						if (t.peekLower() === 'source') {
							t.next();
							sports = readPorts(t, proto.number!, this, true);
						}
						dports = readPorts(t, proto.number!, this, true);
					} else if (proto.number === 1 || proto.number === 58) {
						icmp = icmpMatch(t, family);
					}
					if (!t.done()) return reject(`"${words.join(' ')}" in service group "${group.name}" is not something this tool reads.`);
					return { proto: { lo: proto.lo, hi: proto.hi }, number: proto.number, sports, dports, icmp };
				});
			}),
		);
	}
}

// Group headers, and which lines belong to a group: indented lines, or ones that start the way
// group members do.
function groupHeader(lower: string[], words: string[]): Omit<RawGroup, 'line' | 'members'> | null {
	if (lower[0] !== 'object-group') return null;
	// Cisco's IPv6 examples also write "object-group network v6-network NAME".
	if (((lower[1] === 'network' && lower[2] === 'v6-network') || (lower[1] === 'service' && lower[2] === 'v6-service')) && words[3])
		return groupHeader(['object-group', ...lower.slice(2)], ['object-group', ...words.slice(2)]);
	if (lower[1] === 'network' && words[2]) return { kind: 'network', family: 4, name: words[2], style: 'ios' };
	if (lower[1] === 'v6-network' && words[2]) return { kind: 'network', family: 6, name: words[2], style: 'ios' };
	if ((lower[1] === 'service' || lower[1] === 'v6-service') && words[2]) return { kind: 'service', family: 4, name: words[2], style: 'ios' };
	if ((lower[1] === 'ip' || lower[1] === 'ipv6') && lower[2] === 'address' && words[3])
		return { kind: 'network', family: lower[1] === 'ipv6' ? 6 : 4, name: words[3], style: 'nxos' };
	if (lower[1] === 'ip' && lower[2] === 'port' && words[3]) return { kind: 'port', family: 4, name: words[3], style: 'nxos' };
	return null;
}

const MEMBER_START = /^(host|range|any|group-object|description|tcp|udp|tcp-udp|icmp|ip|ipv6|esp|gre|ahp|eigrp|ospf|pim|pcp|igmp|eq|neq|lt|gt|source|\d+|[\da-f]*[.:][\da-f.:/]*)$/i;

const bareMember = (words: string[]) => (words.length > 1 && isNumber(words[0]) ? words.slice(1) : words).join(' ').toLowerCase();

export function collectGroups(lines: string[]): Groups {
	const groups = new Groups();
	let current: RawGroup | null = null;
	let indent = 0;
	lines.forEach((raw, n) => {
		const text = raw.trim();
		// Blank lines and comments do not leave the group.
		if (!text || /^[!#]/.test(text)) return;
		const removes = /^no\s/i.test(text);
		const words = text.split(/\s+/).slice(removes ? 1 : 0);
		const lower = words.map((w) => w.toLowerCase());
		const header = groupHeader(lower, words);
		if (header) {
			if (removes) groups.remove(header.name);
			indent = raw.search(/\S/);
			current = removes ? null : groups.open({ ...header, line: n + 1, members: [] });
			return;
		}
		if (!current) return;
		// A line set in from the header is a member. Beside it, "ip ..." or "ipv6 ..." with more words is the next command (ip access-list,
		// ip prefix-list...); a service member that is just "ip" stands alone.
		const inside = raw.search(/\S/) > indent;
		const nextCommand = !inside && (lower[0] === 'ip' || lower[0] === 'ipv6') && words.length > 1;
		if (nextCommand || !(inside || MEMBER_START.test(words[0]))) {
			current = null;
			return;
		}
		if (lower[0] === 'exit') current = null;
		else if (removes) {
			const [seq] = words.length === 1 && isNumber(words[0]) ? words : [undefined];
			current.members = current.members.filter((m) => (seq ? m.words[0] !== seq : bareMember(m.words) !== bareMember(words)));
		} else current.members.push({ line: n + 1, words });
	});
	return groups;
}
