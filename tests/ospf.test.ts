import { describe, expect, it } from 'vitest';
import {
	type Database,
	type NextHop,
	type SpfResult,
	hopKey,
	idText,
	networkKey,
	routerKey,
	spf,
} from '../src/lib/ospf/spf';
import { type Area, ip, network, p2p, randomArea, rng, router, stub, transit, wire } from './fixtures/ospf-random';

const hop = (h: NextHop) => hopKey(h);
const reached = (r: SpfResult, key: string) => r.tree.find((t) => t.key === key);
const route = (r: SpfResult, prefix: string) => r.routes.find((x) => `${idText(x.network)}/${x.length}` === prefix);

describe('spf: point-to-point links', () => {
	// R1 - R2 cost 10, R2 - R3 cost 10, R1 - R3 cost 30.
	const r1 = router('192.0.2.1', [stub('192.0.2.1/32', 1)]);
	const r2 = router('192.0.2.2', [stub('192.0.2.2/32', 1)]);
	const r3 = router('192.0.2.3', [stub('192.0.2.3/32', 1)]);
	wire(r1, r2, '198.51.100.0', 10);
	wire(r2, r3, '198.51.100.4', 10);
	wire(r1, r3, '198.51.100.8', 30);
	const db: Database = { routers: [r1, r2, r3], networks: [] };
	const r = spf(db, r1.id);

	it('finds the shortest path and the next hop address on the link', () => {
		expect(r.error).toBeUndefined();
		const to3 = reached(r, routerKey(r3.id))!;
		expect(to3.cost).toBe(20);
		expect(to3.parents).toEqual([routerKey(r2.id)]);
		expect(to3.nextHops.map(hop)).toEqual(['192.0.2.2|198.51.100.2|198.51.100.1']);
	});

	it('keeps the losing offers, cheapest first', () => {
		expect(reached(r, routerKey(r3.id))!.offers).toEqual([
			{ from: routerKey(r2.id), cost: 20 },
			{ from: routerKey(r1.id), cost: 30 },
		]);
	});

	it('adds stub networks after the tree, the root\'s own as directly connected', () => {
		expect(route(r, '192.0.2.3/32')!.cost).toBe(21);
		expect(route(r, '192.0.2.1/32')!.nextHops.map(hop)).toEqual(['-|-|-']);
		// The R1-R3 link's /30: directly connected at 30, or through R3 at 20 + 30.
		const direct = route(r, '198.51.100.8/30')!;
		expect(direct.cost).toBe(30);
		expect(direct.from).toEqual([routerKey(r1.id)]);
		expect(r.limits).toEqual([]);
		expect(r.unreached).toEqual([]);
	});

	it('joins equal-cost paths', () => {
		const r4 = router('192.0.2.4', []);
		const a = router('192.0.2.1', []);
		const b = router('192.0.2.2', []);
		const c = router('192.0.2.3', []);
		wire(a, b, '198.51.100.0', 5);
		wire(a, c, '198.51.100.4', 5);
		wire(b, r4, '198.51.100.8', 5);
		wire(c, r4, '198.51.100.12', 5);
		r4.links.push(stub('203.0.113.0/24', 1));
		const res = spf({ routers: [a, b, c, r4], networks: [] }, a.id);
		expect(route(res, '203.0.113.0/24')!.cost).toBe(11);
		expect(route(res, '203.0.113.0/24')!.nextHops.map(hop)).toEqual([
			'192.0.2.2|198.51.100.2|198.51.100.1',
			'192.0.2.3|198.51.100.6|198.51.100.5',
		]);
		expect(reached(res, routerKey(r4.id))!.parents).toEqual([routerKey(b.id), routerKey(c.id)]);
	});

	it('uses a link only when both ends list it', () => {
		const a = router('192.0.2.1', [p2p('192.0.2.2', '198.51.100.1', 1)]);
		const b = router('192.0.2.2', [stub('203.0.113.0/24', 1)]);
		const res = spf({ routers: [a, b], networks: [] }, a.id);
		expect(res.unreached).toEqual([routerKey(b.id)]);
		expect(res.notes.map((n) => n.kind)).toEqual(['one-way', 'unreached']);
		expect(res.notes[0].text).toBe('Router 192.0.2.1 lists a point-to-point link to 192.0.2.2, which lists none back, so the link is not used.');
		expect(res.notes[1].text).toBe('Router 192.0.2.2 is in the database but not reachable from 192.0.2.1.');
	});

	it('pairs an unnumbered link only when there is one each way', () => {
		const a = router('192.0.2.1', [p2p('192.0.2.2', '0.0.0.5', 10)]);
		const b = router('192.0.2.2', [p2p('192.0.2.1', '0.0.0.7', 10)]);
		expect(reached(spf({ routers: [a, b], networks: [] }, a.id), routerKey(b.id))!.nextHops.map(hop)).toEqual([
			'192.0.2.2|0.0.0.7|0.0.0.5',
		]);
		a.links.push(p2p('192.0.2.2', '0.0.0.6', 10));
		b.links.push(p2p('192.0.2.1', '0.0.0.8', 10));
		expect(reached(spf({ routers: [a, b], networks: [] }, a.id), routerKey(b.id))!.nextHops.map(hop)).toEqual([
			'192.0.2.2|-|0.0.0.5',
			'192.0.2.2|-|0.0.0.6',
		]);
	});
});

describe('spf: broadcast networks', () => {
	// R1, R2 and R3 on 10.0.0.0/24 (DR R3, at 10.0.0.3); R2 has a loopback.
	const lan = () => ({
		routers: [
			router('192.0.2.1', [transit('10.0.0.3', '10.0.0.1', 10)]),
			router('192.0.2.2', [transit('10.0.0.3', '10.0.0.2', 10), stub('192.0.2.2/32', 1)]),
			router('192.0.2.3', [transit('10.0.0.3', '10.0.0.3', 10)]),
		],
		networks: [network('10.0.0.3', '192.0.2.3', 24, ['192.0.2.1', '192.0.2.2', '192.0.2.3'])],
	});

	it('joins attached routers at cost 0, with their address on the network as next hop', () => {
		const r = spf(lan(), ip('192.0.2.1'));
		expect(reached(r, networkKey(ip('10.0.0.3')))!.cost).toBe(10);
		const to2 = reached(r, routerKey(ip('192.0.2.2')))!;
		expect(to2.cost).toBe(10);
		expect(to2.nextHops.map(hop)).toEqual(['192.0.2.2|10.0.0.2|10.0.0.1']);
		expect(route(r, '10.0.0.0/24')).toMatchObject({ cost: 10, kind: 'transit' });
		expect(route(r, '10.0.0.0/24')!.nextHops.map(hop)).toEqual(['-|-|10.0.0.1']);
		expect(route(r, '192.0.2.2/32')!.cost).toBe(11);
	});

	it('does not use a network LSA that leaves the router out', () => {
		const db = lan();
		db.networks[0].attached = [ip('192.0.2.2'), ip('192.0.2.3')];
		const r = spf(db, ip('192.0.2.1'));
		expect(r.unreached).toHaveLength(3);
		expect(r.notes[0].kind).toBe('one-way');
	});

	it('takes networks before routers at the same distance, so no equal-cost path is lost', () => {
		// R1 reaches R4 directly at 10, and through R2 and the LAN at 5 + 5 + 0.
		const r1 = router('192.0.2.1', []);
		const r2 = router('192.0.2.2', [transit('10.0.0.4', '10.0.0.2', 5)]);
		const r4 = router('192.0.2.4', [transit('10.0.0.4', '10.0.0.4', 5), stub('203.0.113.0/24', 1)]);
		wire(r1, r4, '198.51.100.0', 10);
		wire(r1, r2, '198.51.100.4', 5);
		const db = { routers: [r1, r2, r4], networks: [network('10.0.0.4', '192.0.2.4', 24, ['192.0.2.2', '192.0.2.4'])] };
		const r = spf(db, r1.id);
		expect(reached(r, routerKey(r4.id))!.nextHops.map(hop)).toEqual([
			'192.0.2.2|198.51.100.6|198.51.100.5',
			'192.0.2.4|198.51.100.2|198.51.100.1',
		]);
	});

	it('reads the next hop over an attached network as the router\'s own, even with an equal path elsewhere', () => {
		// R1 is on the LAN at 10, and reaches it through R2 at 5 + 5 too. R3 on the LAN is then
		// reached at 10 only through R1's own interface (the reading in spf.ts).
		const db = lan();
		const [r1, r2] = db.routers;
		wire(r1, r2, '198.51.100.0', 5);
		db.routers[1].links[0] = transit('10.0.0.3', '10.0.0.2', 5);
		const r = spf(db, r1.id);
		const net = reached(r, networkKey(ip('10.0.0.3')))!;
		expect(net.parents).toEqual([routerKey(r1.id), routerKey(r2.id)]);
		expect(net.nextHops.map(hop)).toEqual(['-|-|10.0.0.1', '192.0.2.2|198.51.100.2|198.51.100.1']);
		expect(reached(r, routerKey(ip('192.0.2.3')))!.nextHops.map(hop)).toEqual(['192.0.2.3|10.0.0.3|10.0.0.1']);
	});
});

describe('spf: what is left out', () => {
	it('names a missing root', () => {
		expect(spf({ routers: [], networks: [] }, ip('192.0.2.9')).error).toBe('The database holds no router LSA for 192.0.2.9.');
	});

	it('leaves out LSAs at MaxAge', () => {
		const a = router('192.0.2.1', []);
		const b = router('192.0.2.2', [], { age: 3600 });
		wire(a, b, '198.51.100.0', 1);
		const r = spf({ routers: [a, b], networks: [] }, a.id);
		expect(r.notes.map((n) => n.kind)).toEqual(['max-age', 'missing']);
		expect(r.unreached).toEqual([]);
		expect(r.limits).toEqual([]);
	});

	it('marks the result incomplete for a virtual link, and does not call what it misses unreachable', () => {
		const a = router('192.0.2.1', [{ kind: 'virtual', neighbor: ip('192.0.2.2'), address: ip('10.0.0.1'), metric: 20 }]);
		const b = router('192.0.2.2', [{ kind: 'virtual', neighbor: ip('192.0.2.1'), address: ip('10.0.0.2'), metric: 20 }]);
		const r = spf({ routers: [a, b], networks: [] }, a.id);
		expect(r.limits).toEqual(['router 192.0.2.1 has a virtual link to 192.0.2.2', 'router 192.0.2.2 has a virtual link to 192.0.2.1']);
		expect(r.notes.at(-1)!.text).toBe('Router 192.0.2.2 is not reached; it may be reached through what is not modelled.');
	});

	it('uses neither of two network LSAs with the same ID', () => {
		const db = {
			routers: [router('192.0.2.1', [transit('10.0.0.1', '10.0.0.1', 1)]), router('192.0.2.2', [transit('10.0.0.1', '10.0.0.2', 1)])],
			networks: [
				network('10.0.0.1', '192.0.2.1', 24, ['192.0.2.1', '192.0.2.2']),
				network('10.0.0.1', '192.0.2.9', 24, ['192.0.2.1', '192.0.2.2']),
			],
		};
		const r = spf(db, ip('192.0.2.1'));
		expect(r.limits).toEqual(['the network with DR address 10.0.0.1 has 2 LSAs with the same ID']);
		expect(r.notes.map((n) => n.kind)).toEqual(['duplicate', 'unreached']);
	});

	it('costs a stub router\'s links at 65535 and still uses them when there is no other way', () => {
		const a = router('192.0.2.1', []);
		const b = router('192.0.2.2', []);
		const c = router('192.0.2.3', [stub('203.0.113.0/24', 1)]);
		wire(a, b, '198.51.100.0', 10, 65535);
		wire(b, c, '198.51.100.4', 65535, 10);
		const r = spf({ routers: [a, b, c], networks: [] }, a.id);
		expect(r.notes.map((n) => n.kind)).toEqual(['max-metric']);
		expect(route(r, '203.0.113.0/24')!.cost).toBe(10 + 65535 + 1);
	});
});

// --- The random cross-check: every cost and next-hop set against a search over every path.

interface Step {
	to: string;
	cost: number;
	// The next hop this edge gives when taken first from the root, or after a network the root
	// reaches directly at its distance.
	router: bigint | null;
	address: bigint | null;
	out: bigint | null;
}

// The area as a graph, written apart from spf.ts: which edges exist, and what the first edge of
// a path gives as next hop, with the pairing known from how `wire` built the links.
function graphOf({ routers, networks }: Database): Map<string, Step[]> {
	const graph = new Map<string, Step[]>();
	const add = (from: string, step: Step) => graph.set(from, [...(graph.get(from) ?? []), step]);
	const rById = new Map(routers.map((r) => [r.id, r]));
	const nById = new Map(networks.map((n) => [n.id, n]));
	for (const r of routers) {
		for (const l of r.links) {
			if (l.kind === 'p2p') {
				const w = rById.get(l.neighbor);
				if (!w || !w.links.some((b) => b.kind === 'p2p' && b.neighbor === r.id)) continue;
				// wire() gives .1 to one end and .2 to the other of the same /30.
				const partner = l.address % 4n === 1n ? l.address + 1n : l.address - 1n;
				const back = w.links.some((b) => b.kind === 'p2p' && b.neighbor === r.id && b.address === partner);
				add(routerKey(r.id), { to: routerKey(w.id), cost: l.metric, router: w.id, address: back ? partner : null, out: l.address });
			} else if (l.kind === 'transit') {
				const n = nById.get(l.dr);
				if (!n || !n.attached.includes(r.id)) continue;
				add(routerKey(r.id), { to: networkKey(n.id), cost: l.metric, router: null, address: null, out: l.address });
			}
		}
	}
	for (const n of networks) {
		for (const id of n.attached) {
			const w = rById.get(id);
			const back = w?.links.find((l) => l.kind === 'transit' && l.dr === n.id);
			if (!w || !back || back.kind !== 'transit') continue;
			add(networkKey(n.id), { to: routerKey(w.id), cost: 0, router: w.id, address: back.address, out: null });
		}
	}
	return graph;
}

// Every simple path from the root; for each vertex its least cost and the next hops of the
// paths at that cost, by RFC 2328 16.1.1 as spf.ts reads it.
function bruteForce({ db, root }: Area) {
	const graph = graphOf(db);
	const rootKey = routerKey(root);
	const paths: { vertices: string[]; steps: Step[]; cost: number }[] = [];
	const walk = (at: string, vertices: string[], steps: Step[], cost: number) => {
		paths.push({ vertices, steps, cost });
		for (const s of graph.get(at) ?? []) if (!vertices.includes(s.to)) walk(s.to, [...vertices, s.to], [...steps, s], cost + s.cost);
	};
	walk(rootKey, [rootKey], [], 0);
	const best = new Map<string, number>();
	for (const p of paths) {
		const end = p.vertices.at(-1)!;
		best.set(end, Math.min(best.get(end) ?? Infinity, p.cost));
	}
	// The root's own address on each network it reaches directly at the network's distance.
	const direct = new Map<string, bigint | null>();
	for (const s of graph.get(rootKey) ?? []) if (s.to.startsWith('n:') && s.cost === best.get(s.to)) direct.set(s.to, s.out);
	const hops = new Map<string, Set<string>>();
	for (const p of paths) {
		const end = p.vertices.at(-1)!;
		if (end === rootKey || p.cost !== best.get(end)) continue;
		let h: NextHop = { router: null, address: null, out: null };
		p.steps.forEach((s, i) => {
			if (i === 0) h = { router: s.router, address: s.address, out: s.out };
			else if (p.vertices[i].startsWith('n:') && direct.has(p.vertices[i]))
				h = { router: s.router, address: s.address, out: direct.get(p.vertices[i])! };
		});
		hops.set(end, (hops.get(end) ?? new Set()).add(hopKey(h)));
	}
	// Routes: transit networks at their distance, stubs from each reached router.
	const routes = new Map<string, { cost: number; hops: Set<string> }>();
	const offer = (prefix: string, cost: number, add: Set<string>) => {
		const r = routes.get(prefix);
		if (!r || cost < r.cost) routes.set(prefix, { cost, hops: new Set(add) });
		else if (cost === r.cost) add.forEach((x) => r.hops.add(x));
	};
	const mask = (n: bigint, len: number) => n & (len === 0 ? 0n : ((1n << 32n) - 1n) ^ ((1n << BigInt(32 - len)) - 1n));
	for (const n of db.networks) {
		const k = networkKey(n.id);
		if (best.has(k)) offer(`${idText(mask(n.id, n.length))}/${n.length}`, best.get(k)!, hops.get(k)!);
	}
	for (const r of db.routers) {
		const k = routerKey(r.id);
		if (!best.has(k)) continue;
		for (const l of r.links)
			if (l.kind === 'stub') offer(`${idText(mask(l.network, l.length))}/${l.length}`, best.get(k)! + l.metric, k === rootKey ? new Set(['-|-|-']) : hops.get(k)!);
	}
	return { best, hops, routes };
}

describe('spf: random cross-check against every path', () => {
	it('agrees on every cost and next-hop set', () => {
		const next = rng(2026);
		// How often the cases that matter came up, so the check is known to reach them.
		const seen = { lan: 0, ecmp: 0, viaLan: 0, mixed: 0, damaged: 0 };
		for (let i = 0; i < 1500; i++) {
			const area = randomArea(next);
			const got = spf(area.db, area.root);
			if (area.db.networks.length) seen.lan++;
			if (got.tree.some((t) => t.nextHops.length > 1)) seen.ecmp++;
			if (got.tree.some((t) => t.key.startsWith('r:') && t.parents.some((p) => p.startsWith('n:')))) seen.viaLan++;
			if (got.tree.some((t) => t.key.startsWith('n:') && t.parents.length > 1 && t.parents.includes(got.root))) seen.mixed++;
			if (got.notes.some((n) => n.kind === 'one-way' || n.kind === 'missing')) seen.damaged++;
			const want = bruteForce(area);
			const context = JSON.stringify(area.db, (_, v) => (typeof v === 'bigint' ? idText(v) : v));
			expect(got.error, context).toBeUndefined();
			expect(new Map(got.tree.map((t) => [t.key, t.cost])), context).toEqual(want.best);
			for (const t of got.tree) {
				if (t.key === got.root) continue;
				expect(new Set(t.nextHops.map(hopKey)), `${t.key} ${context}`).toEqual(want.hops.get(t.key));
			}
			expect(
				new Map(got.routes.map((r) => [`${idText(r.network)}/${r.length}`, { cost: r.cost, hops: new Set(r.nextHops.map(hopKey)) }])),
				context,
			).toEqual(want.routes);
		}
		for (const [kind, count] of Object.entries(seen)) expect(count, kind).toBeGreaterThan(kind === 'mixed' ? 5 : 100);
	});
});
