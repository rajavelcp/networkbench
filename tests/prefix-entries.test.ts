import { describe, expect, it } from 'vitest';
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
