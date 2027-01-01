import { describe, expect, it } from 'vitest';
import { answersOf, explainDmarc, explainSpf, explainSpfRecord, txt } from '../src/lib/dns';
import { csvQuoted, duration, listed, numbered, plural, pluralCount } from '../src/lib/format';
import { describeMac, findMacs, formatMac, isLocal, isMulticast, linkLocal, listDate, lookupVendor, parseVendors, special } from '../src/lib/mac';

describe('MAC addresses', () => {
	it('finds addresses in pasted output, in any common format', () => {
		const text = 'Vlan10  aabb.ccdd.eeff  DYNAMIC  Gi1/0/1\n00:1A:2B:3C:4D:5E and 00-1a-2b-3c-4d-5f, plus 001a2b3c4d60';
		expect(findMacs(text)).toEqual(['AABBCCDDEEFF', '001A2B3C4D5E', '001A2B3C4D5F', '001A2B3C4D60']);
	});

	it('finds an address at the end of a sentence', () => {
		expect(findMacs('The port saw 00:1a:2b:3c:4d:5e. Then aabb.ccdd.eeff. Not aabb.ccdd.eeff.0011')).toEqual(['001A2B3C4D5E', 'AABBCCDDEEFF']);
	});

	it('ignores things that only look like one', () => {
		expect(findMacs('00:1a:2b:3c:4d and 00:1a:2b:3c:4d:5e:6f and 2001:db8::1')).toEqual([]);
	});

	it('formats', () => {
		expect(formatMac('001A2B3C4D5E', 'colon')).toBe('00:1a:2b:3c:4d:5e');
		expect(formatMac('001A2B3C4D5E', 'hyphen', true)).toBe('00-1A-2B-3C-4D-5E');
		expect(formatMac('001A2B3C4D5E', 'dot')).toBe('001a.2b3c.4d5e');
		expect(formatMac('001A2B3C4D5E', 'bare')).toBe('001a2b3c4d5e');
	});

	it('reads the multicast and local bits', () => {
		expect(isMulticast('01005E000001')).toBe(true);
		expect(isMulticast('001A2B3C4D5E')).toBe(false);
		expect(isLocal('021A2B3C4D5E')).toBe(true);
		expect(isLocal('001A2B3C4D5E')).toBe(false);
	});

	it('builds the EUI-64 link-local address', () => {
		expect(linkLocal('001A2B3C4D5E')).toBe('fe80::21a:2bff:fe3c:4d5e');
	});

	it('decodes well-known addresses', () => {
		expect(special('FFFFFFFFFFFF')).toBe('Broadcast');
		expect(special('00005E00010A')).toBe('VRRP virtual router (IPv4), VRID 10');
		expect(special('00000C07AC05')).toBe('HSRP version 1 virtual MAC, group 5');
		expect(special('00000C9FF0C8')).toBe('HSRP version 2 virtual MAC, group 200');
		expect(special('01005E000005')).toContain('224.0.0.5');
		expect(special('001A2B3C4D5E')).toBeNull();
	});

	it('looks up the most specific vendor block', () => {
		const vendors = parseVendors('001A2B\tWide Vendor\n001A2B3\tMedium Vendor\n001A2B3C4\tNarrow Vendor\n00005E\tIANA\n');
		expect(lookupVendor(vendors, '001A2B3C4D5E')).toEqual({ name: 'Narrow Vendor', block: '00:1A:2B:3C:40:00/36' });
		expect(lookupVendor(vendors, '001A2B3FFFFF')!.name).toBe('Medium Vendor');
		expect(lookupVendor(vendors, '001A2BFFFFFF')!.name).toBe('Wide Vendor');
		// A group address belongs to the block with the multicast bit cleared.
		expect(lookupVendor(vendors, '01005E000001')!.name).toBe('IANA');
		expect(lookupVendor(vendors, 'AABBCCDDEEFF')).toBeNull();
	});

	it('reads the day the list was refreshed, and skips that line as a block', () => {
		const text = '# Updated 2026-10-31 from https://www.wireshark.org/download/automated/data/manuf\n001A2B\tWide Vendor\n';
		expect(listDate(text)).toBe('2026-10-31');
		expect([...parseVendors(text).keys()]).toEqual(['001A2B']);
		expect(listDate('001A2B\tWide Vendor\n')).toBe('');
	});
});

describe('DNS answers', () => {
	it('joins the quoted strings of a long TXT record', () => {
		expect(txt('"v=spf1 include:_spf.example.com" " -all"')).toBe('v=spf1 include:_spf.example.com -all');
		expect(txt('"a \\"quoted\\" word"')).toBe('a "quoted" word');
		expect(txt('unquoted')).toBe('unquoted');
	});

	it('keeps only the type asked for and drops trailing dots', () => {
		const reply = {
			Status: 0,
			AD: false,
			Answer: [
				{ name: 'www.example.com', type: 5, TTL: 300, data: 'example.com.' },
				{ name: 'example.com', type: 1, TTL: 300, data: '192.0.2.1' },
			],
		};
		expect(answersOf(reply, 'A')).toEqual(['192.0.2.1']);
		expect(answersOf(reply, 'CNAME')).toEqual(['example.com']);
		expect(answersOf({ Status: 3, AD: false }, 'A')).toEqual([]);
	});
});

describe('explainSpf', () => {
	it('counts the DNS lookups each term costs', () => {
		expect(explainSpf('include:_spf.example.com')).toMatchObject({ lookups: 1, target: '_spf.example.com' });
		expect(explainSpf('redirect=example.net')).toMatchObject({ lookups: 1, target: 'example.net' });
		for (const term of ['a', 'mx', 'a:mail.example.com', 'exists:%{i}.example.com', 'ptr']) expect(explainSpf(term).lookups, term).toBe(1);
		for (const term of ['ip4:192.0.2.0/24', 'ip6:2001:db8::/32', '-all', 'exp=explain.example.com']) expect(explainSpf(term).lookups, term).toBe(0);
	});

	it('explains qualifiers', () => {
		expect(explainSpf('-all').text).toBe('Fail everything not matched above.');
		expect(explainSpf('~all').text).toBe('Soft fail everything not matched above.');
		expect(explainSpf('+all').text).toContain('Almost always a mistake');
		expect(explainSpf('nonsense').text).toBe('Unknown term.');
	});
});

describe('duration', () => {
	it('picks units to suit the length', () => {
		expect(duration(0.34)).toBe('340 ms');
		expect(duration(12.5)).toBe('12.5 s');
		expect(duration(250)).toBe('4m 10s');
		expect(duration(3 * 3600 + 12 * 60)).toBe('3h 12m');
		expect(duration(2 * 86400 + 4 * 3600 + 30 * 60)).toBe('2d 4h 30m');
		expect(duration(Infinity)).toBe('–');
	});

	it('never shows a unit at its own limit after rounding', () => {
		expect(duration(0.9996)).toBe('1.0 s');
		expect(duration(59.97)).toBe('1m 0s');
		expect(duration(119.6)).toBe('2m 0s');
		expect(duration(3599.7)).toBe('1h 0m');
		expect(duration(86399.9)).toBe('1d 0h 0m');
	});
});

describe('counts and lists in words', () => {
	it('writes a count with its noun', () => {
		expect(plural(1, 'day')).toBe('1 day');
		expect(plural(0, 'day')).toBe('0 days');
		expect(plural(1500, 'byte')).toBe('1500 bytes');
		expect(plural(2, 'prefix', 'prefixes')).toBe('2 prefixes');
		expect(pluralCount(1024, 'packet')).toBe('1,024 packets');
		expect(pluralCount(1, 'packet')).toBe('1 packet');
	});

	it('joins a list', () => {
		expect(listed(['a'])).toBe('a');
		expect(listed(['a', 'b'])).toBe('a and b');
		expect(listed(['a', 'b', 'c'])).toBe('a, b and c');
		expect(numbered('seq', [10])).toBe('seq 10');
		expect(numbered('seq', [10, 20])).toBe('seqs 10 and 20');
		expect(numbered('line', [3, 5, 9])).toBe('lines 3, 5 and 9');
	});
});

describe('email records', () => {
	it('explains each DMARC tag and warns about a policy that does nothing', () => {
		const { tags, warnings } = explainDmarc('v=DMARC1; p=none; x-own=1;');
		expect(tags.map((t) => [t.tag, t.value])).toEqual([['v', 'DMARC1'], ['p', 'none'], ['x-own', '1']]);
		expect(tags[2].text).toBe('');
		expect(warnings).toEqual(['The policy is “none”: reports only, no protection yet.', 'No rua address, so nobody receives the aggregate reports.']);
		expect(explainDmarc('v=DMARC1; P=REJECT; RUA=mailto:a@example.com').warnings).toEqual([]);
	});

	it('counts the lookups inside an include with the include itself', async () => {
		const records: Record<string, string> = { 'spf.example.net': '"v=spf1 a mx -all"' };
		const query = async (name: string) => ({ Status: 0, AD: false, Answer: records[name] ? [{ name, type: 16, TTL: 60, data: records[name] }] : [] });
		const { terms, total, ends } = await explainSpfRecord('v=spf1 ip4:192.0.2.0/24 include:spf.example.net ~all', 'example.com', query);
		expect(terms.map((t) => [t.term, t.lookups])).toEqual([['ip4:192.0.2.0/24', 0], ['include:spf.example.net', 3], ['~all', 0]]);
		expect(total).toBe(3);
		expect(ends).toBe(true);
		expect((await explainSpfRecord('v=spf1 a', 'example.com', query)).ends).toBe(false);
	});

	it('names an include whose lookups could not be counted, at any depth', async () => {
		const query = async (name: string) =>
			name === 'deep.example.net' ? { Status: 2, AD: false } : { Status: 0, AD: false, Answer: [{ name, type: 16, TTL: 60, data: '"v=spf1 include:deep.example.net -all"' }] };
		const { total, uncounted } = await explainSpfRecord('v=spf1 include:spf.example.net -all', 'example.com', query);
		expect([total, uncounted]).toEqual([1, ['spf.example.net']]);
		const missing = async () => ({ Status: 3, AD: false });
		expect((await explainSpfRecord('v=spf1 include:spf.example.net -all', 'example.com', missing)).uncounted).toEqual([]);
	});
});

describe('describeMac', () => {
	it('names the vendor, or says why there is none', () => {
		expect(describeMac('001A2B3C4D5E', { name: 'Example Corp', block: '00:1A:2B' })).toMatchObject({ kind: 'Unicast', vendor: 'Example Corp', block: '00:1A:2B', note: '' });
		expect(describeMac('001A2B3C4D5E', null)).toMatchObject({ vendor: 'Not registered', note: '' });
		expect(describeMac('DAA119000001', null).vendor).toBe('None: locally administered');
	});

	it('tells broadcast from multicast', () => {
		expect(describeMac('FFFFFFFFFFFF', null).kind).toBe('Broadcast');
		expect(describeMac('01005E000005', null).kind).toBe('Multicast');
	});
});

it('quotes a CSV field and doubles the quotes in it', () => {
	expect(csvQuoted('Site "A", floor 2')).toBe('"Site ""A"", floor 2"');
});
