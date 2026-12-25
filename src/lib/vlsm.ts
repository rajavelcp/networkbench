// Dividing an IPv4 block among subnets of different sizes, for the VLSM planner. Tests:
// tests/vlsm.test.ts.

import { type Cloud, cloudName, cloudSizes, reservedCount, reservedEnds } from './cloud';
import { plural } from './format';
import { type Prefix, type Range, type Subnet, cidr, formatAddress, maskFromPrefix, mergeRanges, prefixToRange, rangeSize, rangeToPrefixes, subtractRanges } from './ip';
import { readEntries } from './prefix-entries';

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

// The most hosts any IPv4 subnet holds.
const MOST = 2 ** 32 - 2;

// The name and host count of a line, or what is wrong with it. A count is a whole number after a
// space, a tab or a mark, so "VLAN20" is a name without one. In "Users 1,500" the comma can group
// thousands or stand between a name and a count: after a tab or another mark it groups them,
// otherwise the line is not read.
function readNeed(line: string): { name: string; hosts: number } | string {
	const text = line.replace(/(?<=\d)[\u00a0\u202f](?=\d{3}(?!\d))/g, '');
	const [, before, gap, count] = text.match(/^(.*?)(\s*)(\d{1,3}(?:,\d{3})+)$/) ?? [];
	if (count) {
		const hosts = Number(count.replaceAll(',', ''));
		if (gap.includes('\t') || /[,;:=]$/.test(before)) return { name: before.replace(/[\s,;:=]+$/, ''), hosts };
		if (gap || !before) return `“${line}” can be ${Number(count.split(',').at(-1)).toLocaleString('en')} or ${hosts.toLocaleString('en')} hosts. Write the count without a comma.`;
	}
	const match = text.match(/^(?:(.*?)[\s,;:=]+)?(\d+)$/);
	if (match && Number(match[2]) > 0) return { name: (match[1] ?? '').trim(), hosts: Number(match[2]) };
	return `“${line}” needs a host count at the end${!match && /\d$/.test(line) ? ', a whole number after a space' : ''}.`;
}

// One need on each line, its name and then a host count; empty lines and comments (#) are left
// out. `skipped` says which lines have no count, `oversized` which needs no subnet of the cloud can
// hold. A cloud has no point-to-point links: no /31, and growth on every need.
export function readNeeds(text: string, { growth, p2p, cloud = null }: NeedOptions): { needs: Need[]; skipped: string[]; oversized: string[] } {
	const needs: Need[] = [];
	const oversized: string[] = [];
	const sizes = cloud ? cloudSizes(cloud) : { largest: 0, smallest: 30 };
	const reserved = cloud ? reservedCount(cloud) : 2;
	const skipped: string[] = [];
	text.split('\n').forEach((raw, i) => {
		const line = raw.trim();
		if (!line || line.startsWith('#')) return;
		const need = readNeed(line);
		if (typeof need === 'string') {
			skipped.push(`Line ${i + 1}: ${need}`);
			return;
		}
		const { hosts } = need;
		// Growth isn't added to point-to-point links: they stay at two hosts. The percentage is taken
		// in whole numbers: 1860 * 1.1 is a hair over 2046, which doubled the subnet.
		const wanted = !cloud && hosts <= 2 ? hosts : Math.ceil((hosts * (100 + growth)) / 100);
		const fits = Math.min(sizes.smallest, 32 - Math.ceil(Math.log2(wanted + reserved)));
		const order = needs.length + oversized.length;
		const name = need.name || `Subnet ${order + 1}`;
		if (!cloud && wanted > MOST) {
			oversized.push(`“${name}” needs room for ${wanted.toLocaleString('en')} hosts, more than all of IPv4.`);
			return;
		}
		if (cloud && fits < sizes.largest) {
			const most = 2 ** (32 - sizes.largest) - reserved;
			oversized.push(`“${name}” needs room for ${wanted.toLocaleString('en')} hosts. The largest ${cloudName(cloud)} subnet, a /${sizes.largest}, holds ${most.toLocaleString('en')}: split it over several.`);
			return;
		}
		needs.push({ name, hosts, order, prefix: !cloud && p2p && wanted <= 2 ? 31 : fits });
	});
	return { needs, skipped, oversized };
}

// What the block already holds, and what to say about lines that were not read, or not whole. A
// default route, from a pasted route table, takes no address: it would leave nothing free.
export function readInUse(text: string, block: Subnet): { ranges: Range[]; notes: string[] } {
	const { entries, bad } = readEntries(text);
	const isDefault = (e: Range) => e.start === 0n && rangeSize(e) === 1n << BigInt(e.family === 4 ? 32 : 128);
	// A line can hold several, such as an ACL's source and destination: the plan keeps clear of all.
	const ranges = entries.flatMap((e) => [e, ...(e.more ?? []).map((m) => ({ ...m, line: e.line }))]).filter((e) => !isDefault(e));
	const outside = ranges.filter((e) => e.family !== 4 || e.start > block.last || e.end < block.network);
	const whole = ranges.find((e) => e.family === 4 && e.start <= block.network && e.end >= block.last);
	const notes = [
		...bad.map((b) => `Already in use, line ${b.line}: could not read “${b.text}”.`),
		...entries.filter(isDefault).map((e) => `Already in use, line ${e.line}: the default route was left out, as it holds no subnet.`),
	];
	if (whole) notes.push(`Already in use, line ${whole.line}: “${whole.text}” covers the whole block, so nothing in it is free.`);
	if (outside.length)
		notes.push(`${plural(outside.length, 'entry', 'entries')} already in use ${outside.length === 1 ? 'is' : 'are'} outside the block: ${outside.slice(0, 5).map((e) => e.text).join(', ')}${outside.length > 5 ? ' and more' : ''}.`);
	return { ranges, notes };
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
// address of its own, so every address in it can be used. A cloud keeps some at each end (reservedEnds).
export function describeAllocation({ name, hosts, prefix, subnet }: Allocation, cloud: Cloud | null = null) {
	const range = prefixToRange(subnet);
	const tiny = prefix >= 31;
	const { start, end } = tiny ? { start: 0, end: 0 } : cloud ? reservedEnds(cloud) : { start: 1, end: 1 };
	return {
		name,
		hosts,
		subnet: cidr(subnet),
		mask: text(maskFromPrefix(prefix, 32)),
		first: text(range.start + BigInt(start)),
		last: text(range.end - BigInt(end)),
		broadcast: tiny ? '' : text(range.end),
		usable: 2 ** (32 - prefix) - start - end,
	};
}
