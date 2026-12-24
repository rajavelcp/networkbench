// Dividing an IPv4 block among subnets of different sizes, for the VLSM planner. Tests:
// tests/vlsm.test.ts.

import { type Cloud, RESERVED, cloudName, cloudSizes } from './cloud';
import { type Prefix, type Range, type Subnet, cidr, formatAddress, maskFromPrefix, mergeRanges, prefixToRange, rangeSize, rangeToPrefixes, subtractRanges } from './ip';

export interface Need {
	name: string;
	hosts: number;
	// Its place in the list.
	order: number;
	prefix: number;
}
export type Allocation = Need & { subnet: Prefix };

export interface NeedOptions {
	// Room to grow, in percent.
	growth: number;
	// A /31 for a need of one or two hosts.
	p2p: boolean;
	// Whose rules a subnet follows; null for the standard ones.
	cloud?: Cloud | null;
}

// One need on each line, its name and then a host count; empty lines and comments (#) are left
// out. `skipped` says which lines have no count, `oversized` which needs no subnet of the cloud can
// hold. A cloud has no point-to-point links: no /31, and growth on every need.
export function readNeeds(text: string, { growth, p2p, cloud = null }: NeedOptions): { needs: Need[]; skipped: string[]; oversized: string[] } {
	const needs: Need[] = [];
	const oversized: string[] = [];
	const sizes = cloud ? cloudSizes(cloud) : { largest: 0, smallest: 30 };
	const reserved = cloud ? RESERVED : 2;
	const skipped: string[] = [];
	text.split('\n').forEach((raw, i) => {
		const line = raw.trim();
		if (!line || line.startsWith('#')) return;
		const match = line.match(/^(.*?)[\s,;:]*(\d+)$/);
		const hosts = match ? Number(match[2]) : NaN;
		if (!match || hosts < 1) {
			skipped.push(`Line ${i + 1}: “${line}” needs a host count at the end.`);
			return;
		}
		// Growth isn't added to point-to-point links: they stay at two hosts.
		const wanted = !cloud && hosts <= 2 ? hosts : Math.ceil(hosts * (1 + growth / 100));
		const fits = Math.min(sizes.smallest, 32 - Math.ceil(Math.log2(wanted + reserved)));
		const order = needs.length + oversized.length;
		const name = match[1].trim() || `Subnet ${order + 1}`;
		if (cloud && fits < sizes.largest) {
			const most = 2 ** (32 - sizes.largest) - reserved;
			oversized.push(`“${name}” needs room for ${wanted.toLocaleString('en')} hosts. The largest ${cloudName(cloud)} subnet, a /${sizes.largest}, holds ${most.toLocaleString('en')}: split it over several.`);
			return;
		}
		needs.push({ name, hosts, order, prefix: !cloud && p2p && wanted <= 2 ? 31 : Math.max(0, fits) });
	});
	return { needs, skipped, oversized };
}

const sizeOf = (prefix: number) => 1n << BigInt(32 - prefix);

export interface Plan {
	// In address order.
	placed: Allocation[];
	// Those that did not fit, in the order they were listed.
	failed: Need[];
	free: Prefix[];
	// Addresses in the allocated subnets.
	used: bigint;
	// The parts of the block that were in use before the plan.
	taken: Prefix[];
	takenSize: bigint;
}

// `inUse`: addresses the plan must keep clear of. What lies outside the block is left out.
export function planSubnets(block: Subnet, needs: Need[], inUse: Range[] = []): Plan {
	const whole = prefixToRange(block);
	const taken = mergeRanges(
		inUse
			.filter((r) => r.family === 4 && r.start <= whole.end && r.end >= whole.start)
			.map((r) => ({ family: 4, start: r.start < whole.start ? whole.start : r.start, end: r.end > whole.end ? whole.end : r.end })),
	);
	// Largest first, each in the smallest free block that holds it, the lowest of those: the large
	// free blocks stay whole. In an empty block that puts the allocations one after another.
	const placed: Allocation[] = [];
	const failed: Need[] = [];
	let free = subtractRanges([whole], taken).flatMap(rangeToPrefixes);
	for (const need of [...needs].sort((a, b) => a.prefix - b.prefix || a.order - b.order)) {
		const home = free.filter((f) => f.prefix <= need.prefix).sort((a, b) => b.prefix - a.prefix || (a.network < b.network ? -1 : 1))[0];
		if (!home) {
			failed.push(need);
			continue;
		}
		const subnet: Prefix = { family: 4, network: home.network, prefix: need.prefix };
		placed.push({ ...need, subnet });
		free = free.flatMap((f) => (f === home ? subtractRanges([prefixToRange(home)], [prefixToRange(subnet)]).flatMap(rangeToPrefixes) : [f]));
	}
	placed.sort((a, b) => (a.subnet.network < b.subnet.network ? -1 : 1));
	return {
		placed,
		failed: failed.sort((a, b) => a.order - b.order),
		free: subtractRanges([whole], [...taken, ...placed.map((n) => prefixToRange(n.subnet))]).flatMap(rangeToPrefixes),
		used: placed.reduce((sum, n) => sum + sizeOf(n.prefix), 0n),
		taken: taken.flatMap(rangeToPrefixes),
		takenSize: taken.reduce((sum, r) => sum + rangeSize(r), 0n),
	};
}

const text = (value: bigint) => formatAddress(value, 4);

// An allocation as the table and the CSV show it. A /31 or /32 has no network or broadcast
// address of its own, so every address in it can be used. A cloud keeps the first four and the last.
export function describeAllocation({ name, hosts, prefix, subnet }: Allocation, cloud: Cloud | null = null) {
	const range = prefixToRange(subnet);
	const tiny = prefix >= 31;
	const reserved = tiny ? 0 : cloud ? RESERVED : 2;
	return {
		name,
		hosts,
		subnet: cidr(subnet),
		mask: text(maskFromPrefix(prefix, 32)),
		first: text(tiny ? range.start : range.start + BigInt(reserved - 1)),
		last: text(tiny ? range.end : range.end - 1n),
		broadcast: tiny ? '' : text(range.end),
		usable: 2 ** (32 - prefix) - reserved,
	};
}
