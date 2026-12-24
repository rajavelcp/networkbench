import { describe, expect, it } from 'vitest';
import { testPacket, testRoute } from '../src/lib/acl/analyze';
import { type Acl, type PrefixList, parseConfig } from '../src/lib/acl/cisco';
import { type Prefix, mergeRanges, parseAddress, rangeToPrefixes } from '../src/lib/ip';
import { type ConfigFormat, MAX_NAME, isConfigFormat, nameFault, prefixConfig } from '../src/lib/prefix-config';
import { readEntries } from '../src/lib/prefix-entries';

const summary = (text: string): Prefix[] => mergeRanges(readEntries(text).entries).flatMap(rangeToPrefixes);
const lines = (text: string, format: ConfigFormat, longer = false) => prefixConfig(summary(text), format, 'SITES', longer).text.split('\n');
const ip = (text: string) => parseAddress(text)!.value;

const MIXED = '10.20.0.0/22, 10.20.4.0/22, 192.0.2.7, 2001:db8::/64, 2001:db8:5::1';

describe('prefix-lists', () => {
	it('writes one line per prefix, IPv4 and IPv6 in a list each', () => {
		expect(lines(MIXED, 'prefix-list')).toEqual([
			'ip prefix-list SITES seq 5 permit 10.20.0.0/21',
			'ip prefix-list SITES seq 10 permit 192.0.2.7/32',
			'ipv6 prefix-list SITES-V6 seq 5 permit 2001:db8::/64',
			'ipv6 prefix-list SITES-V6 seq 10 permit 2001:db8:5::1/128',
		]);
	});

	it('adds le for longer prefixes, but not to a single address, which has none', () => {
		expect(lines(MIXED, 'prefix-list', true)).toEqual([
			'ip prefix-list SITES seq 5 permit 10.20.0.0/21 le 32',
			'ip prefix-list SITES seq 10 permit 192.0.2.7/32',
			'ipv6 prefix-list SITES-V6 seq 5 permit 2001:db8::/64 le 128',
			'ipv6 prefix-list SITES-V6 seq 10 permit 2001:db8:5::1/128',
		]);
	});

	it('matches a joined prefix only with longer prefixes on, as its notes say', () => {
		const permits = (longer: boolean, address: string, length: number) => {
			const { text } = prefixConfig(summary('10.20.0.0/24, 10.20.1.0/24'), 'prefix-list', 'SITES', longer);
			const list = parseConfig(text).lists[0] as PrefixList;
			const { decided } = testRoute(list, ip(address), length);
			return decided !== null && list.entries[decided].action === 'permit';
		};
		expect(permits(false, '10.20.0.0', 23)).toBe(true);
		expect(permits(false, '10.20.1.0', 24)).toBe(false);
		expect(permits(true, '10.20.1.0', 24)).toBe(true);
		expect(permits(true, '10.20.2.0', 24)).toBe(false);
	});
});

describe('object groups', () => {
	it('takes a netmask on IOS-XE, never a wildcard', () => {
		expect(lines(MIXED, 'ios-group')).toEqual([
			'object-group network SITES',
			' 10.20.0.0 255.255.248.0',
			' host 192.0.2.7',
			'object-group v6-network SITES-V6',
			' 2001:db8::/64',
			' host 2001:db8:5::1',
		]);
	});

	it('takes prefixes on NX-OS', () => {
		expect(lines(MIXED, 'nxos-group')).toEqual([
			'object-group ip address SITES',
			'  10.20.0.0/21',
			'  host 192.0.2.7',
			'object-group ipv6 address SITES-V6',
			'  2001:db8::/64',
			'  host 2001:db8:5::1',
		]);
	});

	it('covers the same addresses as the list when an ACL uses it', () => {
		const list = '10.0.0.3 - 10.0.0.17, 10.0.0.32/28, 10.0.0.60, 10.0.0.128/26, 10.0.0.200-10.0.0.255';
		const { entries } = readEntries(list);
		for (const [format, rule] of [
			['ios-group', 'ip access-list extended A\n 10 permit ip object-group SITES any'],
			['nxos-group', 'ip access-list A\n  10 permit ip addrgroup SITES any'],
		] as const) {
			const acl = parseConfig(`${prefixConfig(summary(list), format, 'SITES').text}\n${rule}`, format === 'ios-group' ? 'ios' : 'nxos').lists[0] as Acl;
			expect(acl.entries[0].problem).toBeUndefined();
			expect(acl.entries[0].notes).toEqual([]);
			for (let i = 0n; i < 256n; i++) {
				const src = ip('10.0.0.0') + i;
				const { decided } = testPacket(acl, { family: 4, protocol: 6, src, dst: ip('192.0.2.1'), sport: 50000, dport: 443 });
				expect(decided === 0, `${format} .${i}`).toBe(entries.some((e) => e.start <= src && src <= e.end));
			}
		}
	});
});

describe('names and notes', () => {
	it('keeps the name as typed when there is one family', () => {
		expect(lines('2001:db8::/32', 'prefix-list')).toEqual(['ipv6 prefix-list SITES seq 5 permit 2001:db8::/32']);
		expect(prefixConfig(summary('2001:db8::/32'), 'ios-group', 'SITES').notes.join(' ')).toContain('16.11.1');
		expect(prefixConfig(summary('10.0.0.0/8'), 'ios-group', 'SITES').notes.join(' ')).not.toMatch(/IPv6/);
	});

	it('refuses a name that would break the line', () => {
		for (const ok of ['SITES', 'pl-sites_2.a', 'A'.repeat(MAX_NAME)]) expect(nameFault(ok), ok).toBe('');
		for (const bad of ['', '10', 'MY SITES', 'a?b', 'A\nno ip', 'A'.repeat(MAX_NAME + 1)]) expect(nameFault(bad), bad).not.toBe('');
	});

	it('knows its formats', () => {
		expect(isConfigFormat('ios-group')).toBe(true);
		expect(isConfigFormat('cidr')).toBe(false);
	});
});
