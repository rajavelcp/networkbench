// What Azure and AWS change about a subnet, for the subnet calculator and the VLSM planner: the
// addresses they reserve and the sizes they take. Tests: tests/cloud.test.ts. From the documents
// linked in src/data/sources.ts:
// - AWS, "Subnet CIDR blocks": IPv4 /16 to /28; IPv6 /44 to /64 in steps of 4; the first four
//   addresses and the last are reserved, in IPv6 too.
// - Azure, "Virtual Network FAQ": IPv4 /2 to /29, the first four and the last reserved; IPv6
//   exactly /64. For IPv6, "Conceptual planning for IPv6 networking" names only the first four as reserved.
// The sizes single services need (gateways, firewalls) are left out on purpose: they change.

import { type Family, type Subnet, formatAddress } from './ip';

export type Cloud = 'azure' | 'aws';

interface Rules {
	name: string;
	// The largest and the smallest subnet, as prefix lengths, and the step between sizes.
	sizes: Record<Family, { largest: number; smallest: number; step: number }>;
	// What the second, third and fourth addresses are for.
	uses: [string, string, string];
	lastIPv6: boolean;
}

const RULES: Record<Cloud, Rules> = {
	azure: {
		name: 'Azure',
		sizes: { 4: { largest: 2, smallest: 29, step: 1 }, 6: { largest: 64, smallest: 64, step: 1 } },
		uses: ['default gateway', 'Azure DNS', 'Azure DNS'],
		lastIPv6: false,
	},
	aws: {
		name: 'AWS',
		sizes: { 4: { largest: 16, smallest: 28, step: 1 }, 6: { largest: 44, smallest: 64, step: 4 } },
		uses: ['VPC router', 'DNS (AWS keeps it in every subnet)', 'kept by AWS for future use'],
		lastIPv6: true,
	},
};

// Addresses no host can have in an IPv4 subnet, in both clouds.
export const RESERVED = 5;

// A choice as the page or a link holds it; anything else is the standard rules.
export const readCloud = (value: string | null): Cloud | null => (value === 'azure' || value === 'aws' ? value : null);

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

// The addresses hosts can have in an IPv4 subnet, or null for a size the cloud does not take.
// An IPv6 subnet is counted whole, as it is without a cloud.
export function hostsIn(s: Subnet, cloud: Cloud | null): Pick<Subnet, 'first' | 'lastUsable' | 'usable'> | null {
	if (!cloud) return s;
	if (sizeFault(s.prefix, s.family, cloud)) return null;
	if (s.family === 6) return s;
	return { first: s.network + 4n, lastUsable: s.last - 1n, usable: s.total - BigInt(RESERVED) };
}

// Each address the cloud keeps for itself, and what for.
export function reservedIn(s: Subnet, cloud: Cloud): { address: string; use: string }[] {
	const { uses, lastIPv6 } = RULES[cloud];
	const list = ['network address', ...uses].map((use, i) => ({ address: formatAddress(s.network + BigInt(i), s.family), use }));
	// The IPv6 documents name a use for the router's address alone.
	if (s.family === 6) list.forEach((item, i) => (item.use = cloud === 'aws' && i === 1 ? uses[0] : `kept by ${cloudName(cloud)}`));
	if (s.family === 4 || lastIPv6) list.push({ address: formatAddress(s.last, s.family), use: s.family === 4 ? 'broadcast address' : `kept by ${cloudName(cloud)}` });
	return list;
}
