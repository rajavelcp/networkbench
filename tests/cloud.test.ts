import { describe, expect, it } from 'vitest';
import { hostsIn, readCloud, reservedIn, sizeFault, sizeWarning } from '../src/lib/cloud';
import { formatAddress, parseSubnet } from '../src/lib/ip';

const subnet = (text: string) => parseSubnet(text)!;

describe('cloud subnet rules', () => {
	it('takes only the two clouds from a link', () => {
		expect([readCloud('azure'), readCloud('aws'), readCloud('gcp'), readCloud(''), readCloud(null)]).toEqual(['azure', 'aws', null, null, null]);
	});

	it('keeps five IPv4 addresses, the first four and the last', () => {
		for (const cloud of ['azure', 'aws'] as const) {
			const hosts = hostsIn(subnet('10.0.0.0/24'), cloud)!;
			expect([formatAddress(hosts.first, 4), formatAddress(hosts.lastUsable, 4), hosts.usable]).toEqual(['10.0.0.4', '10.0.0.254', 251n]);
			expect(reservedIn(subnet('10.0.0.9/24'), cloud).map((r) => r.address)).toEqual(['10.0.0.0', '10.0.0.1', '10.0.0.2', '10.0.0.3', '10.0.0.255']);
		}
		expect(hostsIn(subnet('10.0.0.0/29'), 'azure')!.usable).toBe(3n);
		expect(hostsIn(subnet('10.0.0.0/28'), 'aws')!.usable).toBe(11n);
	});

	it('changes nothing without a cloud', () => {
		const s = subnet('10.0.0.0/31');
		expect(hostsIn(s, null)).toBe(s);
		expect(sizeFault(31, 4, null)).toBeNull();
		expect(sizeWarning(31, 4, null)).toBe('');
	});

	it('takes the sizes each cloud documents', () => {
		const taken = (family: 4 | 6, cloud: 'azure' | 'aws') => Array.from({ length: family === 4 ? 33 : 129 }, (_, p) => p).filter((p) => !sizeFault(p, family, cloud));
		expect([taken(4, 'aws')[0], taken(4, 'aws').at(-1)]).toEqual([16, 28]);
		expect([taken(4, 'azure')[0], taken(4, 'azure').at(-1)]).toEqual([2, 29]);
		expect(taken(6, 'aws')).toEqual([44, 48, 52, 56, 60, 64]);
		expect(taken(6, 'azure')).toEqual([64]);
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
});
