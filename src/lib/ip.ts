// Subnet maths for the subnet calculator, IPv4 and IPv6. Addresses are BigInts so the same
// functions cover 32 and 128 bits.

export type Family = 4 | 6;

export interface Subnet {
	family: Family;
	bits: number;
	address: bigint;
	prefix: number;
	netmask: bigint;
	wildcard: bigint;
	network: bigint;
	// The last address in the block: the broadcast address for IPv4.
	last: bigint;
	first: bigint;
	lastUsable: bigint;
	total: bigint;
	usable: bigint;
	kind: string;
}

export const bitsOf = (family: Family) => (family === 4 ? 32 : 128);

function parseIPv4(text: string): bigint | null {
	const parts = text.split('.');
	if (parts.length !== 4) return null;
	let value = 0n;
	for (const part of parts) {
		// No leading zeros: some systems read 010 as octal 8, so it is safer to refuse it.
		if (!/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255) return null;
		value = (value << 8n) | BigInt(part);
	}
	return value;
}

// Handles "::" shortening and a dotted IPv4 tail such as ::ffff:192.0.2.1.
function parseIPv6(text: string): bigint | null {
	if (text.includes('.')) {
		const cut = text.lastIndexOf(':') + 1;
		const v4 = parseIPv4(text.slice(cut));
		if (cut === 0 || v4 === null) return null;
		text = `${text.slice(0, cut)}${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`;
	}

	const halves = text.split('::');
	if (halves.length > 2) return null;
	const head = halves[0] ? halves[0].split(':') : [];
	const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
	const missing = 8 - head.length - tail.length;
	if (halves.length === 2 ? missing < 1 : missing !== 0) return null;

	let value = 0n;
	for (const group of [...head, ...Array(Math.max(missing, 0)).fill('0'), ...tail]) {
		if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
		value = (value << 16n) | BigInt(`0x${group}`);
	}
	return value;
}

export function parseAddress(text: string): { family: Family; value: bigint } | null {
	const family: Family = text.includes(':') ? 6 : 4;
	const value = family === 4 ? parseIPv4(text) : parseIPv6(text);
	return value === null ? null : { family, value };
}

const groupsOf = (value: bigint) =>
	Array.from({ length: 8 }, (_, i) => Number((value >> BigInt(112 - 16 * i)) & 0xffffn));

// IPv6 is written in the RFC 5952 short form: lowercase, longest run of zero groups as "::".
export function formatAddress(value: bigint, family: Family): string {
	if (family === 4) return [24n, 16n, 8n, 0n].map((shift) => (value >> shift) & 255n).join('.');
	if (value >> 32n === 0xffffn) return `::ffff:${formatAddress(value & 0xffffffffn, 4)}`;

	const groups = groupsOf(value);
	let best = -1;
	let bestLength = 1;
	for (let i = 0; i < 8; ) {
		if (groups[i] !== 0) {
			i++;
			continue;
		}
		let j = i;
		while (j < 8 && groups[j] === 0) j++;
		if (j - i > bestLength) [best, bestLength] = [i, j - i];
		i = j;
	}

	const hex = groups.map((group) => group.toString(16));
	if (best < 0) return hex.join(':');
	return `${hex.slice(0, best).join(':')}::${hex.slice(best + bestLength).join(':')}`;
}

export function expandIPv6(value: bigint): string {
	return groupsOf(value)
		.map((group) => group.toString(16).padStart(4, '0'))
		.join(':');
}

// The name a reverse (PTR) lookup asks for: 1.2.0.192.in-addr.arpa, or nibbles under ip6.arpa.
export function reverseName(text: string): string | null {
	const address = parseAddress(text);
	if (!address) return null;
	if (address.family === 4) return `${formatAddress(address.value, 4).split('.').reverse().join('.')}.in-addr.arpa`;
	return `${expandIPv6(address.value).replace(/:/g, '').split('').reverse().join('.')}.ip6.arpa`;
}

// An IPv4 address in hex, octet by octet and as one number: 0A.14.00.00 and 0x0A140000.
export function hexIPv4(value: bigint): [dotted: string, number: string] {
	const hex = value.toString(16).toUpperCase().padStart(8, '0');
	return [hex.match(/../g)!.join('.'), `0x${hex}`];
}

// An address's bits in groups of 8 (IPv4) or 16 (IPv6), each split into its network and host
// part at the prefix.
export function bitGroups(value: bigint, prefix: number, family: Family): { net: string; host: string }[] {
	const bits = bitsOf(family);
	const size = family === 4 ? 8 : 16;
	const text = value.toString(2).padStart(bits, '0');
	const groups = [];
	for (let start = 0; start < bits; start += size) {
		const cut = Math.min(Math.max(prefix - start, 0), size);
		groups.push({ net: text.slice(start, start + cut), host: text.slice(start + cut, start + size) });
	}
	return groups;
}

// The reverse DNS zones a block needs. Zones end on an octet (IPv4) or a nibble (IPv6), so a
// block on that boundary is one zone, and a larger one off it needs several: a /22 is four /24
// zones. An IPv4 block smaller than a /24 sits inside one /24 zone (partOf), and is delegated
// with RFC 2317. A single address gives its PTR name.
export interface ReverseZones {
	first: string;
	last: string;
	count: number;
	partOf: boolean;
}

export function reverseZones(network: bigint, prefix: number, family: Family): ReverseZones {
	const bits = bitsOf(family);
	const step = family === 4 ? 8 : 4;
	const zone = (value: bigint, labels: number) => {
		const parts = family === 4 ? formatAddress(value, 4).split('.') : expandIPv6(value).replace(/:/g, '').split('');
		return [...parts.slice(0, labels).reverse(), family === 4 ? 'in-addr' : 'ip6', 'arpa'].join('.');
	};
	if (family === 4 && prefix > 24 && prefix < 32) {
		const name = zone(network, 3);
		return { first: name, last: name, count: 1, partOf: true };
	}
	const boundary = Math.ceil(prefix / step) * step;
	const count = 2 ** (boundary - prefix);
	const last = network + BigInt(count - 1) * (1n << BigInt(bits - boundary));
	return { first: zone(network, boundary / step), last: zone(last, boundary / step), count, partOf: false };
}

export function maskFromPrefix(prefix: number, bits: number): bigint {
	return ((1n << BigInt(bits)) - 1n) ^ ((1n << BigInt(bits - prefix)) - 1n);
}

// A dotted IPv4 mask is only valid if its one bits are contiguous from the left.
function prefixFromMask(mask: bigint): number | null {
	const host = ~mask & 0xffffffffn;
	if ((host & (host + 1n)) !== 0n) return null;
	return host === 0n ? 32 : 32 - host.toString(2).length;
}

// Special-purpose ranges (RFC 6890 and friends), most specific first. Anything else is public.
const RANGES = (
	[
		['0.0.0.0', 8, 'This network'],
		['10.0.0.0', 8, 'Private (RFC 1918)'],
		['100.64.0.0', 10, 'Shared address space, CGNAT (RFC 6598)'],
		['127.0.0.0', 8, 'Loopback'],
		['169.254.0.0', 16, 'Link-local'],
		['172.16.0.0', 12, 'Private (RFC 1918)'],
		['192.0.2.0', 24, 'Documentation (TEST-NET-1)'],
		['192.0.0.0', 24, 'IETF protocol assignments (RFC 6890)'],
		['192.88.99.0', 24, 'Former 6to4 relay anycast (RFC 7526)'],
		['192.168.0.0', 16, 'Private (RFC 1918)'],
		['198.18.0.0', 15, 'Benchmarking (RFC 2544)'],
		['198.51.100.0', 24, 'Documentation (TEST-NET-2)'],
		['203.0.113.0', 24, 'Documentation (TEST-NET-3)'],
		['224.0.0.0', 4, 'Multicast'],
		['255.255.255.255', 32, 'Limited broadcast'],
		['240.0.0.0', 4, 'Reserved'],
		['::', 128, 'Unspecified'],
		['::1', 128, 'Loopback'],
		['::ffff:0:0', 96, 'IPv4-mapped'],
		['64:ff9b::', 96, 'NAT64 (RFC 6052)'],
		['64:ff9b:1::', 48, 'Local-use NAT64 (RFC 8215)'],
		['100::', 64, 'Discard-only (RFC 6666)'],
		['2001::', 32, 'Teredo'],
		['2001:2::', 48, 'Benchmarking (RFC 5180)'],
		['2001:db8::', 32, 'Documentation (RFC 3849)'],
		['2002::', 16, '6to4'],
		['3fff::', 20, 'Documentation (RFC 9637)'],
		['5f00::', 16, 'SRv6 SIDs (RFC 9602)'],
		['2000::', 3, 'Global unicast'],
		['fc00::', 7, 'Unique local (ULA)'],
		['fe80::', 10, 'Link-local'],
		['ff00::', 8, 'Multicast'],
	] as const
).map(([base, prefix, label]) => {
	const { family, value } = parseAddress(base)!;
	return { family, network: value, prefix: prefix as number, mask: maskFromPrefix(prefix, bitsOf(family)), label };
});

function kindOf(address: bigint, family: Family): string {
	const range = RANGES.find((r) => r.family === family && (address & r.mask) === r.network);
	return range?.label ?? (family === 4 ? 'Public' : 'Reserved');
}

// Whether a block holds addresses of another type than its `kind`, which is its address's own:
// 10.0.0.0/7 starts in RFC 1918 space and runs on into public addresses.
export function mixedKinds(s: Subnet): boolean {
	const own = RANGES.find((r) => r.family === s.family && (s.address & r.mask) === r.network);
	if (own && s.prefix < own.prefix) return true;
	return RANGES.some((r) => r.family === s.family && r.label !== s.kind && r.prefix > s.prefix && (r.network & s.netmask) === s.network);
}

// Routed on the public internet, so worth looking up there.
export const isPublic = (kind: string) => kind === 'Public' || kind === 'Global unicast';

export function isPublicAddress(text: string): boolean {
	const address = parseAddress(text.trim());
	return !!address && isPublic(kindOf(address.value, address.family));
}

export function subnetOf(address: bigint, prefix: number, family: Family): Subnet {
	const bits = bitsOf(family);
	const netmask = maskFromPrefix(prefix, bits);
	const total = 1n << BigInt(bits - prefix);
	const network = address & netmask;
	const last = network + total - 1n;
	// IPv6 has no broadcast, IPv4 /31 links have none either (RFC 3021) and /32 is a single host.
	const whole = family === 6 || prefix >= 31;

	return {
		family,
		bits,
		address,
		prefix,
		netmask,
		wildcard: total - 1n,
		network,
		last,
		first: whole ? network : network + 1n,
		lastUsable: whole ? last : last - 1n,
		total,
		usable: whole ? total : total - 2n,
		kind: kindOf(address, family),
	};
}

// Accepts "10.20.0.0/22", "192.168.1.10 255.255.255.0" (or with a slash before the netmask) or
// "2001:db8::/48".
export function parseSubnet(input: string): Subnet | null {
	const match = input.trim().match(/^([\da-f.:]+)\s*(?:\/\s*(\d{1,3})|(?:\s|\/)\s*([\d.]+))$/i);
	if (!match) return null;

	const parsed = parseAddress(match[1]);
	if (!parsed) return null;

	let prefix: number | null;
	if (match[2] !== undefined) {
		prefix = Number(match[2]);
		if (prefix > bitsOf(parsed.family)) return null;
	} else {
		const mask = parsed.family === 4 ? parseIPv4(match[3]) : null;
		prefix = mask === null ? null : prefixFromMask(mask);
	}
	if (prefix === null) return null;

	return subnetOf(parsed.value, prefix, parsed.family);
}

// Two masks read both ways, and as a netmask they would be what no one writes: "10.1.1.1 0.0.0.0" is
// a host written with a Cisco wildcard, not the whole IPv4 space, and "0.0.0.0 255.255.255.255" is
// every address, "any" in an ACL. "0.0.0.0 0.0.0.0" stays the default route, 0.0.0.0/0, as in
// "ip route 0.0.0.0 0.0.0.0".
function ciscoWildcard(text: string): { subnet: Subnet; wildcard: string } | null {
	const [, address, mask] = text.match(/^([\d.]+)(?:\s+|\s*\/\s*)([\d.]+)$/) ?? [];
	const value = address ? parseIPv4(address) : null;
	if (value === null) return null;
	if (mask === '0.0.0.0' && value !== 0n) return { subnet: subnetOf(value, 32, 4), wildcard: mask };
	if (mask === '255.255.255.255' && value === 0n) return { subnet: subnetOf(value, 0, 4), wildcard: mask };
	return null;
}

// What a visitor typed for one network: a prefix, a netmask or a Cisco wildcard. When it is none of
// these, what is wrong with it. `wildcard` is the mask when it was read as one.
export function readSubnet(input: string): { subnet: Subnet; wildcard?: string } | { fault: string } {
	const cisco = ciscoWildcard(input.trim());
	if (cisco) return cisco;
	const subnet = parseSubnet(input);
	if (subnet) return { subnet };
	const text = input.trim();
	const example = 'such as 10.20.0.0/22 or 2001:db8::/48';
	const [, addressText, slash, rest] = text.match(/^([^\s/]+)\s*(\/?)\s*(.*)$/) ?? [];
	if (!addressText) return { fault: `Enter a network, ${example}.` };

	const address = parseAddress(addressText);
	if (!address) {
		const octets = addressText.split('.');
		const big = /^[\d.]+$/.test(addressText) && octets.length === 4 && octets.find((o) => Number(o) > 255);
		if (big) return { fault: `${big} is over 255, the most a part of an IPv4 address can be.` };
		if (octets.length === 4 && octets.every((o) => /^\d+$/.test(o))) return { fault: `Write ${addressText} without leading zeros: some systems read them as octal.` };
		if (/^[\d.]+$/.test(addressText)) return { fault: 'An IPv4 address has four numbers, such as 10.20.0.0.' };
		return { fault: `“${addressText}” is not an IPv4 or IPv6 address. Enter a network, ${example}.` };
	}
	const bits = bitsOf(address.family);
	if (!rest) return { fault: `Add a prefix length, such as ${address.family === 4 ? '/24' : '/64'}.` };
	if (slash && /^\d+$/.test(rest)) return { fault: `/${rest} is over /${bits}, the longest ${address.family === 4 ? 'IPv4' : 'IPv6'} prefix.` };
	const mask = parseAddress(rest);
	if (address.family === 6 || mask?.family !== 4) return { fault: `“${rest}” is not a prefix length${address.family === 4 ? ' or a netmask' : ''}. Write it as ${address.family === 4 ? '/24 or 255.255.255.0' : '/64'}.` };
	const inverted = parseSubnet(`${addressText} ${formatAddress(~mask.value & 0xffffffffn, 4)}`);
	if (inverted) return { subnet: inverted, wildcard: rest };
	return { fault: `${rest} is not a netmask: its ones must all come before its zeros, as in 255.255.252.0.` };
}

// A block being divided: a binary tree where each split makes two halves one bit longer.
export interface Block {
	network: bigint;
	prefix: number;
	parent?: Block;
	children?: [Block, Block];
}

// Returns the first half, so the caller can keep focus there.
export function divide(block: Block, bits: number): Block {
	const prefix = block.prefix + 1;
	const half = 1n << BigInt(bits - prefix);
	block.children = [
		{ network: block.network, prefix, parent: block },
		{ network: block.network + half, prefix, parent: block },
	];
	return block.children[0];
}

// Joins everything a block was divided into back into the block.
export function join(block: Block): Block {
	delete block.children;
	return block;
}

// A split makes at most 2^8 = 256 subnets: a /24 into /32s, or a /48 into /56s. More would make
// the table too long to use and the layout too long for the URL.
export const MAX_SPLIT_BITS = 8;

// Replaces whatever a block was divided into with equal subnets of the given prefix length.
export function splitTo(block: Block, prefix: number, bits: number): Block {
	if (!Number.isInteger(prefix) || prefix < block.prefix || prefix > bits || prefix - block.prefix > MAX_SPLIT_BITS) {
		throw new RangeError(`Cannot split /${block.prefix} into /${prefix}`);
	}
	join(block);
	if (prefix > block.prefix) {
		divide(block, bits);
		for (const child of block.children!) splitTo(child, prefix, bits);
	}
	return block;
}

// The prefix length shared by every subnet in a layout, or null when they differ.
export function evenPrefix(block: Block): number | null {
	const [first, ...rest] = leaves(block);
	return rest.every((leaf) => leaf.prefix === first.prefix) ? first.prefix : null;
}

export function leaves(block: Block): Block[] {
	return block.children ? block.children.flatMap(leaves) : [block];
}

// The tree in pre-order, 1 for a divided block and 0 for a leaf, for keeping it in the URL.
export function encodeTree(block: Block): string {
	return block.children ? `1${encodeTree(block.children[0])}${encodeTree(block.children[1])}` : '0';
}

export function decodeTree(code: string, network: bigint, prefix: number, bits: number): Block | null {
	let i = 0;
	const build = (network: bigint, prefix: number, parent?: Block): Block | null => {
		const block: Block = { network, prefix, parent };
		const bit = code[i++];
		if (bit === '1') {
			if (prefix >= bits) return null;
			const first = divide(block, bits);
			const a = build(first.network, prefix + 1, block);
			const b = a && build(block.children![1].network, prefix + 1, block);
			if (!a || !b) return null;
			block.children = [a, b];
		} else if (bit !== '0') {
			return null;
		}
		return block;
	};
	const root = build(network, prefix);
	return root && i === code.length ? root : null;
}

// Address ranges, for working with lists of prefixes. A range is inclusive at both ends.
export interface Range {
	family: Family;
	start: bigint;
	end: bigint;
}

export interface Prefix {
	family: Family;
	network: bigint;
	prefix: number;
}

export const cidr = (p: Prefix) => `${formatAddress(p.network, p.family)}/${p.prefix}`;

export function prefixToRange({ family, network, prefix }: Prefix): Range {
	return { family, start: network, end: network + (1n << BigInt(bitsOf(family) - prefix)) - 1n };
}

// The fewest prefixes that exactly cover a range: at each step, the largest block that starts
// on the current address and doesn't run past the end.
export function rangeToPrefixes({ family, start, end }: Range): Prefix[] {
	const bits = bitsOf(family);
	const out: Prefix[] = [];
	while (start <= end) {
		let size = 0;
		while (size < bits && ((start >> BigInt(size)) & 1n) === 0n) size++;
		while (size > 0 && start + (1n << BigInt(size)) - 1n > end) size--;
		out.push({ family, network: start, prefix: bits - size });
		start += 1n << BigInt(size);
	}
	return out;
}

const byStart = (a: Range, b: Range) => a.family - b.family || (a.start < b.start ? -1 : a.start > b.start ? 1 : 0);

// Sorts ranges and joins any that overlap or touch.
export function mergeRanges(ranges: Range[]): Range[] {
	const out: Range[] = [];
	for (const range of [...ranges].sort(byStart)) {
		const last = out.at(-1);
		if (last && last.family === range.family && range.start <= last.end + 1n) {
			if (range.end > last.end) last.end = range.end;
		} else {
			out.push({ ...range });
		}
	}
	return out;
}

// What's left of `ranges` after taking `remove` out.
export function subtractRanges(ranges: Range[], remove: Range[]): Range[] {
	let pieces = mergeRanges(ranges);
	for (const cut of mergeRanges(remove)) {
		pieces = pieces.flatMap((piece) => {
			if (piece.family !== cut.family || cut.end < piece.start || cut.start > piece.end) return [piece];
			const left = cut.start > piece.start ? [{ ...piece, end: cut.start - 1n }] : [];
			const right = cut.end < piece.end ? [{ ...piece, start: cut.end + 1n }] : [];
			return [...left, ...right];
		});
	}
	return pieces;
}

export const rangeSize = (r: Range) => r.end - r.start + 1n;

// The smallest single prefix that contains a whole range.
export function coveringPrefix({ family, start, end }: Range): Prefix {
	const bits = bitsOf(family);
	const diff = start ^ end;
	const prefix = bits - (diff === 0n ? 0 : diff.toString(2).length);
	return { family, network: start & maskFromPrefix(prefix, bits), prefix };
}

export interface Entry extends Range {
	text: string;
	// Set when the input had host bits set, e.g. 10.1.2.3/8, and was read as its network.
	normalized?: string;
}

// One item from a pasted list: a prefix, a single address, an IPv4 address with a netmask or a
// Cisco-style wildcard, or a range written "start - end".
export function parseEntry(text: string): Entry | null {
	const value = text.trim();
	const dash = value.match(/^(\S+?)\s*[-–—]\s*(\S+)$/);
	if (dash) {
		const a = parseAddress(dash[1]);
		const b = parseAddress(dash[2]);
		if (!a || !b || a.family !== b.family || a.value > b.value) return null;
		return { text: value, family: a.family, start: a.value, end: b.value };
	}

	const masked = value.match(/^([\d.]+)(?:\s+|\s*\/\s*)([\d.]+)$/);
	const cisco = ciscoWildcard(value)?.subnet;
	let subnet = cisco ?? parseSubnet(value);
	if (!subnet && masked) {
		const wildcard = parseAddress(masked[2]);
		if (wildcard?.family === 4) subnet = parseSubnet(`${masked[1]} ${formatAddress(~wildcard.value & 0xffffffffn, 4)}`);
	}
	if (subnet) {
		const entry: Entry = { text: value, ...prefixToRange(subnet) };
		if (subnet.address !== subnet.network || cisco?.prefix === 0) entry.normalized = cidr(subnet);
		return entry;
	}

	const address = parseAddress(value);
	return address && { text: value, family: address.family, start: address.value, end: address.value };
}

// Prefixes related to an announced one, as RIPEstat lists them, split by direction: those inside
// it (more specific) and those covering it (less specific). RIPEstat gives both kinds in one
// list: more specifics for 2001:4860::/32, less specifics such as 8.0.0.0/9 for 8.8.8.0/24.
// Entries that are neither, or that do not parse, are left out.
export function relatedPrefixes(announced: string, related: string[]): { more: string[]; less: string[] } {
	const base = parseSubnet(announced);
	const more: string[] = [];
	const less: string[] = [];
	if (!base) return { more, less };
	const inside = (outer: Subnet, inner: Subnet) => outer.family === inner.family && outer.prefix < inner.prefix && (inner.network & outer.netmask) === outer.network;
	for (const text of related) {
		const other = parseSubnet(text);
		if (!other) continue;
		if (inside(base, other)) more.push(text);
		else if (inside(other, base)) less.push(text);
	}
	return { more, less };
}

// The prefixes of one family in address order, the shorter mask first.
export function sortPrefixes(prefixes: string[], family: Family): string[] {
	return prefixes
		.map((text) => ({ text, subnet: parseSubnet(text) }))
		.filter((p): p is { text: string; subnet: Subnet } => p.subnet?.family === family)
		.sort((a, b) => (a.subnet.network < b.subnet.network ? -1 : a.subnet.network > b.subnet.network ? 1 : a.subnet.prefix - b.subnet.prefix))
		.map((p) => p.text);
}
