import { describe, expect, it } from 'vitest';
import { cidr, rangeToPrefixes } from '../src/lib/ip';
import { findOverlaps, readEntries } from '../src/lib/prefix-entries';

const overlaps = (text: string) => findOverlaps(readEntries(text).entries).map((o) => `${o.inner.text} ${o.relation} ${o.outer.text}`);

describe('readEntries', () => {
	it('reads several entries to a line and leaves out comments', () => {
		const { entries, bad } = readEntries('10.0.0.0/24, 10.0.1.0/24; 2001:db8::/32 # office\n! nothing\n10.0.2.0/24 10.0.3.0/24');
		expect(entries.map((e) => [e.text, e.line])).toEqual([['10.0.0.0/24', 1], ['10.0.1.0/24', 1], ['2001:db8::/32', 1], ['10.0.2.0/24', 3], ['10.0.3.0/24', 3]]);
		expect(bad).toEqual([]);
	});

	it('finds the prefix in a line of configuration', () => {
		const [entry] = readEntries('ip prefix-list X permit 10.0.0.0/8 le 24').entries;
		expect(entry).toMatchObject({ text: 'ip prefix-list X permit 10.0.0.0/8 le 24', normalized: '10.0.0.0/8', line: 1 });
	});

	it('names what it cannot read, with its line', () => {
		expect(readEntries('10.0.0.0/24\n10.0.0.0/33, core').bad).toEqual([{ line: 2, text: '10.0.0.0/33' }, { line: 2, text: 'core' }]);
	});
});

describe('findOverlaps', () => {
	it('tells a duplicate from a prefix inside another and a partial overlap', () => {
		expect(overlaps('10.0.0.0/24\n10.0.0.0/25')).toEqual(['10.0.0.0/25 Inside 10.0.0.0/24']);
		expect(overlaps('10.0.0.0/24\n10.0.0.0/24')).toEqual(['10.0.0.0/24 Duplicate of 10.0.0.0/24']);
		expect(overlaps('10.0.0.0-10.0.0.20\n10.0.0.10-10.0.0.30')).toEqual(['10.0.0.10-10.0.0.30 Partly overlaps 10.0.0.0-10.0.0.20']);
	});

	it('keeps neighbors and the two families apart', () => {
		expect(overlaps('10.0.0.0/25\n10.0.0.128/25\n::/0')).toEqual([]);
	});
});

describe('masks and route tables', () => {
	const read = (text: string) => readEntries(text).entries.map((e) => rangeToPrefixes(e).map(cidr).join(' '));
	const bad = (text: string) => readEntries(text).bad.map((b) => b.text);

	it('keeps each address with its mask, several to a line or in CSV columns', () => {
		expect(read('10.0.0.0 255.255.255.0 10.0.1.0 0.0.0.255')).toEqual(['10.0.0.0/24', '10.0.1.0/24']);
		expect(read('10.0.0.0,255.255.255.0\n10.0.1.0;255.255.255.0')).toEqual(['10.0.0.0/24', '10.0.1.0/24']);
		expect(read('10.0.0.1, 10.0.0.2, 0.0.0.0')).toEqual(['10.0.0.1/32', '10.0.0.2/32', '0.0.0.0/32']);
		expect(read('10.0.0.1 10.0.0.2 10.0.0.3')).toEqual(['10.0.0.1/32', '10.0.0.2/32', '10.0.0.3/32']);
	});

	it('takes a route’s network, not its next hop, and says so', () => {
		const { entries } = readEntries('10.1.0.0 255.255.0.0 10.2.2.2');
		expect(entries).toHaveLength(1);
		expect(entries[0].normalized).toBe('10.1.0.0/16');
	});

	it('never lists a mask as an address of a list', () => {
		expect(bad('10.0.0.1 10.0.0.2 255.255.255.0')).toHaveLength(1);
	});

	it('refuses a span from one prefix to another, rather than take the first', () => {
		for (const text of ['10.0.0.0/24 - 10.0.3.0/24', '2001:db8::/48 - 2001:db8:5::/48']) expect([read(text), bad(text)]).toEqual([[], [text]]);
		expect(read('10.0.0.0/24 - 2 offices')).toEqual(['10.0.0.0/24']);
	});

	it('marks a line that holds more prefixes than the one read', () => {
		expect(readEntries('permit ip 10.0.0.0/24 10.1.0.0/24').entries[0].more?.map((e) => e.text)).toEqual(['10.1.0.0/24']);
		expect(readEntries('permit ip 10.0.0.0/24 any').entries[0].more).toBeUndefined();
	});

	it('reads show ip route from IOS-XE without its headings, ages and interfaces', () => {
		const table = `      10.0.0.0/8 is variably subnetted, 3 subnets, 2 masks
C        10.1.1.0/24 is directly connected, GigabitEthernet0/0/1
L        10.1.1.1/32 is directly connected, GigabitEthernet0/0/1
O        10.1.2.0/24 [110/2] via 10.1.1.2, 00:00:11, GigabitEthernet0/0/1
                     [110/2] via 10.1.1.3, 00:00:11, GigabitEthernet0/0/2`;
		expect([read(table), bad(table)]).toEqual([['10.1.1.0/24', '10.1.1.1/32', '10.1.2.0/24'], []]);
	});

	it('reads show ip route from NX-OS', () => {
		const table = `10.1.1.0/24, ubest/mbest: 1/0, attached
    *via 10.1.1.1, Eth1/1, [0/0], 1d02h, direct
10.1.2.0/24, ubest/mbest: 1/0
    *via 10.1.1.2, Eth1/1, [110/41], 1d02h, ospf-1, intra`;
		expect([read(table), bad(table)]).toEqual([['10.1.1.0/24', '10.1.2.0/24'], []]);
	});
});
