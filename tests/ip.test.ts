import { describe, expect, it } from 'vitest';
import {
	type Block,
	MAX_SPLIT_BITS,
	bitGroups,
	cidr,
	coveringPrefix,
	decodeTree,
	divide,
	encodeTree,
	evenPrefix,
	expandIPv6,
	formatAddress,
	hexIPv4,
	isPublicAddress,
	leaves,
	mergeRanges,
	parseAddress,
	parseEntry,
	readSubnet,
	mixedKinds,
	parseSubnet,
	rangeToPrefixes,
	relatedPrefixes,
	reverseName,
	reverseZones,
	sortPrefixes,
	splitTo,
	subtractRanges,
	type Range,
} from '../src/lib/ip';

const v4 = (text: string) => parseAddress(text)!.value;
const range = (text: string): Range => {
	const { family, start, end } = parseEntry(text)!;
	return { family, start, end };
};
const cidrs = (ranges: Range[]) => ranges.flatMap(rangeToPrefixes).map(cidr);

describe('parseAddress', () => {
	it('reads IPv4', () => {
		expect(parseAddress('192.0.2.1')).toEqual({ family: 4, value: 0xc0000201n });
	});

	it('refuses bad IPv4', () => {
		for (const text of ['256.1.1.1', '1.2.3', '1.2.3.4.5', '1..2.3', 'a.b.c.d', '010.1.1.1', '']) {
			expect(parseAddress(text), text).toBeNull();
		}
	});

	it('reads IPv6 in its short forms', () => {
		expect(parseAddress('::')!.value).toBe(0n);
		expect(parseAddress('::1')!.value).toBe(1n);
		expect(parseAddress('2001:db8::1')!.value).toBe(0x20010db8000000000000000000000001n);
		expect(parseAddress('::ffff:192.0.2.1')!.value).toBe(0xffffc0000201n);
	});

	it('refuses bad IPv6', () => {
		for (const text of ['1::2::3', '2001:db8', '1:2:3:4:5:6:7:8:9', '2001:db8::g', '12345::']) {
			expect(parseAddress(text), text).toBeNull();
		}
	});
});

describe('formatAddress', () => {
	it('writes IPv6 in the RFC 5952 short form', () => {
		const short = (text: string) => formatAddress(parseAddress(text)!.value, 6);
		expect(short('2001:0db8:0000:0000:0000:0000:0000:0001')).toBe('2001:db8::1');
		expect(short('2001:db8:0:1:0:0:0:1')).toBe('2001:db8:0:1::1');
		// A single zero group is not shortened.
		expect(short('2001:db8:0:1:1:1:1:1')).toBe('2001:db8:0:1:1:1:1:1');
		expect(short('::')).toBe('::');
		expect(short('::ffff:192.0.2.1')).toBe('::ffff:192.0.2.1');
	});

	it('expands IPv6', () => {
		expect(expandIPv6(parseAddress('2001:db8::1')!.value)).toBe('2001:0db8:0000:0000:0000:0000:0000:0001');
	});
});

describe('reverseName', () => {
	it('builds PTR names', () => {
		expect(reverseName('192.0.2.1')).toBe('1.2.0.192.in-addr.arpa');
		expect(reverseName('2001:db8::1')).toBe(`1.${'0.'.repeat(23)}8.b.d.0.1.0.0.2.ip6.arpa`);
		expect(reverseName('nope')).toBeNull();
	});
});

describe('address forms', () => {
	const v6 = (text: string) => parseAddress(text)!.value;

	it('writes IPv4 in hex', () => {
		expect(hexIPv4(v4('10.20.0.0'))).toEqual(['0A.14.00.00', '0x0A140000']);
		expect(hexIPv4(v4('0.0.0.0'))).toEqual(['00.00.00.00', '0x00000000']);
		expect(hexIPv4(v4('255.255.255.255'))).toEqual(['FF.FF.FF.FF', '0xFFFFFFFF']);
		expect(v4('10.20.0.0').toString()).toBe('169082880');
	});

	it('splits bits into octets or 16-bit groups at the prefix', () => {
		const ipv4 = bitGroups(v4('192.168.1.10'), 20, 4);
		expect(ipv4.map((g) => g.net + g.host)).toEqual(['11000000', '10101000', '00000001', '00001010']);
		expect(ipv4.map((g) => g.net.length)).toEqual([8, 8, 4, 0]);

		const ipv6 = bitGroups(v6('2001:db8::1'), 52, 6);
		expect(ipv6).toHaveLength(8);
		expect(ipv6[1]).toEqual({ net: '0000110110111000', host: '' });
		expect(ipv6[3]).toEqual({ net: '0000', host: '000000000000' });
		expect(ipv6[7].host).toBe('0000000000000001');
		expect(bitGroups(0n, 0, 6).every((g) => g.net === '')).toBe(true);
		expect(bitGroups(0n, 128, 6).every((g) => g.host === '')).toBe(true);
	});

	it('names the reverse zone of a block on an octet or nibble boundary', () => {
		expect(reverseZones(v4('10.20.0.0'), 16, 4)).toEqual({ first: '20.10.in-addr.arpa', last: '20.10.in-addr.arpa', count: 1, partOf: false });
		expect(reverseZones(v4('192.0.2.0'), 24, 4).first).toBe('2.0.192.in-addr.arpa');
		expect(reverseZones(0n, 0, 4).first).toBe('in-addr.arpa');
		expect(reverseZones(v6('2001:db8::'), 32, 6).first).toBe('8.b.d.0.1.0.0.2.ip6.arpa');
		expect(reverseZones(v6('2001:db8:0:100::'), 56, 6).first).toBe('1.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa');
		expect(reverseZones(0n, 0, 6).first).toBe('ip6.arpa');
	});

	it('gives a single address its PTR name', () => {
		expect(reverseZones(v4('192.0.2.1'), 32, 4).first).toBe(reverseName('192.0.2.1'));
		expect(reverseZones(v6('2001:db8::1'), 128, 6).first).toBe(reverseName('2001:db8::1'));
	});

	it('lists the zones a block off the boundary needs', () => {
		expect(reverseZones(v4('10.20.0.0'), 22, 4)).toEqual({ first: '0.20.10.in-addr.arpa', last: '3.20.10.in-addr.arpa', count: 4, partOf: false });
		expect(reverseZones(v4('10.0.0.0'), 9, 4)).toMatchObject({ first: '0.10.in-addr.arpa', last: '127.10.in-addr.arpa', count: 128 });
		expect(reverseZones(v6('2001:db8::'), 50, 6)).toMatchObject({
			first: '0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa',
			last: '3.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa',
			count: 4,
		});
		expect(reverseZones(v6('2001:db8::'), 33, 6)).toMatchObject({ first: '0.8.b.d.0.1.0.0.2.ip6.arpa', last: '7.8.b.d.0.1.0.0.2.ip6.arpa', count: 8 });
	});

	it('puts an IPv4 block smaller than a /24 inside its /24 zone', () => {
		for (const prefix of [25, 26, 31]) {
			expect(reverseZones(v4('192.0.2.64'), prefix, 4)).toEqual({ first: '2.0.192.in-addr.arpa', last: '2.0.192.in-addr.arpa', count: 1, partOf: true });
		}
	});
});

describe('parseSubnet', () => {
	it('works out an IPv4 subnet', () => {
		const s = parseSubnet('10.20.1.10/22')!;
		expect(formatAddress(s.network, 4)).toBe('10.20.0.0');
		expect(formatAddress(s.last, 4)).toBe('10.20.3.255');
		expect(formatAddress(s.netmask, 4)).toBe('255.255.252.0');
		expect(formatAddress(s.wildcard, 4)).toBe('0.0.3.255');
		expect(formatAddress(s.first, 4)).toBe('10.20.0.1');
		expect(formatAddress(s.lastUsable, 4)).toBe('10.20.3.254');
		expect(s.usable).toBe(1022n);
		expect(s.kind).toBe('Private (RFC 1918)');
	});

	it('accepts a dotted netmask and refuses a broken one', () => {
		expect(parseSubnet('192.168.1.10 255.255.255.0')!.prefix).toBe(24);
		expect(parseSubnet('192.168.1.10 255.0.255.0')).toBeNull();
	});

	it('treats /31 and /32 as having no broadcast', () => {
		expect(parseSubnet('10.0.0.0/31')!.usable).toBe(2n);
		expect(parseSubnet('10.0.0.1/32')!.usable).toBe(1n);
	});

	it('works out an IPv6 subnet', () => {
		const s = parseSubnet('2001:db8::/48')!;
		expect(s.total).toBe(1n << 80n);
		expect(formatAddress(s.last, 6)).toBe('2001:db8:0:ffff:ffff:ffff:ffff:ffff');
		expect(s.kind).toBe('Documentation (RFC 3849)');
	});

	it('refuses a prefix that is too long', () => {
		expect(parseSubnet('10.0.0.0/33')).toBeNull();
		expect(parseSubnet('2001:db8::/129')).toBeNull();
	});
});

describe('address types', () => {
	it('tells public from special-purpose addresses', () => {
		for (const text of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) expect(isPublicAddress(text), text).toBe(true);
		for (const text of ['10.1.2.3', '100.64.0.1', '192.0.0.8', '192.88.99.1', '169.254.1.1', 'fe80::1', 'fd00::1', '2001:db8::1', '64:ff9b:1::1', '5f00::1']) {
			expect(isPublicAddress(text), text).toBe(false);
		}
	});
});

describe('dividing a block', () => {
	it('splits into halves and survives a round trip through the URL code', () => {
		const root = { network: v4('10.0.0.0'), prefix: 24 };
		const first = divide(root, 32);
		divide(first, 32);
		expect(leaves(root).map((b) => `${formatAddress(b.network, 4)}/${b.prefix}`)).toEqual(['10.0.0.0/26', '10.0.0.64/26', '10.0.0.128/25']);

		const code = encodeTree(root);
		expect(code).toBe('11000');
		const copy = decodeTree(code, root.network, 24, 32)!;
		expect(encodeTree(copy)).toBe(code);
	});

	it('refuses a code that is malformed or divides past a single address', () => {
		expect(decodeTree('10', 0n, 24, 32)).toBeNull();
		expect(decodeTree('1x0', 0n, 24, 32)).toBeNull();
		expect(decodeTree('100', 0n, 32, 32)).toBeNull();
	});
});

describe('splitting a block into equal subnets', () => {
	const list = (root: Block, family: 4 | 6) => leaves(root).map((b) => `${formatAddress(b.network, family)}/${b.prefix}`);

	it('splits an IPv4 block into every /N', () => {
		const root: Block = { network: v4('192.168.10.0'), prefix: 24 };
		splitTo(root, 29, 32);
		const subnets = list(root, 4);
		expect(subnets).toHaveLength(32);
		expect(subnets.slice(0, 2)).toEqual(['192.168.10.0/29', '192.168.10.8/29']);
		expect(subnets.at(-1)).toBe('192.168.10.248/29');
		expect(evenPrefix(root)).toBe(29);
	});

	it('splits an IPv6 block on nibble and non-nibble lengths', () => {
		const root: Block = { network: parseAddress('2001:db8::')!.value, prefix: 48 };
		splitTo(root, 56, 128);
		const subnets = list(root, 6);
		expect(subnets).toHaveLength(256);
		expect(subnets.slice(0, 2)).toEqual(['2001:db8::/56', '2001:db8:0:100::/56']);
		expect(subnets.at(-1)).toBe('2001:db8:0:ff00::/56');

		splitTo(root, 50, 128);
		expect(list(root, 6)).toEqual(['2001:db8::/50', '2001:db8:0:4000::/50', '2001:db8:0:8000::/50', '2001:db8:0:c000::/50']);
	});

	it('replaces an uneven layout, and splitting to its own length joins it', () => {
		const root: Block = { network: v4('10.0.0.0'), prefix: 24 };
		divide(divide(root, 32), 32);
		expect(evenPrefix(root)).toBeNull();

		splitTo(root, 26, 32);
		expect(list(root, 4)).toEqual(['10.0.0.0/26', '10.0.0.64/26', '10.0.0.128/26', '10.0.0.192/26']);
		splitTo(root, 24, 32);
		expect(list(root, 4)).toEqual(['10.0.0.0/24']);
		expect(evenPrefix(root)).toBe(24);
	});

	it('goes down to single addresses within the cap, and survives the URL code', () => {
		const root: Block = { network: v4('10.0.0.0'), prefix: 32 - MAX_SPLIT_BITS };
		splitTo(root, 32, 32);
		expect(leaves(root)).toHaveLength(2 ** MAX_SPLIT_BITS);

		const copy = decodeTree(encodeTree(root), root.network, root.prefix, 32)!;
		expect(list(copy, 4)).toEqual(list(root, 4));
	});

	it('refuses lengths past the cap, past a single address, shorter than the block or not whole', () => {
		const root: Block = { network: v4('10.0.0.0'), prefix: 16 };
		expect(() => splitTo(root, 16 + MAX_SPLIT_BITS + 1, 32)).toThrow(RangeError);
		expect(() => splitTo(root, 15, 32)).toThrow(RangeError);
		expect(() => splitTo(root, 20.5, 32)).toThrow(RangeError);
		expect(() => splitTo({ network: 0n, prefix: 30 }, 33, 32)).toThrow(RangeError);
		expect(leaves(root)).toHaveLength(1);
	});
});

describe('ranges and prefixes', () => {
	it('turns a range into the fewest prefixes', () => {
		expect(cidrs([range('192.168.10.1 - 192.168.10.20')])).toEqual([
			'192.168.10.1/32',
			'192.168.10.2/31',
			'192.168.10.4/30',
			'192.168.10.8/29',
			'192.168.10.16/30',
			'192.168.10.20/32',
		]);
		expect(cidrs([range('0.0.0.0 - 255.255.255.255')])).toEqual(['0.0.0.0/0']);
	});

	it('summarizes adjacent and overlapping prefixes', () => {
		const merged = mergeRanges(['10.20.0.0/24', '10.20.1.0/24', '10.20.2.0/23', '10.20.4.0/22', '10.20.5.0/24'].map(range));
		expect(cidrs(merged)).toEqual(['10.20.0.0/21']);
	});

	it('keeps IPv4 and IPv6 apart', () => {
		const merged = mergeRanges([range('2001:db8:0:1::/64'), range('10.0.0.0/8'), range('2001:db8::/64')]);
		expect(cidrs(merged)).toEqual(['10.0.0.0/8', '2001:db8::/63']);
	});

	it('takes prefixes out', () => {
		const left = subtractRanges([range('10.0.0.0/24')], [range('10.0.0.64/26')]);
		expect(cidrs(left)).toEqual(['10.0.0.0/26', '10.0.0.128/25']);
	});

	it('finds the smallest prefix covering a range', () => {
		expect(cidr(coveringPrefix(range('10.0.1.0 - 10.0.2.255')))).toBe('10.0.0.0/22');
		expect(cidr(coveringPrefix(range('10.0.0.5')))).toBe('10.0.0.5/32');
	});
});

describe('parseEntry', () => {
	it('reads the formats a pasted list can hold', () => {
		expect(cidrs([range('10.1.0.0 255.255.0.0')])).toEqual(['10.1.0.0/16']);
		expect(cidrs([range('10.2.0.0 0.0.255.255')])).toEqual(['10.2.0.0/16']);
		expect(cidrs([range('10.3.0.1')])).toEqual(['10.3.0.1/32']);
	});

	it('reads a host with a 0.0.0.0 wildcard as the host, and 0.0.0.0 0.0.0.0 as the default route', () => {
		expect(cidrs([range('10.1.1.1 0.0.0.0')])).toEqual(['10.1.1.1/32']);
		expect(parseEntry('10.1.1.1 0.0.0.0')!.normalized).toBeUndefined();
		expect(cidrs([range('0.0.0.0 0.0.0.0')])).toEqual(['0.0.0.0/0']);
		expect(cidrs([range('10.1.1.1 255.255.255.255')])).toEqual(['10.1.1.1/32']);
	});

	it('notes when host bits were set', () => {
		expect(parseEntry('10.1.2.3/8')!.normalized).toBe('10.0.0.0/8');
		expect(parseEntry('10.0.0.0/8')!.normalized).toBeUndefined();
	});

	it('refuses nonsense and backwards ranges', () => {
		expect(parseEntry('hello')).toBeNull();
		expect(parseEntry('10.0.0.9 - 10.0.0.1')).toBeNull();
		expect(parseEntry('10.0.0.1 - 2001:db8::1')).toBeNull();
	});
});

describe('relatedPrefixes', () => {
	it('splits RIPEstat’s related prefixes into those inside and those covering', () => {
		expect(relatedPrefixes('2001:4860::/32', ['2001:4860:1025::/48', '2001:4860:4805::/48'])).toEqual({ more: ['2001:4860:1025::/48', '2001:4860:4805::/48'], less: [] });
		expect(relatedPrefixes('8.8.8.0/24', ['8.0.0.0/9', '8.0.0.0/12'])).toEqual({ more: [], less: ['8.0.0.0/9', '8.0.0.0/12'] });
		expect(relatedPrefixes('10.0.0.0/16', ['10.0.0.0/8', '10.0.1.0/24', '10.0.0.0/16'])).toEqual({ more: ['10.0.1.0/24'], less: ['10.0.0.0/8'] });
	});

	it('leaves out prefixes that neither contain nor sit inside it, other families and junk', () => {
		expect(relatedPrefixes('10.0.0.0/16', ['10.1.0.0/24', '2001:db8::/32', 'not a prefix'])).toEqual({ more: [], less: [] });
		expect(relatedPrefixes('not a prefix', ['10.0.0.0/8'])).toEqual({ more: [], less: [] });
	});
});

describe('sortPrefixes', () => {
	it('orders one family by address, the shorter mask first, and leaves out the rest', () => {
		const list = ['10.10.0.0/16', '2001:db8::/32', '9.0.0.0/8', '10.10.0.0/24', '10.2.0.0/16', 'junk'];
		expect(sortPrefixes(list, 4)).toEqual(['9.0.0.0/8', '10.2.0.0/16', '10.10.0.0/16', '10.10.0.0/24']);
		expect(sortPrefixes(list, 6)).toEqual(['2001:db8::/32']);
	});
});

describe('masks that can be read two ways', () => {
	const read = (text: string) => {
		const r = readSubnet(text);
		return 'subnet' in r ? [cidr(r.subnet), r.wildcard] : r.fault;
	};

	it('takes a netmask after a slash', () => {
		expect(read('10.0.0.9/255.255.255.0')).toEqual(['10.0.0.0/24', undefined]);
		expect(cidrs([range('10.0.0.0/255.255.254.0')])).toEqual(['10.0.0.0/23']);
	});

	it('reads a host with 0.0.0.0, and 0.0.0.0 255.255.255.255, as wildcards', () => {
		expect(read('10.1.1.1 0.0.0.0')).toEqual(['10.1.1.1/32', '0.0.0.0']);
		expect(read('0.0.0.0 255.255.255.255')).toEqual(['0.0.0.0/0', '255.255.255.255']);
		expect(read('0.0.0.0 0.0.0.0')).toEqual(['0.0.0.0/0', undefined]);
		expect(parseEntry('0.0.0.0 255.255.255.255')).toMatchObject({ start: 0n, end: 0xffffffffn, normalized: '0.0.0.0/0' });
	});

	it('names a leading zero', () => {
		expect(read('10.0.0.010/24')).toMatch(/without leading zeros/);
	});

	it('takes a range with a dash as the site prints it', () => {
		expect(cidrs([range('10.0.0.0 – 10.0.0.255')])).toEqual(['10.0.0.0/24']);
	});
});

describe('mixedKinds', () => {
	it('tells a block of one type from one that runs into another', () => {
		const mixed = (text: string) => mixedKinds(parseSubnet(text)!);
		for (const one of ['10.0.0.0/8', '10.1.0.0/16', '192.168.0.0/16', '8.8.8.0/24', '2001:db8::/32', '2606:4700::/32', 'fd00::/8']) expect(mixed(one), one).toBe(false);
		for (const several of ['10.0.0.0/7', '172.16.0.0/11', '172.0.0.0/8', '0.0.0.0/0', '192.168.0.0/15', '2000::/3', 'fe80::/9']) expect(mixed(several), several).toBe(true);
	});
});
