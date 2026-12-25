// What Azure, AWS, Google Cloud and Oracle Cloud change about a subnet, for the subnet calculator
// and the VLSM planner: the addresses they reserve and the sizes they take. Tests: tests/cloud.test.ts. From the documents
// linked in src/data/sources.ts:
// - AWS, "Subnet CIDR blocks": IPv4 /16 to /28; IPv6 /44 to /64 in steps of 4; the first four
//   addresses and the last are reserved, in IPv6 too.
// - Azure, "Virtual Network FAQ": IPv4 /2 to /29, the first four and the last reserved; IPv6
//   exactly /64. For IPv6, "Conceptual planning for IPv6 networking" names only the first four as reserved.
// - Google Cloud, "Subnets": IPv4 /4 to /29, with /8 advised as the largest, as most larger ranges are
//   refused; the first two and the last two addresses of the primary range are reserved, none of a
//   secondary range. IPv6 exactly /64: the first and last /96 of an internal one are reserved, and
//   the second half of an external one is for load balancers.
// - Oracle Cloud, "Networking Overview" and "IPv6 Addresses": IPv4 /16 to /30, the first two and the
//   last reserved; IPv6 exactly /64, the first four and the last four reserved. ("Overview of VCNs
//   and Subnets" says three in IPv6 too; the longer list, from the IPv6 page, is the safe one.)
// The sizes single services need (gateways, firewalls) are left out on purpose: they change.

import { type Family, type Subnet, formatAddress, subnetOf } from './ip';

export type Cloud = 'azure' | 'aws' | 'gcp' | 'oci';

interface Rules {
	name: string;
	// The largest and the smallest subnet, as prefix lengths, and the step between sizes.
	sizes: Record<Family, { largest: number; smallest: number; step: number }>;
	// What each IPv4 address the cloud keeps is for, at the start of the subnet and at its end.
	start: string[];
	end: string[];
}

const RULES: Record<Cloud, Rules> = {
	azure: {
		name: 'Azure',
		sizes: { 4: { largest: 2, smallest: 29, step: 1 }, 6: { largest: 64, smallest: 64, step: 1 } },
		start: ['network address', 'default gateway', 'Azure DNS', 'Azure DNS'],
		end: ['broadcast address'],
	},
	aws: {
		name: 'AWS',
		sizes: { 4: { largest: 16, smallest: 28, step: 1 }, 6: { largest: 44, smallest: 64, step: 4 } },
		start: ['network address', 'VPC router', 'DNS (AWS keeps it in every subnet)', 'kept by AWS for future use'],
		end: ['broadcast address'],
	},
	gcp: {
		name: 'Google Cloud',
		sizes: { 4: { largest: 4, smallest: 29, step: 1 }, 6: { largest: 64, smallest: 64, step: 1 } },
		start: ['network address', 'default gateway'],
		end: ['kept by Google Cloud for future use', 'broadcast address'],
	},
	oci: {
		name: 'Oracle Cloud',
		sizes: { 4: { largest: 16, smallest: 30, step: 1 }, 6: { largest: 64, smallest: 64, step: 1 } },
		start: ['network address', 'default gateway'],
		end: ['broadcast address'],
	},
};

// How many addresses no host can have at the start and at the end of an IPv4 subnet.
export const reservedEnds = (cloud: Cloud) => ({ start: RULES[cloud].start.length, end: RULES[cloud].end.length });
export const reservedCount = (cloud: Cloud) => RULES[cloud].start.length + RULES[cloud].end.length;

// A choice as the page or a link holds it; anything else is the standard rules.
export const readCloud = (value: string | null): Cloud | null => (value && Object.hasOwn(RULES, value) ? (value as Cloud) : null);

export const cloudName = (cloud: Cloud) => RULES[cloud].name;
export const cloudSizes = (cloud: Cloud, family: Family = 4) => RULES[cloud].sizes[family];

// Why the cloud takes no subnet of this size, in two words, or null when it does.
export function sizeFault(prefix: number, family: Family, cloud: Cloud | null): 'too large' | 'too small' | 'not allowed' | null {
	if (!cloud) return null;
	const { largest, smallest, step } = cloudSizes(cloud, family);
	if (prefix < largest) return 'too large';
	if (prefix > smallest) return 'too small';
	return (prefix - largest) % step ? 'not allowed' : null;
}

// The same as a sentence, with the sizes it does take.
export function sizeWarning(prefix: number, family: Family, cloud: Cloud | null): string {
	const fault = sizeFault(prefix, family, cloud);
	if (!cloud || !fault) return '';
	const { largest, smallest, step } = cloudSizes(cloud, family);
	const takes = largest === smallest ? `exactly /${largest}` : `/${largest} to /${smallest}${step > 1 ? ` in steps of ${step}` : ''}`;
	const what = `${cloudName(cloud)} takes ${family === 4 ? 'IPv4' : 'IPv6'} subnets of ${takes}, so a /${prefix} is ${fault}`;
	return `${what}${fault === 'too small' ? '.' : '. Divide it below.'}`;
}

// What to know about an IPv4 subnet of a size the cloud does take, or nothing.
export function sizeNote(prefix: number, family: Family, cloud: Cloud | null): string {
	if (cloud !== 'gcp' || family !== 4 || sizeFault(prefix, family, cloud)) return '';
	const large = prefix < 8 ? `Google Cloud refuses most ranges larger than a /8 and advises a /8 at most. ` : '';
	return `${large}${SECONDARY}`;
}
const SECONDARY = 'These are the rules for a primary range. In a secondary range, every address can be used.';

// What the cloud keeps in every IPv4 subnet, as a sentence for the VLSM planner.
export function reservedNote(cloud: Cloud): string {
	const { start, end } = reservedEnds(cloud);
	const words = ['', '', ' two', ' three', ' four'];
	const kept = `${cloudName(cloud)} keeps ${start + end} addresses in every subnet, the first${words[start]} and the last${words[end]}, and its smallest subnet is a /${cloudSizes(cloud).smallest}.`;
	return cloud === 'gcp' ? `${kept} ${SECONDARY}` : kept;
}

// The addresses hosts can have in an IPv4 subnet, or null for a size the cloud does not take.
// An IPv6 subnet is counted whole, as it is without a cloud.
export function hostsIn(s: Subnet, cloud: Cloud | null): Pick<Subnet, 'first' | 'lastUsable' | 'usable'> | null {
	if (!cloud) return s;
	if (sizeFault(s.prefix, s.family, cloud)) return null;
	if (s.family === 6) return s;
	const { start, end } = reservedEnds(cloud);
	return { first: s.network + BigInt(start), lastUsable: s.last - BigInt(end), usable: s.total - BigInt(start + end) };
}

// Each address the cloud keeps for itself, and what for.
export function reservedIn(s: Subnet, cloud: Cloud): { address: string; use: string }[] {
	const at = (value: bigint) => formatAddress(value, s.family);
	const kept = `kept by ${cloudName(cloud)}`;
	if (s.family === 6) {
		if (cloud === 'gcp') {
			// Whole ranges, not single addresses. Google's internal subnets are unique local.
			const range = (network: bigint, prefix: number) => `${at(network)}/${prefix}`;
			if (s.kind.startsWith('Unique local')) return [s.network, subnetOf(s.last, 96, 6).network].map((network) => ({ address: range(network, 96), use: kept }));
			return [{ address: range(subnetOf(s.last, 65, 6).network, 65), use: 'for load balancers, not VMs' }];
		}
		// The IPv6 documents name a use for the router's address alone.
		const list = [0n, 1n, 2n, 3n].map((i) => ({ address: at(s.network + i), use: cloud === 'aws' && i === 1n ? RULES.aws.start[1] : kept }));
		const last = { azure: [], aws: [0n], oci: [3n, 2n, 1n, 0n] }[cloud];
		return [...list, ...last.map((i) => ({ address: at(s.last - i), use: kept }))];
	}
	const { start, end } = RULES[cloud];
	return [
		...start.map((use, i) => ({ address: at(s.network + BigInt(i)), use })),
		...end.map((use, i) => ({ address: at(s.last - BigInt(end.length - 1 - i)), use })),
	];
}
