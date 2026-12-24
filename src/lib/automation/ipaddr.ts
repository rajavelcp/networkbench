// Network filters for the playground, after the ones in Ansible's ansible.utils collection
// (ipaddr, ipv4, ipv6, ipmath, nthhost, cidr_merge). They cover the queries network templates use
// most; they are not a full copy, and the playground page lists what each one does.
//
// The queries follow ansible.utils' own code (plugins/plugin_utils/base/ipaddr_utils.py and
// plugins/filter/nthhost.py, read on main on 2026-11-21), which works on netaddr's IPNetwork:
// - a value written with a prefix is a "network", one without is an "address" (a /32 or /128);
//   first_usable and last_usable refuse an address, and the empty query prints each its own way;
// - netaddr gives a network a broadcast address unless it has at most two addresses (/31, /32,
//   /127, /128), IPv6 included, so "broadcast" is the last address of an IPv6 network too;
// - in a list, the items whose answer is false or empty are left out.
import { type Family, type Subnet, cidr, formatAddress, maskFromPrefix, mergeRanges, parseAddress, parseEntry, parseSubnet, rangeToPrefixes, subnetOf, bitsOf } from '../ip';
import { pyTruth } from './python';

type VType = 'address' | 'network';
interface Read {
	net: Subnet;
	vtype: VType;
}

const MAX_V4 = 1n << 32n;
const MAX_V6 = 1n << 128n;

// "10.1.1.5/24", "10.1.1.5 255.255.255.0", "10.1.1.5/255.255.255.0", a bare address, or a whole
// number, which Ansible reads as an address (1234 is 0.0.4.210; IPv6 when it is too large for
// IPv4, or for the ipv6 filter). Returns null for anything else.
function readValue(value: unknown, family?: Family): Read | null {
	if (value === true || !pyTruth(value)) return null;
	if (typeof value !== 'string' && typeof value !== 'number') return null;
	const text = String(value).trim();
	if (/^\d+$/.test(text)) {
		const n = BigInt(text);
		const v6 = family === 6 || n >= MAX_V4;
		if (n >= (v6 ? MAX_V6 : MAX_V4)) return null;
		return { net: subnetOf(n, v6 ? 128 : 32, v6 ? 6 : 4), vtype: 'address' };
	}
	if (typeof value === 'number') return null;
	const spaced = text.replace(/\/(\d+\.\d+\.\d+\.\d+)$/, ' $1');
	if (spaced.includes('/') || spaced.includes(' ')) {
		const net = parseSubnet(spaced);
		return net && { net, vtype: 'network' };
	}
	const address = parseAddress(spaced);
	return address && { net: subnetOf(address.value, bitsOf(address.family), address.family), vtype: 'address' };
}

// The value as a network, or null: for the other filters, which take a bare address as a /32.
export const readIp = (value: unknown): Subnet | null => readValue(value)?.net ?? null;

const fmt = (value: bigint, family: Family) => formatAddress(value, family);

// "public" and "private" follow netaddr's IPAddress.is_global(), which ansible.utils uses (it needs
// netaddr 0.10.1 or later; is_global is in 1.0 and later). The lists are netaddr's, copied from
// netaddr/ip/__init__.py on master on 2026-11-21: IANA's special-purpose blocks that are not
// globally reachable, and the blocks inside them that are. Anything else is global, multicast
// included.
const blocks = (list: string[]) =>
	list.map((text) => {
		const net = parseSubnet(text)!;
		return { family: net.family, network: net.network, mask: maskFromPrefix(net.prefix, net.bits) };
	});
const NOT_GLOBAL = blocks([
	'0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.0.170/31',
	'192.0.2.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '240.0.0.0/4', '255.255.255.255/32',
	'::1/128', '::/128', '::ffff:0:0/96', '64:ff9b:1::/48', '100::/64', '2001::/23', '2001:db8::/32', '2002::/16', 'fc00::/7', 'fe80::/10',
]);
const GLOBAL_EXCEPTIONS = blocks([
	'192.0.0.9/32', '192.0.0.10/32',
	'2001:1::1/128', '2001:1::2/128', '2001:3::/32', '2001:4:112::/48', '2001:20::/28', '2001:30::/28',
]);
const inAny = (list: ReturnType<typeof blocks>, family: Family, address: bigint) =>
	list.some((b) => b.family === family && (address & b.mask) === b.network);
const isGlobal = (family: Family, address: bigint) => !inAny(NOT_GLOBAL, family, address) || inAny(GLOBAL_EXCEPTIONS, family, address);

// ansible.utils' _public_query: unicast, global, not loopback, and not shaped like a netmask or a
// host mask (netaddr's is_netmask and is_hostmask), so 128.0.0.0 and 1.255.255.255 are not public.
function isPublicAddress(family: Family, address: bigint): boolean {
	const bits = BigInt(bitsOf(family));
	const max = (1n << bits) - 1n;
	const powerOfTwo = (n: bigint) => (n & (n - 1n)) === 0n;
	const multicast = family === 4 ? address >> 28n === 0xen : address >> 120n === 0xffn;
	const loopback = family === 4 ? address >> 24n === 127n : address === 1n;
	return !multicast && isGlobal(family, address) && !loopback && !powerOfTwo((address ^ max) + 1n) && !powerOfTwo(address + 1n);
}

// A count as a number while it fits, so arithmetic in a template works, otherwise as text.
const count = (n: bigint) => (n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n.toString());

type Query = string | number | undefined | null;

const QUERIES =
	'address, network, netmask, hostmask, wildcard, prefix, broadcast, size, cidr, net, subnet, network/prefix, host/prefix, address/prefix, network_netmask, network_wildcard, first_usable, last_usable, host, public, private, version, or a number';

function query({ net, vtype }: Read, q: Query, value: unknown): unknown {
	const address = fmt(net.address, net.family);
	const withPrefix = `${address}/${net.prefix}`;
	const size = net.total;
	// netaddr has no broadcast address for a network of one or two addresses.
	const broadcast = size > 2n ? net.last : null;
	const network = net.network === net.address;

	if (q === undefined || q === null || q === '') return vtype === 'address' ? address : withPrefix;

	// A number picks an address inside the network, keeping the prefix: '10.0.0.0/24' | ipaddr(5)
	// is 10.0.0.5/24, and -1 the last. A single address is left as it is.
	if (typeof q === 'number' || /^-?\d+$/.test(q)) {
		if (typeof q === 'number' && !Number.isInteger(q)) return false;
		if (size === 1n) return vtype === 'address' ? address : withPrefix;
		const n = BigInt(q);
		const picked = n >= 0n ? net.network + n : net.last + n + 1n;
		if (picked < net.network || picked > net.last) return false;
		return `${fmt(picked, net.family)}/${net.prefix}`;
	}

	switch (q) {
		case 'address':
			// Not the network address of an IPv4 block that has a broadcast address.
			return size === 1n || !network || broadcast === null || net.family === 6 ? address : null;
		case 'network':
			return fmt(net.network, net.family);
		case 'netmask':
			return fmt(net.netmask, net.family);
		case 'hostmask':
		case 'wildcard':
			return fmt(net.wildcard, net.family);
		case 'prefix':
			return net.prefix;
		case 'broadcast':
			return broadcast === null ? null : fmt(broadcast, net.family);
		case 'size':
			return count(size);
		case 'cidr':
			return withPrefix;
		case 'net':
			return size > 1n && network ? cidr(net) : null;
		case 'subnet':
		case 'network/prefix':
			return cidr(net);
		case 'host':
			return size === 1n || !network || broadcast === null ? withPrefix : null;
		case 'host/prefix':
		case 'address/prefix':
			return size > 2n && (net.address === net.network || net.address === broadcast) ? false : withPrefix;
		case 'network_netmask':
			return `${fmt(net.network, net.family)} ${fmt(net.netmask, net.family)}`;
		case 'network_wildcard':
			return `${fmt(net.network, net.family)} ${fmt(net.wildcard, net.family)}`;
		case 'first_usable':
		case 'last_usable': {
			if (vtype === 'address') throw new Error(`ipaddr('${q}') needs a network with a prefix, such as 10.0.0.0/24, not the single address ${address}.`);
			if (size === 1n) return null;
			if (size === 2n) return fmt(q === 'first_usable' ? net.network : net.last, net.family);
			return fmt(q === 'first_usable' ? net.network + 1n : net.last - 1n, net.family);
		}
		case 'public':
			return isPublicAddress(net.family, net.address) ? value : null;
		case 'private':
			return isGlobal(net.family, net.address) ? null : value;
		case 'version':
			return net.family;
		default:
			throw new Error(`ipaddr has no query "${q}". Supported: ${QUERIES}.`);
	}
}

// Ansible's rule for lists: the filter runs on each item, and items whose answer is false or
// empty are left out.
function eachOrOne(value: unknown, fn: (item: unknown) => unknown): unknown {
	if (!Array.isArray(value)) return fn(value);
	return value.map(fn).filter(pyTruth);
}

// With no query, returns the value written as netaddr writes it when it is a valid address or
// network, else false. 'public' and 'private' work as tests too: they return the value, or nothing.
const filterFor = (family?: Family) => (value: unknown, q?: Query) =>
	eachOrOne(value, (item) => {
		const read = readValue(item, family);
		if (!read || (family && read.net.family !== family)) return false;
		return query(read, q, item);
	});

export const ipaddr = filterFor();
export const ipv4 = filterFor(4);
export const ipv6 = filterFor(6);

// The address n steps from this one: '10.0.0.1' | ipmath(5) is 10.0.0.6. As in ansible.utils'
// ipmath.py, a value with a prefix counts from its own address, not its network:
// '192.168.1.1/24' | ipmath(5) is 192.168.1.6.
export function ipmath(value: unknown, n: number | string): string {
	const net = readIp(value);
	if (!net) throw new Error(`ipmath: "${String(value)}" is not an IP address.`);
	if (!/^-?\d+$/.test(String(n).trim())) throw new Error(`ipmath: you must pass an integer for arithmetic; ${String(n)} is not a valid integer.`);
	const result = net.address + BigInt(String(n).trim());
	if (result < 0n || result >= 1n << BigInt(net.bits)) throw new Error(`ipmath: ${String(value)} + ${n} is outside the IPv${net.family} address space.`);
	return fmt(result, net.family);
}

// The nth address of the network a value is in, without the prefix: '10.0.0.0/24' | nthhost(1) is
// 10.0.0.1, and -1 the last. As in Ansible, the value is taken as its network first, and an index
// past the end gives false.
export function nthhost(value: unknown, n: number | string): string | false {
	const net = readIp(value);
	if (!net || !/^-?\d+$/.test(String(n).trim())) return false;
	const nth = BigInt(String(n).trim());
	if (nth >= net.total) return false;
	if (nth < -net.total) throw new Error(`nthhost: ${n} is outside ${cidr(net)}.`);
	return fmt(nth >= 0n ? net.network + nth : net.last + nth + 1n, net.family);
}

// The fewest prefixes that cover a list of networks: overlapping and adjacent ones are joined.
export function cidr_merge(value: unknown): string[] {
	if (!Array.isArray(value)) throw new Error('cidr_merge needs a list of networks.');
	const ranges = value.map((item) => {
		const entry = parseEntry(String(item));
		if (!entry) throw new Error(`cidr_merge: "${String(item)}" is not a network.`);
		return entry;
	});
	return mergeRanges(ranges).flatMap(rangeToPrefixes).map(cidr);
}

export const networkFilters = { ipaddr, ipv4, ipv6, ipmath, nthhost, cidr_merge };
