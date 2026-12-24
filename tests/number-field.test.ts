import { describe, expect, it } from 'vitest';
import { nameFault } from '../src/lib/dns';
import { parseSubnet, readSubnet } from '../src/lib/ip';
import { numberFault } from '../src/lib/number-field';

describe('number fields', () => {
	const mtu = { what: 'an underlay MTU', min: 68, max: 65535, whole: true };
	const loss = { what: 'a packet loss', max: 100, below: true, unit: '%' };
	it('says the range for an empty field and one outside it', () => {
		for (const text of ['', ' ', '67', '99999', 'abc']) expect(numberFault(text, mtu)).toBe('Enter an underlay MTU, 68 to 65535.');
		expect(numberFault('1500.5', mtu)).toBe('Enter an underlay MTU, a whole number, 68 to 65535.');
		for (const text of ['68', '1500', '65535']) expect(numberFault(text, mtu)).toBe('');
	});
	it('takes open ends', () => {
		expect(numberFault('200', loss)).toBe('Enter a packet loss, at least 0% and less than 100%.');
		expect(numberFault('100', loss)).not.toBe('');
		expect(numberFault('0.01', loss)).toBe('');
		expect(numberFault('0', { what: 'a bandwidth', above: true })).toBe('Enter a bandwidth, more than 0.');
		expect(numberFault('', { what: 'the data to move', optional: true })).toBe('');
		expect(numberFault('-1', { what: 'the data to move', optional: true })).toBe('Enter the data to move, 0 or more.');
	});
});

describe('names for a DNS lookup', () => {
	it('takes what DNS can hold', () => {
		for (const name of ['example.com', '_dmarc.example.com', '_sip._tcp.example.com', '*.example.com', 'bücher.example', 'com']) expect(nameFault(name)).toBe('');
	});
	it('names what it cannot', () => {
		expect(nameFault('not a domain')).toMatch(/cannot hold a space/);
		expect(nameFault('example.com:443')).toMatch(/cannot hold “:”/);
		expect(nameFault('me@example.com')).toMatch(/cannot hold “@”/);
		expect(nameFault('example..com')).toMatch(/is empty/);
		expect(nameFault(`${'a'.repeat(64)}.com`)).toMatch(/63/);
		expect(nameFault(Array(60).fill('abcd').join('.'))).toMatch(/253/);
	});
});

describe('a network as typed', () => {
	const fault = (text: string) => {
		const read = readSubnet(text);
		return 'fault' in read ? read.fault : '';
	};
	it('reads a wildcard mask, and says so', () => {
		expect(readSubnet('10.20.0.0 0.0.3.255')).toEqual({ subnet: parseSubnet('10.20.0.0/22'), wildcard: '0.0.3.255' });
		expect(readSubnet('10.20.0.0 255.255.252.0')).toEqual({ subnet: parseSubnet('10.20.0.0/22') });
	});
	it('names the fault', () => {
		expect(fault('10.20.0.0')).toBe('Add a prefix length, such as /24.');
		expect(fault('10.20.0.0/')).toBe('Add a prefix length, such as /24.');
		expect(fault('2001:db8::')).toBe('Add a prefix length, such as /64.');
		expect(fault('10.20.0.0/33')).toBe('/33 is over /32, the longest IPv4 prefix.');
		expect(fault('2001:db8::/129')).toBe('/129 is over /128, the longest IPv6 prefix.');
		expect(fault('10.300.0.0/16')).toBe('300 is over 255, the most a part of an IPv4 address can be.');
		expect(fault('10.20/16')).toMatch(/four numbers/);
		expect(fault('10.20.0.0 255.0.255.0')).toMatch(/is not a netmask/);
		expect(fault('10.20.0.0 abc')).toMatch(/not a prefix length or a netmask/);
		expect(fault('hello')).toMatch(/not an IPv4 or IPv6 address/);
		expect(fault('')).toMatch(/^Enter a network/);
	});
});
