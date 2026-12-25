import { describe, expect, it } from 'vitest';
import { hostsIn, readCloud, reservedIn, reservedNote, sizeFault, sizeNote, sizeWarning } from '../src/lib/cloud';
import { formatAddress, parseSubnet } from '../src/lib/ip';

const subnet = (text: string) => parseSubnet(text)!;

describe('cloud subnet rules', () => {
	it('takes only the four clouds from a link', () => {
		expect([readCloud('azure'), readCloud('aws'), readCloud('gcp'), readCloud('oci'), readCloud('ibm'), readCloud('toString'), readCloud(''), readCloud(null)]).toEqual(['azure', 'aws', 'gcp', 'oci', null, null, null, null]);
	});

	it('keeps five IPv4 addresses in Azure and AWS, the first four and the last', () => {
		for (const cloud of ['azure', 'aws'] as const) {
			const hosts = hostsIn(subnet('10.0.0.0/24'), cloud)!;
			expect([formatAddress(hosts.first, 4), formatAddress(hosts.lastUsable, 4), hosts.usable]).toEqual(['10.0.0.4', '10.0.0.254', 251n]);
			expect(reservedIn(subnet('10.0.0.9/24'), cloud).map((r) => r.address)).toEqual(['10.0.0.0', '10.0.0.1', '10.0.0.2', '10.0.0.3', '10.0.0.255']);
		}
		expect(hostsIn(subnet('10.0.0.0/29'), 'azure')!.usable).toBe(3n);
		expect(hostsIn(subnet('10.0.0.0/28'), 'aws')!.usable).toBe(11n);
	});

	it('keeps four IPv4 addresses in Google Cloud, the first two and the last two', () => {
		// The example in Google's "Subnets" document.
		const hosts = hostsIn(subnet('10.1.2.0/24'), 'gcp')!;
		expect([formatAddress(hosts.first, 4), formatAddress(hosts.lastUsable, 4), hosts.usable]).toEqual(['10.1.2.2', '10.1.2.253', 252n]);
		expect(reservedIn(subnet('10.1.2.0/24'), 'gcp')).toEqual([
			{ address: '10.1.2.0', use: 'network address' },
			{ address: '10.1.2.1', use: 'default gateway' },
			{ address: '10.1.2.254', use: 'kept by Google Cloud for future use' },
			{ address: '10.1.2.255', use: 'broadcast address' },
		]);
		expect(hostsIn(subnet('10.0.0.0/29'), 'gcp')!.usable).toBe(4n);
	});

	it('keeps three IPv4 addresses in Oracle Cloud, the first two and the last', () => {
		// The example in Oracle's "Networking Overview".
		const hosts = hostsIn(subnet('192.168.0.0/24'), 'oci')!;
		expect([formatAddress(hosts.first, 4), formatAddress(hosts.lastUsable, 4), hosts.usable]).toEqual(['192.168.0.2', '192.168.0.254', 253n]);
		expect(reservedIn(subnet('192.168.0.0/24'), 'oci').map((r) => r.address)).toEqual(['192.168.0.0', '192.168.0.1', '192.168.0.255']);
		const one = hostsIn(subnet('10.0.0.0/30'), 'oci')!;
		expect([one.first === one.lastUsable, one.usable]).toEqual([true, 1n]);
		expect(reservedNote('oci')).toBe('Oracle Cloud keeps 3 addresses in every subnet, the first two and the last, and its smallest subnet is a /30.');
	});

	it('notes secondary ranges and very large subnets for Google Cloud alone', () => {
		expect(sizeNote(24, 4, 'gcp')).toBe('These are the rules for a primary range. In a secondary range, every address can be used.');
		expect(sizeNote(7, 4, 'gcp')).toMatch(/^Google Cloud refuses most ranges larger than a \/8/);
		expect([sizeNote(30, 4, 'gcp'), sizeNote(64, 6, 'gcp'), sizeNote(24, 4, 'aws'), sizeNote(24, 4, null)]).toEqual(['', '', '', '']);
		expect(reservedNote('aws')).toBe('AWS keeps 5 addresses in every subnet, the first four and the last, and its smallest subnet is a /28.');
		expect(reservedNote('gcp')).toMatch(/^Google Cloud keeps 4 addresses in every subnet, the first two and the last two, and its smallest subnet is a \/29\. /);
	});

	it('changes nothing without a cloud', () => {
		const s = subnet('10.0.0.0/31');
		expect(hostsIn(s, null)).toBe(s);
		expect(sizeFault(31, 4, null)).toBeNull();
		expect(sizeWarning(31, 4, null)).toBe('');
	});

	it('takes the sizes each cloud documents', () => {
		const taken = (family: 4 | 6, cloud: 'azure' | 'aws' | 'gcp' | 'oci') => Array.from({ length: family === 4 ? 33 : 129 }, (_, p) => p).filter((p) => !sizeFault(p, family, cloud));
		expect([taken(4, 'aws')[0], taken(4, 'aws').at(-1)]).toEqual([16, 28]);
		expect([taken(4, 'azure')[0], taken(4, 'azure').at(-1)]).toEqual([2, 29]);
		expect(taken(6, 'aws')).toEqual([44, 48, 52, 56, 60, 64]);
		expect(taken(6, 'azure')).toEqual([64]);
		expect([taken(4, 'gcp')[0], taken(4, 'gcp').at(-1)]).toEqual([4, 29]);
		expect(taken(6, 'gcp')).toEqual([64]);
		expect([taken(4, 'oci')[0], taken(4, 'oci').at(-1)]).toEqual([16, 30]);
		expect(taken(6, 'oci')).toEqual([64]);
		expect(hostsIn(subnet('10.0.0.0/29'), 'aws')).toBeNull();
	});

	it('says why a size is not taken', () => {
		expect(sizeWarning(29, 4, 'aws')).toBe('AWS takes IPv4 subnets of /16 to /28, so a /29 is too small.');
		expect(sizeWarning(12, 4, 'aws')).toBe('AWS takes IPv4 subnets of /16 to /28, so a /12 is too large. Divide it below.');
		expect(sizeWarning(46, 6, 'aws')).toBe('AWS takes IPv6 subnets of /44 to /64 in steps of 4, so a /46 is not allowed. Divide it below.');
		expect(sizeWarning(48, 6, 'azure')).toBe('Azure takes IPv6 subnets of exactly /64, so a /48 is too large. Divide it below.');
	});

	it('lists the last IPv6 address for AWS, whose documents name it, and not for Azure', () => {
		expect(reservedIn(subnet('2001:db8::/64'), 'aws').map((r) => r.address)).toEqual(['2001:db8::', '2001:db8::1', '2001:db8::2', '2001:db8::3', '2001:db8::ffff:ffff:ffff:ffff']);
		expect(reservedIn(subnet('2001:db8::/64'), 'azure')).toHaveLength(4);
	});

	it('lists the first and the last four IPv6 addresses for Oracle Cloud', () => {
		expect(reservedIn(subnet('2001:db8::/64'), 'oci').map((r) => r.address)).toEqual([
			...['2001:db8::', '2001:db8::1', '2001:db8::2', '2001:db8::3'],
			...['fffc', 'fffd', 'fffe', 'ffff'].map((end) => `2001:db8::ffff:ffff:ffff:${end}`),
		]);
	});

	it('lists whole IPv6 ranges for Google Cloud, by internal and external subnet', () => {
		expect(reservedIn(subnet('fd20:db8::/64'), 'gcp').map((r) => r.address)).toEqual(['fd20:db8::/96', 'fd20:db8::ffff:ffff:0:0/96']);
		expect(reservedIn(subnet('2001:db8:981:4::/64'), 'gcp')).toEqual([{ address: '2001:db8:981:4:8000::/65', use: 'for load balancers, not VMs' }]);
	});
});
