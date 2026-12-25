// The address ranges AWS, Azure, Google Cloud and Oracle Cloud publish, for the cloud row of IP WHOIS: which service and region
// an address belongs to. scripts/update-cloud-ranges.mjs turns the providers' files into the lists
// under public/data/ every day, with the functions here, and the page reads them back.
//
// A list has a "# Published YYYY-MM-DD" line, then one line for each region, zone and set of services:
// region, zone, services (split by commas) and prefixes (split by spaces), with tabs between them.
// Region, zone and services are written as the provider writes them, so they can be searched for in
// its own file. Prefixes are in the form cidr() gives, as the page looks them up by that text.

// With their extensions, as Node runs this file as it is for the update script.
import { type Family, type Subnet, bitsOf, cidr, parseSubnet, subnetOf } from './ip.ts';

export interface CloudRange {
	// Empty when the provider ties the range to no region.
	region: string;
	// The AWS Local or Wavelength Zone, when that is where the addresses are announced from.
	zone: string;
	services: string[];
}

export interface CloudList {
	published: string;
	ranges: Map<string, CloudRange>;
}

export interface CloudMatch extends CloudRange {
	// The most specific listed prefix that covers what was looked up.
	prefix: string;
}

export type CloudId = 'aws' | 'azure' | 'azure-government' | 'azure-china' | 'google' | 'oracle';

// The noun is what the provider calls a named service; Google's list names none.
export const CLOUDS: Record<CloudId, { name: string; path: string; noun?: string }> = {
	aws: { name: 'AWS', path: '/data/aws-ranges.txt', noun: 'service' },
	azure: { name: 'Azure', path: '/data/azure-ranges.txt', noun: 'service tag' },
	// Clouds of their own, each with its own file, and not in the one for public Azure.
	'azure-government': { name: 'Azure Government', path: '/data/azure-government-ranges.txt', noun: 'service tag' },
	'azure-china': { name: 'Azure China', path: '/data/azure-china-ranges.txt', noun: 'service tag' },
	google: { name: 'Google Cloud', path: '/data/google-ranges.txt' },
	oracle: { name: 'Oracle Cloud', path: '/data/oracle-ranges.txt', noun: 'service tag' },
};

// The whole cloud, not a service: every AWS range is in AMAZON, AzureCloud is all of Azure's
// datacenters, and Google gives every range the service "Google Cloud".
const WHOLE = new Set(['AMAZON', 'AzureCloud', 'Google Cloud']);

const canonical = (prefix: string) => {
	const subnet = parseSubnet(prefix);
	if (!subnet) throw new Error(`Not a prefix: ${prefix}`);
	return cidr(subnet);
};

interface Row {
	prefix: string;
	region: string;
	zone: string;
	service: string;
}

function writeList(published: string, rows: Row[]): string {
	const byPrefix = new Map<string, { region: string; zone: string; services: Set<string> }>();
	for (const { prefix, region, zone, service } of rows) {
		const key = canonical(prefix);
		const range = byPrefix.get(key) ?? { region: '', zone: '', services: new Set() };
		// Azure lists a prefix in a tag for all regions and again in the region's own tag.
		if (range.region && region && range.region !== region) throw new Error(`${key} is in ${range.region} and in ${region}`);
		range.region ||= region;
		range.zone ||= zone;
		range.services.add(service);
		byPrefix.set(key, range);
	}
	const groups = new Map<string, string[]>();
	for (const [prefix, { region, zone, services }] of byPrefix) {
		const key = [region, zone, [...services].sort().join(',')].join('\t');
		groups.set(key, [...(groups.get(key) ?? []), prefix]);
	}
	const lines = [...groups].map(([key, prefixes]) => `${key}\t${prefixes.sort().join(' ')}`).sort();
	return `# Published ${published}\n${lines.join('\n')}\n`;
}

interface AwsPrefix {
	region: string;
	service: string;
	network_border_group: string;
}

export interface AwsFile {
	createDate: string;
	prefixes: (AwsPrefix & { ip_prefix: string })[];
	ipv6_prefixes: (AwsPrefix & { ipv6_prefix: string })[];
}

export function fromAws(file: AwsFile): string {
	const row = (prefix: string, p: AwsPrefix): Row => ({
		prefix,
		region: p.region,
		zone: p.network_border_group === p.region ? '' : p.network_border_group,
		service: p.service,
	});
	return writeList(file.createDate.slice(0, 10), [...file.prefixes.map((p) => row(p.ip_prefix, p)), ...file.ipv6_prefixes.map((p) => row(p.ipv6_prefix, p))]);
}

export interface AzureFile {
	values: { name: string; properties: { region: string; addressPrefixes: string[] } }[];
}

// Azure's file carries no date of its own; it is in the file's name.
export function fromAzure(file: AzureFile, published: string): string {
	return writeList(
		published,
		file.values.flatMap(({ name, properties: { region, addressPrefixes } }) => {
			// A tag for one region ends in its name: Storage.WestEurope.
			const service = region ? name.replace(/\.[^.]+$/, '') : name;
			return addressPrefixes.map((prefix) => ({ prefix, region, zone: '', service }));
		}),
	);
}

export interface GoogleFile {
	creationTime: string;
	prefixes: { ipv4Prefix?: string; ipv6Prefix?: string; service: string; scope: string }[];
}

// Google's cloud.json: the addresses its cloud customers get, by region.
export function fromGoogle(file: GoogleFile): string {
	return writeList(
		file.creationTime.slice(0, 10),
		file.prefixes.map(({ ipv4Prefix, ipv6Prefix, service, scope }) => ({ prefix: (ipv4Prefix ?? ipv6Prefix)!, region: scope, zone: '', service })),
	);
}

export interface OracleFile {
	last_updated_timestamp: string;
	regions: { region: string; cidrs: { cidr: string; tags: string[] }[] }[];
}

export function fromOracle(file: OracleFile): string {
	return writeList(
		file.last_updated_timestamp.slice(0, 10),
		file.regions.flatMap(({ region, cidrs }) => cidrs.flatMap(({ cidr, tags }) => tags.map((service) => ({ prefix: cidr, region, zone: '', service })))),
	);
}

export function parseList(text: string): CloudList {
	const published = text.match(/^# Published (\d{4}-\d{2}-\d{2})$/m)?.[1];
	if (!published) throw new Error('Not a list of cloud ranges');
	const ranges: CloudList['ranges'] = new Map();
	for (const line of text.split('\n')) {
		if (!line || line.startsWith('#')) continue;
		const [region, zone, services, prefixes] = line.split('\t');
		const range = { region, zone, services: services.split(',') };
		for (const prefix of prefixes.split(' ')) ranges.set(prefix, range);
	}
	return { published, ranges };
}

// The listed range an address or prefix is in. Ranges sit inside each other, so the services of
// all that cover it count, and the most specific one gives the region.
export function findRange({ ranges }: CloudList, subnet: Subnet): CloudMatch | null {
	let match: CloudMatch | null = null;
	for (let length = subnet.prefix; length >= 0; length--) {
		const prefix = cidr(subnetOf(subnet.network, length, subnet.family));
		const range = ranges.get(prefix);
		if (!range) continue;
		if (!match) match = { ...range, prefix, services: [...range.services] };
		else {
			if (!match.region) [match.region, match.zone] = [range.region, range.zone];
			match.services.push(...range.services);
		}
	}
	if (match) match.services = named(match.services);
	return match;
}

// Named only on their own. A service built on EC2 is listed under both, and AWS says such a range is
// then used by that service alone. Oracle's OSN is the network all its services are in.
const BROAD = new Set(['EC2', 'OSN']);

// The services to name.
function named(services: string[]): string[] {
	const found = [...new Set(services)].filter((service) => !WHOLE.has(service)).sort();
	return found.length > 1 ? found.filter((service) => !BROAD.has(service)) : found;
}

// How many listed ranges sit inside a prefix that none of them covers.
export function rangesInside({ ranges }: CloudList, subnet: Subnet): number {
	const separator: Record<Family, string> = { 4: '.', 6: ':' };
	let count = 0;
	for (const prefix of ranges.keys()) {
		if (!prefix.includes(separator[subnet.family])) continue;
		const inner = parseSubnet(prefix)!;
		if (inner.prefix > subnet.prefix && (inner.network & subnet.netmask) === subnet.network) count++;
	}
	return count;
}

// "S3 in eu-west-1", as one line of text.
export function describeMatch(cloud: CloudId, { region, zone, services }: CloudRange): string {
	const { name, noun } = CLOUDS[cloud];
	const what = services.length ? `, ${services.join(', ')}` : noun ? `, no ${noun} named` : '';
	const where = region === 'GLOBAL' ? 'global' : region || 'no region named';
	return `${name}${what}, ${where}${zone ? ` (zone ${zone})` : ''}`;
}

export const isHost = (subnet: Subnet) => subnet.prefix === bitsOf(subnet.family);
