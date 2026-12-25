import { describe, expect, it } from 'vitest';
import { type Block, divide, parseSubnet, splitTo } from '../src/lib/ip';
import { type Fact, type Tree, joinLayout, share, splitChoices, subnetFacts, subnetList, subnetParams, treeFor } from '../src/lib/subnet-view';

const subnet = (text: string) => parseSubnet(text)!;
const facts = (text: string) => subnetFacts(subnet(text));
const fact = (list: Fact[], label: string) => list.find((f) => f.label === label);
const labels = (list: Fact[]) => list.map((f) => f.label);
const tree = (text: string): Tree => {
	const s = subnet(text);
	return { family: s.family, root: { network: s.network, prefix: s.prefix } };
};

describe('the facts', () => {
	it('pairs related IPv4 facts', () => {
		const list = facts('10.20.0.0/22');
		expect(labels(list)).toEqual(['Address', 'Network', 'Netmask', 'Wildcard', 'Broadcast', 'Hosts', 'Host range', 'Type', 'Hex', 'Decimal', 'Reverse zones', 'Binary']);
		expect(fact(list, 'Netmask')).toEqual({ label: 'Netmask', value: '255.255.252.0  (/22)', copy: '255.255.252.0' });
		expect(fact(list, 'Broadcast')?.value).toBe('10.20.3.255');
		expect(fact(list, 'Hosts')?.value).toEqual({ count: 1022n, after: ' usable of 1,024' });
		expect(fact(list, 'Host range')?.value).toBe('10.20.0.1 – 10.20.3.254');
		expect(fact(list, 'Binary')).toEqual({ label: 'Binary', value: { binary: true }, cls: 'binary wide' });
	});

	it('words /31 and /32 as RFC 3021 and a single host', () => {
		expect(fact(facts('192.0.2.0/31'), 'Hosts')?.value).toBe('2 (point-to-point, RFC 3021)');
		expect(fact(facts('192.0.2.0/31'), 'Broadcast')?.value).toBe('None');
		expect(fact(facts('192.0.2.7/32'), 'Hosts')?.value).toBe('1 (single host)');
	});

	it('gives the reverse zone, the zones, or the PTR name', () => {
		expect(fact(facts('10.20.0.0/22'), 'Reverse zones')).toEqual({
			label: 'Reverse zones',
			value: { text: '0.20.10.in-addr.arpa\n… 3.20.10.in-addr.arpa', note: '4 zones: reverse zones end on an octet boundary.' },
			cls: 'wide',
		});
		expect(fact(facts('10.20.30.0/24'), 'Reverse zone')).toEqual({ label: 'Reverse zone', value: '30.20.10.in-addr.arpa', cls: 'wide', copy: '30.20.10.in-addr.arpa' });
		expect(fact(facts('10.20.30.64/26'), 'Reverse zone')?.value).toMatchObject({ text: '30.20.10.in-addr.arpa', note: expect.stringContaining('RFC 2317') });
		expect(fact(facts('10.20.30.5/32'), 'PTR name')?.value).toBe('5.30.20.10.in-addr.arpa');
		expect(fact(facts('2001:db8::/34'), 'Reverse zones')?.value).toMatchObject({ note: '4 zones: reverse zones end on a nibble boundary.' });
	});

	it('shows IPv6 addresses whole, and /64 subnets up to a /64', () => {
		const list = facts('2001:db8::/48');
		expect(labels(list)).toEqual(['Address', 'Expanded', 'Network', 'Range', 'Addresses', '/64 subnets', 'Type', 'Reverse zone', 'Binary']);
		expect(fact(list, '/64 subnets')?.value).toEqual({ count: 65536n });
		expect(fact(list, 'Type')?.cls).toBe('plain wide');
		const small = facts('2001:db8::/96');
		expect(labels(small)).not.toContain('/64 subnets');
		expect(fact(small, 'Type')?.cls).toBe('plain');
	});

	it('offers lookups for public addresses only, after Type', () => {
		expect(labels(facts('10.20.0.0/22'))).not.toContain('Look up');
		const network = facts('203.0.113.0/24');
		expect(labels(network)).not.toContain('Look up');
		const pub = facts('1.1.1.0/24');
		expect(labels(pub).indexOf('Look up')).toBe(labels(pub).indexOf('Type') + 1);
		expect(fact(pub, 'Look up')).toEqual({ label: 'Look up', value: { whois: '1.1.1.0/24' }, cls: 'plain wide' });
		expect(fact(facts('1.1.1.1/24'), 'Look up')?.value).toEqual({ whois: '1.1.1.1', dns: '1.1.1.1' });
		expect(fact(facts('1.1.1.0/32'), 'Look up')?.value).toEqual({ whois: '1.1.1.0', dns: '1.1.1.0' });
	});
});

describe('what each Copy takes', () => {
	const copies = (text: string) => Object.fromEntries(facts(text).filter((f) => f.copy).map((f) => [f.label, f.copy]));

	it('gives one value as a config takes it, never a range, count or note', () => {
		expect(copies('10.20.0.0/22')).toEqual({
			Address: '10.20.0.0',
			Network: '10.20.0.0/22',
			Netmask: '255.255.252.0',
			Wildcard: '0.0.3.255',
			Broadcast: '10.20.3.255',
			Decimal: '169082880',
		});
		expect(copies('2001:db8::1/48')).toEqual({
			Address: '2001:db8::1',
			Expanded: '2001:0db8:0000:0000:0000:0000:0000:0001',
			Network: '2001:db8::/48',
			'Reverse zone': '0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa',
		});
	});

	it('copies a zone without its note, and nothing for a missing broadcast', () => {
		expect(copies('10.20.30.64/26')['Reverse zone']).toBe('30.20.10.in-addr.arpa');
		expect(copies('10.20.30.5/32')['PTR name']).toBe('5.30.20.10.in-addr.arpa');
		expect(copies('192.0.2.0/31').Broadcast).toBeUndefined();
	});
});

describe('dividing', () => {
	it('keeps the layout while the block is the same', () => {
		const shown = tree('10.20.0.0/22');
		divide(shown.root, 32);
		expect(treeFor(subnet('10.20.1.7/22'), shown)).toBe(shown);
		expect(treeFor(subnet('10.20.0.0/23'), shown)).toEqual(tree('10.20.0.0/23'));
	});

	it('takes the layout from the link for a new block, if it fits', () => {
		const shown = tree('10.20.0.0/22');
		divide(shown.root, 32);
		const code = subnetParams('10.20.0.0/22', shown).s;
		expect(treeFor(subnet('10.20.0.0/22'), null, code)).toEqual(shown);
		expect(treeFor(subnet('10.20.0.0/22'), null, 'nonsense')).toEqual(tree('10.20.0.0/22'));
	});

	it('offers up to 256 equal subnets, with the hosts in each for IPv4', () => {
		const choices = splitChoices(tree('10.20.0.0/22'));
		expect(choices.map((c) => c.label)).toEqual([
			'/23 (2 subnets of 510 hosts)',
			'/24 (4 subnets of 254 hosts)',
			'/25 (8 subnets of 126 hosts)',
			'/26 (16 subnets of 62 hosts)',
			'/27 (32 subnets of 30 hosts)',
			'/28 (64 subnets of 14 hosts)',
			'/29 (128 subnets of 6 hosts)',
			'/30 (256 subnets of 2 hosts)',
		]);
		expect(choices.some((c) => c.selected)).toBe(false);
		expect(splitChoices(tree('192.0.2.0/30')).map((c) => c.label)).toEqual(['/31 (2 subnets of 2 hosts)', '/32 (4 subnets of 1 host)']);
		expect(splitChoices(tree('2001:db8::/48')).at(-1)?.label).toBe('/56 (256 subnets)');
		expect(splitChoices(tree('192.0.2.1/32'))).toEqual([]);
	});

	it('selects the size every subnet has', () => {
		const t = tree('10.20.0.0/22');
		splitTo(t.root, 24, 32);
		expect(splitChoices(t).filter((c) => c.selected).map((c) => c.prefix)).toEqual([24]);
		divide(t.root.children![0].children![0], 32);
		expect(splitChoices(t).some((c) => c.selected)).toBe(false);
	});

	it('lays out the Join columns, the root on the right', () => {
		// 10.20.0.0/22 into two /23s, then the first /23 into two /24s.
		const t = tree('10.20.0.0/22');
		divide(t.root, 32);
		divide(t.root.children![0], 32);
		const { depth, cells } = joinLayout(t.root);
		expect(depth).toBe(3);
		const short = cells.map(({ block, first, last, column, leaf }) => `/${block.prefix} rows ${first}-${last} col ${column}${leaf ? ' leaf' : ''}`);
		expect(short).toEqual(['/24 rows 0-0 col 0 leaf', '/24 rows 1-1 col 0 leaf', '/23 rows 0-1 col 1', '/23 rows 2-2 col 1 leaf', '/22 rows 0-2 col 2']);
		expect(joinLayout(tree('10.20.0.0/22').root)).toEqual({ depth: 1, cells: [{ block: tree('10.20.0.0/22').root, first: 0, last: 0, column: 0, leaf: true }] });
	});

	it('gives each subnet its share of the bar', () => {
		const root: Block = { network: 0n, prefix: 22 };
		expect(share(root, { network: 0n, prefix: 23 })).toBe(0.5);
		expect(share(root, { network: 0n, prefix: 24 })).toBe(0.25);
	});
});

describe('the address bar and Copy', () => {
	it('keeps the text, and the layout once divided', () => {
		const t = tree('10.20.0.0/22');
		expect(subnetParams(' 10.20.0.0/22 ', t)).toEqual({ q: '10.20.0.0/22', s: '', c: '' });
		divide(t.root, 32);
		expect(subnetParams('10.20.0.0/22', t).s).not.toBe('');
		// While the text is not a subnet, the layout is left out of the link.
		expect(subnetParams('10.20.0.0/2x', t)).toEqual({ q: '10.20.0.0/2x', s: '', c: '' });
		expect(subnetParams('', null)).toEqual({ q: '', s: '', c: '' });
		expect(subnetParams('', null, 'aws').c).toBe('aws');
	});

	it('copies the subnets one per line', () => {
		const t = tree('2001:db8::/48');
		divide(t.root, 128);
		expect(subnetList(t)).toBe('2001:db8::/49\n2001:db8:0:8000::/49');
	});
});

describe('with a cloud’s rules', () => {
	it('counts the hosts left and lists what is reserved, after Type', () => {
		const list = subnetFacts(subnet('1.1.1.0/24'), 'aws');
		expect(fact(list, 'Hosts')?.value).toEqual({ count: 251n, after: ' usable of 256' });
		expect(fact(list, 'Host range')?.value).toBe('1.1.1.4 – 1.1.1.254');
		expect(labels(list).slice(6, 10)).toEqual(['Host range', 'Type', 'Reserved', 'Look up']);
	});

	it('gives no hosts for a size the cloud does not take', () => {
		const list = subnetFacts(subnet('10.0.0.0/30'), 'azure');
		expect(fact(list, 'Hosts')?.value).toBe('None, too small');
		expect(fact(list, 'Host range')?.value).toBe('None');
		expect(labels(list)).not.toContain('Reserved');
	});

	it('names the sizes it does not take in the Split into choices', () => {
		expect(splitChoices(tree('10.20.0.0/26'), 'aws').slice(0, 3).map((c) => c.label)).toEqual(['/27 (2 subnets of 27 hosts)', '/28 (4 subnets of 11 hosts)', '/29 (8 subnets, too small for AWS)']);
	});
});

it('says when a block holds other types than its address', () => {
	expect(fact(facts('10.0.0.0/8'), 'Type')?.value).toBe('Private (RFC 1918)');
	expect(fact(facts('10.0.0.0/7'), 'Type')?.value).toBe('Private (RFC 1918), with other types in the block');
});
