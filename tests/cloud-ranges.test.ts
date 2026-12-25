import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type AwsFile, type AzureFile, CLOUDS, type CloudId, describeMatch, findRange, fromAws, fromAzure, fromGoogle, fromOracle, parseList, rangesInside } from '../src/lib/cloud-ranges';
import { cidr, parseAddress, parseSubnet, subnetOf } from '../src/lib/ip';

const at = (text: string) => {
	const address = parseAddress(text);
	return address ? subnetOf(address.value, address.family === 4 ? 32 : 128, address.family) : parseSubnet(text)!;
};

const v4 = (ip_prefix: string, region: string, service: string, network_border_group = region) => ({ ip_prefix, region, service, network_border_group });
const AWS: AwsFile = {
	createDate: '2026-01-02-03-04-05',
	prefixes: [
		v4('198.51.100.0/24', 'eu-west-1', 'AMAZON'),
		v4('198.51.100.0/24', 'eu-west-1', 'EC2'),
		v4('198.51.100.0/26', 'eu-west-1', 'AMAZON'),
		v4('198.51.100.0/26', 'eu-west-1', 'S3'),
		v4('192.0.2.0/25', 'GLOBAL', 'AMAZON'),
		v4('192.0.2.128/25', 'us-east-1', 'EC2', 'us-east-1-dfw-1'),
	],
	ipv6_prefixes: [{ ipv6_prefix: '2001:DB8:0::/40', region: 'eu-north-1', service: 'AMAZON', network_border_group: 'eu-north-1' }],
};
const aws = parseList(fromAws(AWS));

const tag = (name: string, region: string, ...addressPrefixes: string[]) => ({ name, properties: { region, addressPrefixes } });
const AZURE: AzureFile = {
	values: [
		tag('AzureCloud', '', '203.0.113.0/24'),
		tag('AzureCloud.westeurope', 'westeurope', '203.0.113.0/25'),
		tag('Storage', '', '203.0.113.0/28', '2001:db8:1::/48'),
		tag('Storage.WestEurope', 'westeurope', '203.0.113.0/28', '2001:db8:1::/48'),
		tag('AzureFrontDoor.Frontend', '', '203.0.113.192/28'),
	],
};
const azure = parseList(fromAzure(AZURE, '2026-01-05'));

const say = (text: string) => {
	const a = findRange(aws, at(text));
	const z = findRange(azure, at(text));
	return a ? describeMatch('aws', a) : z ? describeMatch('azure', z) : null;
};

describe('the service and region of an address', () => {
	it('names an AWS service, with EC2 only on its own', () => {
		expect(say('198.51.100.5')).toBe('AWS, S3, eu-west-1');
		expect(say('198.51.100.200')).toBe('AWS, EC2, eu-west-1');
	});

	it('gives the most specific range', () => {
		expect(findRange(aws, at('198.51.100.5'))?.prefix).toBe('198.51.100.0/26');
		expect(findRange(aws, at('198.51.100.64'))?.prefix).toBe('198.51.100.0/24');
	});

	it('says so when AWS names no service, and names a zone', () => {
		expect(say('192.0.2.1')).toBe('AWS, no service named, global');
		expect(say('192.0.2.129')).toBe('AWS, EC2, us-east-1 (zone us-east-1-dfw-1)');
	});

	it('reads IPv6, however the provider writes it', () => {
		expect(say('2001:db8:0:1::1')).toBe('AWS, no service named, eu-north-1');
		expect(say('2001:db8:1::1')).toBe('AWS, no service named, eu-north-1');
		expect(describeMatch('azure', findRange(azure, at('2001:db8:1::1'))!)).toBe('Azure, Storage, westeurope');
	});

	it('names Azure service tags without their region, and takes the region from any tag', () => {
		expect(say('203.0.113.1')).toBe('Azure, Storage, westeurope');
		expect(say('203.0.113.100')).toBe('Azure, no service tag named, westeurope');
		expect(say('203.0.113.193')).toBe('Azure, AzureFrontDoor.Frontend, no region named');
	});

	it('finds nothing outside the lists', () => {
		expect(say('8.8.8.8')).toBeNull();
		expect(say('2001:4860:4860::8888')).toBeNull();
	});
});

describe('Google Cloud', () => {
	const google = parseList(
		fromGoogle({
			creationTime: '2026-01-07T18:04:07.541808',
			prefixes: [
				{ ipv4Prefix: '198.51.100.0/24', service: 'Google Cloud', scope: 'europe-west1' },
				{ ipv4Prefix: '203.0.113.0/24', service: 'Google Cloud', scope: 'global' },
				{ ipv6Prefix: '2001:db8:8000::/44', service: 'Google Cloud', scope: 'africa-south1' },
			],
		}),
	);

	it('gives the region, and does not look for a service Google never names', () => {
		const say = (text: string) => describeMatch('google', findRange(google, at(text))!);
		expect(google.published).toBe('2026-01-07');
		expect(say('198.51.100.9')).toBe('Google Cloud, europe-west1');
		expect(say('203.0.113.9')).toBe('Google Cloud, global');
		expect(say('2001:db8:8000::1')).toBe('Google Cloud, africa-south1');
	});
});

describe('Oracle Cloud', () => {
	const cidrs = [
		{ cidr: '192.0.2.0/25', tags: ['OCI'] },
		{ cidr: '192.0.2.128/26', tags: ['OSN'] },
		{ cidr: '192.0.2.192/26', tags: ['OSN', 'OBJECT_STORAGE'] },
	];
	const oracle = parseList(fromOracle({ last_updated_timestamp: '2026-01-08T04:40:59.362516', regions: [{ region: 'eu-paris-1', cidrs }] }));

	it('gives the tag and region, with OSN only on its own', () => {
		const say = (text: string) => describeMatch('oracle', findRange(oracle, at(text))!);
		expect(oracle.published).toBe('2026-01-08');
		expect(say('192.0.2.1')).toBe('Oracle Cloud, OCI, eu-paris-1');
		expect(say('192.0.2.129')).toBe('Oracle Cloud, OSN, eu-paris-1');
		expect(say('192.0.2.193')).toBe('Oracle Cloud, OBJECT_STORAGE, eu-paris-1');
	});
});

describe('a prefix', () => {
	it('is matched when one range covers all of it', () => {
		expect(say('198.51.100.0/27')).toBe('AWS, S3, eu-west-1');
		expect(say('198.51.100.0/24')).toBe('AWS, EC2, eu-west-1');
	});

	it('otherwise has its listed ranges counted', () => {
		expect(say('198.51.0.0/16')).toBeNull();
		expect(rangesInside(aws, at('198.51.0.0/16'))).toBe(2);
		expect(rangesInside(aws, at('2001:db8::/32'))).toBe(1);
		expect(rangesInside(aws, at('10.0.0.0/8'))).toBe(0);
	});
});

describe('the lists', () => {
	it('refuses a file that puts one prefix in two regions', () => {
		const prefixes = [v4('192.0.2.0/24', 'eu-west-1', 'EC2'), v4('192.0.2.0/24', 'us-east-1', 'S3')];
		expect(() => fromAws({ ...AWS, prefixes })).toThrow('eu-west-1');
	});

	it('refuses a page that is not a list', () => {
		expect(() => parseList('<!DOCTYPE html>')).toThrow();
	});

	it.each(Object.keys(CLOUDS) as CloudId[])('the %s list on the site has prefixes the lookup can find', (id) => {
		const list = parseList(readFileSync(`public${CLOUDS[id].path}`, 'utf8'));
		expect(list.ranges.size).toBeGreaterThan(300);
		for (const prefix of list.ranges.keys()) if (cidr(parseSubnet(prefix)!) !== prefix) throw new Error(prefix);
	});

	it('names the Azure cloud the list is for', () => {
		expect(describeMatch('azure-government', { region: 'usgovarizona', zone: '', services: [] })).toBe('Azure Government, no service tag named, usgovarizona');
		expect(describeMatch('azure-china', { region: 'chinaeast2', zone: '', services: ['Storage'] })).toBe('Azure China, Storage, chinaeast2');
	});
});
