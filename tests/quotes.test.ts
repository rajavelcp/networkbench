import { describe, expect, it } from 'vitest';
import { keepNames, splitNames } from '../src/lib/platform-names';
import { curly } from '../src/lib/quotes';

describe('curly', () => {
	it('turns the quotes around a name and the apostrophe in a word', () => {
		expect(curly(`Object group "LABS": the route's list has no "vni 30 l2" entry.`)).toBe('Object group “LABS”: the route’s list has no “vni 30 l2” entry.');
		expect(curly('AS path "" → "65000 65000"')).toBe('AS path “” → “65000 65000”');
	});
	it('leaves a quote with no other end, and one that is not in a word', () => {
		expect(curly(`description "half`)).toBe('description "half');
		expect(curly(`'x' and 5' long`)).toBe(`'x' and 5' long`);
	});
});

describe('platform names', () => {
	it('stay whole, and nothing else changes', () => {
		expect(keepNames('Cisco IOS-XE or <a href="/tools/qos/">NX-OS</a>, prefix-list')).toBe(
			'Cisco <span class="nobr">IOS-XE</span> or <a href="/tools/qos/"><span class="nobr">NX-OS</span></a>, prefix-list',
		);
		const parts = splitNames('Follows Cisco’s IOS-XE and NX-OS guides');
		expect(parts.map((p) => p.part).join('')).toBe('Follows Cisco’s IOS-XE and NX-OS guides');
		expect(parts.filter((p) => p.name).map((p) => p.part)).toEqual(['IOS-XE', 'NX-OS']);
	});
});
