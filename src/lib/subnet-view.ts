// What the subnet calculator shows, worked out without the page: the facts about a subnet and
// how they are laid out, the "Split into" choices, the Join columns beside a divided block,
// and what the address bar and the Copy button get. The maths is in ip.ts; the page
// (src/pages/tools/subnet.astro) turns these into elements, and tests/subnet-view.test.ts
// covers them.
import { type Cloud, cloudName, hostsIn, reservedIn, sizeFault } from './cloud';
import { type Block, type Family, type Subnet, MAX_SPLIT_BITS, bitsOf, cidr, decodeTree, encodeTree, evenPrefix, expandIPv6, formatAddress, hexIPv4, isPublic, leaves, mixedKinds, readSubnet, reverseZones, subnetOf } from './ip';

// A fact's value: text, an address count (with text after it), a reverse zone with a note,
// the lookups for a public address, the addresses a cloud reserves, or the address in binary, which the page draws.
export type FactValue =
	| string
	| { count: bigint; after?: string }
	| { text: string; note: string }
	| { whois: string; dns?: string }
	| { reserved: { address: string; use: string }[] }
	| { binary: true };

// On a wide screen two facts share a line; "wide" ones take a whole line. "plain" is text in
// the page's own type, not monospace; "binary" is the bits. `copy` is what the fact's Copy
// button puts on the clipboard: one value as a config takes it, so a netmask without its
// "(/22)". Facts with two values (a range) or none to paste (a count, the type) have none.
export interface Fact {
	label: string;
	value: FactValue;
	cls?: string;
	copy?: string;
}

// The reverse DNS zone (or zones) to delegate for the block, or the PTR name of one address.
function reverseFact(s: Subnet): Fact {
	const zones = reverseZones(s.network, s.prefix, s.family);
	if (s.prefix === s.bits) return { label: 'PTR name', value: zones.first, cls: 'wide', copy: zones.first };
	if (zones.partOf) {
		return {
			label: 'Reverse zone',
			value: { text: zones.first, note: 'Smaller than a /24, so its PTR records go in this zone, or are delegated from it as RFC 2317 describes.' },
			cls: 'wide',
			copy: zones.first,
		};
	}
	if (zones.count === 1) return { label: 'Reverse zone', value: zones.first, cls: 'wide', copy: zones.first };
	return {
		label: 'Reverse zones',
		value: { text: `${zones.first}\n… ${zones.last}`, note: `${zones.count} zones: reverse zones end on ${s.family === 4 ? 'an octet' : 'a nibble'} boundary.` },
		cls: 'wide',
	};
}

// The facts in the order they are shown, which pairs related ones: netmask with wildcard,
// broadcast with hosts. With a cloud, the hosts are what is left after the addresses it reserves,
// which are listed; for a size it does not take there are none.
export function subnetFacts(s: Subnet, cloud: Cloud | null = null): Fact[] {
	const fmt = (value: bigint) => formatAddress(value, s.family);
	const hosts = hostsIn(s, cloud);
	const type = mixedKinds(s) ? `${s.kind}, with other types in the block` : s.kind;
	const hostCount = (): FactValue => {
		if (!hosts) return `None, ${sizeFault(s.prefix, s.family, cloud)}`;
		if (s.prefix === 32) return '1 (single host)';
		if (s.prefix === 31) return '2 (point-to-point, RFC 3021)';
		return { count: hosts.usable, after: ` usable of ${s.total.toLocaleString('en')}` };
	};
	const facts: Fact[] =
		s.family === 4
			? [
					{ label: 'Address', value: fmt(s.address), copy: fmt(s.address) },
					{ label: 'Network', value: `${fmt(s.network)}/${s.prefix}`, copy: `${fmt(s.network)}/${s.prefix}` },
					{ label: 'Netmask', value: `${fmt(s.netmask)}  (/${s.prefix})`, copy: fmt(s.netmask) },
					{ label: 'Wildcard', value: fmt(s.wildcard), copy: fmt(s.wildcard) },
					s.prefix >= 31 ? { label: 'Broadcast', value: 'None' } : { label: 'Broadcast', value: fmt(s.last), copy: fmt(s.last) },
					{ label: 'Hosts', value: hostCount() },
					{ label: 'Host range', value: hosts ? `${fmt(hosts.first)} – ${fmt(hosts.lastUsable)}` : 'None' },
					{ label: 'Type', value: type, cls: 'plain' },
					{ label: 'Hex', value: hexIPv4(s.address).join('  ') },
					{ label: 'Decimal', value: s.address.toString(), copy: s.address.toString() },
					reverseFact(s),
					{ label: 'Binary', value: { binary: true }, cls: 'binary wide' },
				]
			: [
					{ label: 'Address', value: fmt(s.address), cls: 'wide', copy: fmt(s.address) },
					{ label: 'Expanded', value: expandIPv6(s.address), cls: 'wide', copy: expandIPv6(s.address) },
					{ label: 'Network', value: `${fmt(s.network)}/${s.prefix}`, cls: 'wide', copy: `${fmt(s.network)}/${s.prefix}` },
					{ label: 'Range', value: `${fmt(s.first)} – ${fmt(s.last)}`, cls: 'wide' },
					{ label: 'Addresses', value: { count: s.total } },
					...(s.prefix <= 64 ? [{ label: '/64 subnets', value: { count: 1n << BigInt(64 - s.prefix) } }] : []),
					// With /64 subnets beside Addresses, Type is left without a partner.
					{ label: 'Type', value: type, cls: s.prefix <= 64 ? 'plain wide' : 'plain' },
					reverseFact(s),
					{ label: 'Binary', value: { binary: true }, cls: 'binary wide' },
				];

	// Public addresses can be looked up on the internet; private and special ones cannot. A
	// single address gets reverse DNS too; a whole network is looked up as a prefix.
	if (isPublic(s.kind)) {
		const host = s.address !== s.network || s.prefix === s.bits;
		const whois = host ? fmt(s.address) : `${fmt(s.network)}/${s.prefix}`;
		const lookups: Fact = { label: 'Look up', value: host ? { whois, dns: fmt(s.address) } : { whois }, cls: 'plain wide' };
		facts.splice(facts.findIndex((f) => f.label === 'Type') + 1, 0, lookups);
	}
	if (cloud && hosts) {
		facts.splice(facts.findIndex((f) => f.label === 'Type') + 1, 0, { label: 'Reserved', value: { reserved: reservedIn(s, cloud) }, cls: 'wide' });
	}
	return facts;
}

// --- Dividing

// The block being divided, with its family.
export interface Tree {
	family: Family;
	root: Block;
}

// The tree for a subnet: the one already shown when it is the same block, so fixing a typo
// brings the layout back; else the layout in the link, `code`; else the undivided block.
export function treeFor(subnet: Subnet, shown: Tree | null, code?: string | null): Tree {
	const { family, network, prefix, bits } = subnet;
	if (shown?.family === family && shown.root.network === network && shown.root.prefix === prefix) return shown;
	return { family, root: (code && decodeTree(code, network, prefix, bits)) || { network, prefix } };
}

// The sizes the whole block can be split into, each with what it gives. The size every
// subnet has now, if they all have one, is the one selected.
export function splitChoices({ family, root }: Tree, cloud: Cloud | null = null): { prefix: number; label: string; selected: boolean }[] {
	const even = evenPrefix(root);
	const choices = [];
	for (let prefix = root.prefix + 1; prefix <= Math.min(bitsOf(family), root.prefix + MAX_SPLIT_BITS); prefix++) {
		const subnets = (2 ** (prefix - root.prefix)).toLocaleString('en');
		let size = '';
		const fault = sizeFault(prefix, family, cloud);
		if (fault) size = `, ${fault} for ${cloudName(cloud!)}`;
		else if (family === 4) {
			const hosts = hostsIn(subnetOf(root.network, prefix, family), cloud)!.usable;
			size = ` of ${hosts.toLocaleString('en')} ${hosts === 1n ? 'host' : 'hosts'}`;
		}
		choices.push({ prefix, label: `/${prefix} (${subnets} subnets${size})`, selected: prefix === even });
	}
	return choices;
}

// How much of the bar a subnet takes, relative to the smallest possible share.
export const share = (root: Block, block: Block) => 2 ** (root.prefix - block.prefix);

// One cell in the Join columns, as on the classic visual subnet calculators: one column per
// level, the root on the right. A divided block spans the rows (subnets) it was divided into,
// `first` to `last`; a subnet's own cell reaches from the first Join column to its level's.
export interface JoinCell {
	block: Block;
	first: number;
	last: number;
	// 0 for the leftmost Join column.
	column: number;
	leaf: boolean;
}

// The Join cells in the order the page adds them (each block after the blocks under it), and
// how many Join columns there are.
export function joinLayout(root: Block): { depth: number; cells: JoinCell[] } {
	const depth = Math.max(...leaves(root).map((block) => block.prefix)) - root.prefix + 1;
	const cells: JoinCell[] = [];
	let next = 0;
	const walk = (block: Block) => {
		const first = next;
		if (block.children) block.children.forEach(walk);
		else next++;
		cells.push({ block, first, last: next - 1, column: depth - 1 - (block.prefix - root.prefix), leaf: !block.children });
	};
	walk(root);
	return { depth, cells };
}

// --- The address bar and Copy

// The typed text, the layout once the block is divided, and the cloud whose rules are chosen.
export function subnetParams(query: string, tree: Tree | null, cloud: Cloud | null = null): Record<string, string> {
	const q = query.trim();
	return { q, s: 'subnet' in readSubnet(q) && tree?.root.children ? encodeTree(tree.root) : '', c: cloud ?? '' };
}

// The current subnets, one per line, for an IPAM import, a spreadsheet or a prefix-list.
export const subnetList = ({ family, root }: Tree) =>
	leaves(root)
		.map((block) => cidr({ family, ...block }))
		.join('\n');
