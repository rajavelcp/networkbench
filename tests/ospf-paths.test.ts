import { describe, expect, it } from 'vitest';
import { parseAddress } from '../src/lib/ip';
import { type Arc, inPrefix, prefixMask, prefixText, routeSet, shortestTree } from '../src/lib/ospf/paths';

const v6 = (text: string) => parseAddress(text)!.value;

describe('paths: prefixes of either family', () => {
	it('masks by the family’s width', () => {
		expect(prefixMask(24, 4)).toBe(0xffffff00n);
		expect(prefixMask(0, 6)).toBe(0n);
		expect(prefixMask(128, 6)).toBe((1n << 128n) - 1n);
		expect(prefixText(v6('2001:db8:0:12::1'), 64, 6)).toBe('2001:db8:0:12::/64');
		expect(inPrefix(v6('2001:db8:0:12::9'), v6('2001:db8:0:12::'), 64, 6)).toBe(true);
		expect(inPrefix(v6('2001:db8:0:13::9'), v6('2001:db8:0:12::'), 64, 6)).toBe(false);
	});

	it('keeps the cheapest offer, joins equal ones, and lists IPv4 before IPv6', () => {
		const set = routeSet();
		const hop = (router: bigint) => [{ router, address: null, out: null }];
		set.offer(6, v6('2001:db8:0:12::5'), 64, 'stub', 'r:a', 20, hop(2n));
		set.offer(6, v6('2001:db8:0:12::'), 64, 'stub', 'r:b', 10, hop(3n));
		set.offer(6, v6('2001:db8:0:12::'), 64, 'transit', 'n:c', 10, hop(4n));
		set.offer(4, 0xc0000200n, 24, 'stub', 'r:a', 5, hop(2n));
		const routes = set.routes();
		expect(routes.map((r) => `${prefixText(r.network, r.length, r.family)} ${r.cost} ${r.from.join(',')} ${r.nextHops.length}`)).toEqual([
			'192.0.2.0/24 5 r:a 1',
			'2001:db8:0:12::/64 10 r:b,n:c 2',
		]);
		expect(routes[1].offers).toEqual([{ from: 'n:c', cost: 10 }, { from: 'r:b', cost: 10 }, { from: 'r:a', cost: 20 }]);
	});
});

describe('paths: the tree over opaque keys', () => {
	// OSPFv3 keys a network by its DR's router ID and interface ID; the core must not read keys.
	const arcs: Record<string, Arc<string>[]> = {
		'r:1': [{ to: 'n:2/7', cost: 1, link: 'lan' }, { to: 'r:3', cost: 2, link: 'p2p-a' }, { to: 'r:3', cost: 2, link: 'p2p-bb' }],
		'n:2/7': [{ to: 'r:1', cost: 0, link: 'x' }, { to: 'r:2', cost: 0, link: 'r2-on-lan' }],
		'r:2': [{ to: 'n:2/7', cost: 1, link: 'x' }, { to: 'r:4', cost: 1, link: 'x' }],
		'r:3': [{ to: 'r:1', cost: 2, link: 'x' }, { to: 'r:4', cost: 0, link: 'x' }],
		'r:4': [],
	};
	const tree = shortestTree<string>({
		root: 'r:1',
		arcs: (key) => arcs[key],
		fromRoot: (arc) => [{ router: null, address: null, out: BigInt(arc.link.length) }],
		fromRootLan: (_lan, arc) => [{ router: 2n, address: BigInt(arc.link.length), out: null }],
	});

	it('takes networks first at equal cost and joins equal-cost next hops', () => {
		expect(tree.map((t) => `${t.key} ${t.cost} ${t.parents.join(',')} ${t.nextHops.length}`)).toEqual([
			'r:1 0  0',
			'n:2/7 1 r:1 1',
			'r:2 1 n:2/7 1',
			'r:3 2 r:1 2',
			'r:4 2 r:2,r:3 3',
		]);
	});
});
