import { describe, expect, it } from 'vitest';
import { type NextHop, hopKey, idText, prefixText, routerKey } from '../src/lib/ospf/paths';
import { MAX_AGE, type SpfResult } from '../src/lib/ospf/spf';
import { type Database3, type Link3, network3Key, routingTable3, spf3 } from '../src/lib/ospf/spf3';
import {
	type Area3,
	ip,
	ip6,
	lanPrefixes,
	linkLsa,
	network3,
	p2p3,
	prefix,
	randomArea3,
	rng,
	router3,
	routerPrefixes,
	transit3,
} from './fixtures/ospf3-random';

const route = (r: SpfResult, p: string) => r.routes.find((x) => prefixText(x.network, x.length, 6) === p);
const hops = (r: SpfResult, p: string) => route(r, p)?.nextHops.map(hopKey);
const loop = (i: number) => prefix(`2001:db8:ff::${i}/128`, 0, { la: true });

describe('spf3: point-to-point links', () => {
	// R1 = R2 over two parallel links (interfaces 1 and 2 on each end), R2 - R3.
	const db: Database3 = {
		routers: [
			router3('192.0.2.1', [p2p3(1, '192.0.2.2', 1, 10), p2p3(2, '192.0.2.2', 2, 10)]),
			router3('192.0.2.2', [p2p3(1, '192.0.2.1', 1, 10), p2p3(2, '192.0.2.1', 2, 10), p2p3(3, '192.0.2.3', 1, 5)]),
			router3('192.0.2.3', [p2p3(1, '192.0.2.2', 3, 5)]),
		],
		networks: [],
		prefixes: [routerPrefixes('192.0.2.1', [loop(1)]), routerPrefixes('192.0.2.2', [loop(2)]), routerPrefixes('192.0.2.3', [loop(3), prefix('2001:db8:3::/64', 7)])],
		// Only R2's Link LSAs on its links to R1, as R1's database holds them.
		links: [linkLsa('192.0.2.2', 1, 'fe80::2:1'), linkLsa('192.0.2.2', 2, 'fe80::2:2')],
	};
	const r = spf3(db, ip('192.0.2.1'));

	it('keeps parallel links apart, each with its neighbor’s link-local address and the own interface ID', () => {
		expect(r.error).toBeUndefined();
		expect(r.notes).toEqual([]);
		expect(hops(r, '2001:db8:ff::2/128')).toEqual(['192.0.2.2|fe80::2:1|interface 1', '192.0.2.2|fe80::2:2|interface 2']);
		expect(route(r, '2001:db8:ff::3/128')!.cost).toBe(15);
		expect(route(r, '2001:db8:3::/64')!.cost).toBe(22);
		expect(hops(r, '2001:db8:3::/64')).toEqual(hops(r, '2001:db8:ff::2/128'));
		expect(hops(r, '2001:db8:ff::1/128')).toEqual(['-|-|-']);
	});

	it('names no address where the Link LSA is not in the database', () => {
		const from3 = spf3(db, ip('192.0.2.3'));
		expect(hops(from3, '2001:db8:ff::1/128')).toEqual(['192.0.2.2|-|interface 1']);
	});

	it('takes the cheaper of two parallel links alone', () => {
		const cheaper = structuredClone(db);
		cheaper.routers[0].links[1].metric = 4;
		expect(hops(spf3(cheaper, ip('192.0.2.1')), '2001:db8:ff::2/128')).toEqual(['192.0.2.2|fe80::2:2|interface 2']);
	});

	it('reads a router’s several router LSAs as one, bits from the smallest Link State ID', () => {
		const split = structuredClone(db);
		const r2 = split.routers[1];
		split.routers[1] = { ...r2, lsid: 4, links: r2.links.slice(2), abr: false };
		split.routers.push({ ...r2, lsid: 1, links: r2.links.slice(0, 2), abr: true });
		const s = spf3(split, ip('192.0.2.1'));
		expect(route(s, '2001:db8:ff::3/128')!.cost).toBe(15);
		const t = routingTable3({ areas: [{ id: 0n, db: split }], externals: [] }, ip('192.0.2.1'));
		expect(t.error).toBeUndefined();
		expect(t.notes).toEqual([]);
		// R2 says it is an area border router in its LSA with the smaller ID: an R1 table that
		// uses its summaries works.
		split.summaries = [{ id: ip6('2001:db8:900::'), length: 48, adv: ip('192.0.2.2'), metric: 5 }];
		const t2 = routingTable3({ areas: [{ id: 0n, db: split }], externals: [] }, ip('192.0.2.1'));
		expect(t2.routes.find((x) => x.type === 'inter')!.cost).toBe(15);
	});

	it('ignores links to a router with the R or V6 bit clear, and says so', () => {
		for (const bit of ['r', 'v6'] as const) {
			const clear = structuredClone(db);
			clear.routers[1][bit] = false;
			const s = spf3(clear, ip('192.0.2.1'));
			expect(route(s, '2001:db8:ff::2/128')).toBeUndefined();
			expect(route(s, '2001:db8:ff::3/128')).toBeUndefined();
			expect(s.notes.map((n) => n.text)).toEqual([
				`Router 192.0.2.2 has the ${bit === 'r' ? 'R' : 'V6'} bit clear, so links to it are ignored (RFC 5340 4.8.1) and it is not reached.`,
				'Router 192.0.2.3 is in the database but not reachable from 192.0.2.1.',
			]);
		}
	});

	it('leaves out NU prefixes, prefixes of another router’s LSA and LSAs at MaxAge', () => {
		const odd = structuredClone(db);
		odd.prefixes[2].prefixes.push(prefix('2001:db8:4::/64', 1, { nu: true }));
		odd.prefixes.push({ ...routerPrefixes('192.0.2.3', [prefix('2001:db8:5::/64', 1)]), ref: { kind: 'router', id: ip('192.0.2.2') }, lsid: 9 });
		odd.prefixes.push({ ...routerPrefixes('192.0.2.2', [prefix('2001:db8:6::/64', 1)]), lsid: 3, age: MAX_AGE });
		const s = spf3(odd, ip('192.0.2.1'));
		expect(route(s, '2001:db8:4::/64')).toBeUndefined();
		expect(route(s, '2001:db8:5::/64')).toBeUndefined();
		expect(route(s, '2001:db8:6::/64')).toBeUndefined();
		expect(s.notes.map((n) => n.kind)).toEqual(['missing', 'max-age']);
	});

	it('marks a virtual link and a repeated Link State ID as limits', () => {
		const v = structuredClone(db);
		v.routers[2].links.push({ kind: 'virtual', iface: 9, neighbor: ip('192.0.2.1'), neighborIface: 9, metric: 1 });
		v.routers.push({ ...v.routers[1] });
		const s = spf3(v, ip('192.0.2.1'));
		expect(s.limits).toEqual(['router 192.0.2.2 has two router LSAs with Link State ID 0', 'router 192.0.2.3 has a virtual link to 192.0.2.1']);
		expect(s.notes.filter((n) => n.kind === 'unreached').map((n) => n.text)).toEqual(['Router 192.0.2.3 is not reached; it may be reached through what is not modelled.']);
	});
});

describe('spf3: a LAN', () => {
	// R1, R2 and R3 on a LAN whose DR is R3 (its interface 5); R2 also has a stub /64.
	const db: Database3 = {
		routers: [
			router3('192.0.2.1', [transit3(1, '192.0.2.3', 5, 1)]),
			router3('192.0.2.2', [transit3(7, '192.0.2.3', 5, 1)]),
			router3('192.0.2.3', [transit3(5, '192.0.2.3', 5, 1)]),
		],
		networks: [network3('192.0.2.3', 5, ['192.0.2.3', '192.0.2.1', '192.0.2.2'])],
		prefixes: [
			lanPrefixes('192.0.2.3', 5, [prefix('2001:db8:10::/64', 0)]),
			routerPrefixes('192.0.2.2', [loop(2), prefix('2001:db8:2::/64', 10)]),
			routerPrefixes('192.0.2.3', [loop(3)]),
		],
		links: [linkLsa('192.0.2.1', 1, 'fe80::1'), linkLsa('192.0.2.2', 7, 'fe80::2'), linkLsa('192.0.2.3', 5, 'fe80::3')],
	};
	const r = spf3(db, ip('192.0.2.1'));

	it('keys the network by its DR’s router ID and interface ID, and finds each router’s link-local address on it', () => {
		expect(r.notes).toEqual([]);
		expect(r.tree.map((t) => `${t.key} ${t.cost}`)).toEqual(['r:192.0.2.1 0', `${network3Key(ip('192.0.2.3'), 5)} 1`, 'r:192.0.2.3 1', 'r:192.0.2.2 1']);
		expect(hops(r, '2001:db8:10::/64')).toEqual(['-|-|interface 1']);
		expect(route(r, '2001:db8:10::/64')!.kind).toBe('transit');
		expect(hops(r, '2001:db8:2::/64')).toEqual(['192.0.2.2|fe80::2|interface 1']);
		expect(route(r, '2001:db8:2::/64')!.cost).toBe(11);
		expect(hops(r, '2001:db8:ff::3/128')).toEqual(['192.0.2.3|fe80::3|interface 1']);
	});

	it('does not reach a router through a network LSA that does not list it, or one whose link names another DR interface', () => {
		const off = structuredClone(db);
		off.routers[1].links[0].neighborIface = 6;
		const s = spf3(off, ip('192.0.2.1'));
		expect(route(s, '2001:db8:2::/64')).toBeUndefined();
		expect(s.notes.map((n) => n.text)).toContain('The network of DR 192.0.2.3, interface 5 lists router 192.0.2.2, which has no transit link to it, so it is not reached through the network.');
	});
});

describe('routingTable3: inter-area and external routes', () => {
	const area = (): Database3 => ({
		routers: [router3('192.0.2.1', [p2p3(1, '192.0.2.2', 1, 10)]), router3('192.0.2.2', [p2p3(1, '192.0.2.1', 1, 10)], { abr: true, asbr: true })],
		networks: [],
		prefixes: [routerPrefixes('192.0.2.2', [prefix('2001:db8:ff::2/128', 0, { la: true })])],
		links: [],
	});

	it('leaves out inter-area and external prefixes with the NU bit, and uses the rest', () => {
		const db = area();
		db.summaries = [
			{ id: ip6('2001:db8:900::'), length: 48, adv: ip('192.0.2.2'), metric: 5 },
			{ id: ip6('2001:db8:901::'), length: 48, adv: ip('192.0.2.2'), metric: 5, nu: true },
		];
		const externals = [
			{ network: 0n, length: 0, adv: ip('192.0.2.2'), type: 2 as const, metric: 20, forward: 0n, tag: 0n },
			{ network: ip6('2001:db8:902::'), length: 48, adv: ip('192.0.2.2'), type: 1 as const, metric: 20, forward: 0n, tag: 0n, nu: true },
		];
		const t = routingTable3({ areas: [{ id: 0n, db }], externals }, ip('192.0.2.1'));
		expect(t.routes.map((r) => `${r.type} ${prefixText(r.network, r.length, 6)} ${r.cost}`)).toEqual(['intra 2001:db8:ff::2/128 10', 'inter 2001:db8:900::/48 15', 'E2 ::/0 20']);
		expect(t.unused.map((u) => `${u.prefix}: ${u.reason}`)).toEqual([
			'2001:db8:901::/48: its prefix has the NU bit (no unicast), so it is left out of the calculation',
			'2001:db8:902::/48: its prefix has the NU bit (no unicast), so it is left out of the calculation',
		]);
	});

	it('goes to a forwarding address through the route that holds it, naming the router that owns it', () => {
		const db = area();
		const externals = [{ network: ip6('2001:db8:903::'), length: 48, adv: ip('192.0.2.2'), type: 1 as const, metric: 3, forward: ip6('2001:db8:ff::2'), tag: 0n }];
		const t = routingTable3({ areas: [{ id: 0n, db }], externals }, ip('192.0.2.1'));
		const e = t.routes.find((r) => r.type === 'E1')!;
		expect(e.cost).toBe(13);
		expect(e.forward).toBe(ip6('2001:db8:ff::2'));
	});

	it('decides an ASBR reached in two areas as RFC1583Compatibility off does, where OSPFv2 could not', () => {
		// R1 is in areas 0 and 1; R9 (an ASBR) is in both, cheaper through the backbone.
		const a0: Database3 = {
			routers: [router3('192.0.2.1', [p2p3(1, '192.0.2.9', 1, 5)], { abr: true }), router3('192.0.2.9', [p2p3(1, '192.0.2.1', 1, 5)], { asbr: true, abr: true })],
			networks: [],
			prefixes: [],
			links: [],
		};
		const a1: Database3 = {
			routers: [router3('192.0.2.1', [p2p3(2, '192.0.2.9', 2, 50)], { abr: true }), router3('192.0.2.9', [p2p3(2, '192.0.2.1', 2, 50)], { asbr: true, abr: true })],
			networks: [],
			prefixes: [],
			links: [],
		};
		const externals = [{ network: ip6('2001:db8:904::'), length: 48, adv: ip('192.0.2.9'), type: 1 as const, metric: 1, forward: 0n, tag: 0n }];
		const t = routingTable3({ areas: [{ id: 0n, db: a0 }, { id: 1n, db: a1 }], externals, externalsIn: [0n, 1n] }, ip('192.0.2.1'));
		expect(t.undecided).toEqual([]);
		const e = t.routes.find((r) => r.type === 'E1')!;
		// RFC 2328 16.4.1 without compatibility: the non-backbone path first, though it costs more.
		expect(e.cost).toBe(51);
		expect(e.nextHops.map(hopKey)).toEqual(['192.0.2.9|-|interface 2']);
	});
});

// The same graph as spf3 reads it, built independently: every link that passes the two-way
// check, with the next hop it gives when taken first from the root.
interface Step {
	to: string;
	cost: number;
	hop: NextHop;
}

function graphOf(db: Database3, root: bigint) {
	const groups = new Map<bigint, typeof db.routers>();
	for (const r of db.routers) groups.set(r.id, [...(groups.get(r.id) ?? []), r]);
	const merged = new Map(
		[...groups].map(([id, list]) => {
			const first = [...list].sort((a, b) => a.lsid - b.lsid)[0];
			return [id, { id, ok: id === root || (first.v6 !== false && first.r !== false), links: list.flatMap((l) => l.links) as Link3[] }];
		}),
	);
	const ll = (router: bigint, iface: number) => db.links.find((l) => l.adv === router && l.iface === iface)?.linkLocal ?? null;
	const graph = new Map<string, Step[]>();
	const add = (from: string, s: Step) => graph.set(from, [...(graph.get(from) ?? []), s]);
	for (const r of merged.values()) {
		for (const l of r.links) {
			if (l.kind === 'p2p') {
				const w = merged.get(l.neighbor);
				if (!w || !w.ok || !w.links.some((b) => b.kind === 'p2p' && b.neighbor === r.id)) continue;
				add(routerKey(r.id), { to: routerKey(w.id), cost: l.metric, hop: { router: w.id, address: ll(w.id, l.neighborIface), out: BigInt(l.iface), family: 6 } });
			} else if (l.kind === 'transit') {
				const n = db.networks.find((x) => x.dr === l.neighbor && x.iface === l.neighborIface);
				if (!n || !n.attached.includes(r.id)) continue;
				add(routerKey(r.id), { to: network3Key(n.dr, n.iface), cost: l.metric, hop: { router: null, address: null, out: BigInt(l.iface), family: 6 } });
			}
		}
	}
	for (const n of db.networks) {
		for (const id of n.attached) {
			const w = merged.get(id);
			const back = w?.links.find((l) => l.kind === 'transit' && l.neighbor === n.dr && l.neighborIface === n.iface);
			if (!w || !w.ok || !back) continue;
			add(network3Key(n.dr, n.iface), { to: routerKey(w.id), cost: 0, hop: { router: w.id, address: ll(w.id, back.iface), out: null, family: 6 } });
		}
	}
	return graph;
}

// Every simple path from the root: each vertex's least cost and the next hops of the paths at
// that cost (RFC 2328 16.1.1 as spf.ts reads it), then each prefix from the vertices reached.
function bruteForce({ db, root }: Area3) {
	const graph = graphOf(db, root);
	const rootKey = routerKey(root);
	const paths: { vertices: string[]; steps: Step[]; cost: number }[] = [];
	const walk = (at: string, vertices: string[], steps: Step[], cost: number) => {
		paths.push({ vertices, steps, cost });
		for (const s of graph.get(at) ?? []) if (!vertices.includes(s.to)) walk(s.to, [...vertices, s.to], [...steps, s], cost + s.cost);
	};
	walk(rootKey, [rootKey], [], 0);
	const best = new Map<string, number>();
	for (const p of paths) best.set(p.vertices.at(-1)!, Math.min(best.get(p.vertices.at(-1)!) ?? Infinity, p.cost));
	const direct = new Map<string, bigint | null>();
	for (const s of graph.get(rootKey) ?? []) if (s.to.startsWith('n:') && s.cost === best.get(s.to) && !direct.has(s.to)) direct.set(s.to, s.hop.out);
	const hops = new Map<string, Set<string>>();
	for (const p of paths) {
		const end = p.vertices.at(-1)!;
		if (end === rootKey || p.cost !== best.get(end)) continue;
		let h: NextHop = { router: null, address: null, out: null };
		p.steps.forEach((s, i) => {
			if (i === 0) h = s.hop;
			else if (p.vertices[i].startsWith('n:') && direct.has(p.vertices[i])) h = { ...s.hop, out: direct.get(p.vertices[i])! };
		});
		hops.set(end, (hops.get(end) ?? new Set()).add(hopKey(h)));
	}
	const routes = new Map<string, { cost: number; hops: Set<string> }>();
	for (const lsa of db.prefixes) {
		const refAdv = lsa.ref.kind === 'router' ? lsa.ref.id : lsa.ref.dr;
		if (refAdv !== lsa.adv) continue;
		const key = lsa.ref.kind === 'router' ? routerKey(lsa.ref.id) : network3Key(lsa.ref.dr, lsa.ref.iface);
		if (!best.has(key)) continue;
		for (const p of lsa.prefixes) {
			if (p.nu) continue;
			const k = prefixText(p.network, p.length, 6);
			const cost = best.get(key)! + p.metric;
			const add = key === rootKey ? new Set(['-|-|-']) : hops.get(key)!;
			const r = routes.get(k);
			if (!r || cost < r.cost) routes.set(k, { cost, hops: new Set(add) });
			else if (cost === r.cost) add.forEach((x) => r.hops.add(x));
		}
	}
	return { best, hops, routes };
}

describe('spf3: random cross-check against every path', () => {
	it('agrees on every cost, next-hop set and prefix', () => {
		const next = rng(6_2026);
		const seen = { lan: 0, ecmp: 0, parallel: 0, split: 0, viaLan: 0, mixed: 0, noAddress: 0, bitClear: 0, damaged: 0 };
		for (let i = 0; i < 1500; i++) {
			const area = randomArea3(next);
			const got = spf3(area.db, area.root);
			const context = JSON.stringify(area.db, (_, v) => (typeof v === 'bigint' ? v.toString(16) : v));
			expect(got.error, context).toBeUndefined();
			const want = bruteForce(area);
			expect(new Map(got.tree.map((t) => [t.key, t.cost])), context).toEqual(want.best);
			for (const t of got.tree) if (t.key !== got.root) expect(new Set(t.nextHops.map(hopKey)), `${t.key} ${context}`).toEqual(want.hops.get(t.key));
			expect(new Map(got.routes.map((r) => [prefixText(r.network, r.length, 6), { cost: r.cost, hops: new Set(r.nextHops.map(hopKey)) }])), context).toEqual(want.routes);

			if (area.db.networks.length) seen.lan++;
			if (got.tree.some((t) => t.nextHops.length > 1)) seen.ecmp++;
			if (got.tree.some((t) => new Set(t.nextHops.map((h) => idText(h.router ?? 0n))).size < t.nextHops.length)) seen.parallel++;
			if (new Set(area.db.routers.map((r) => r.id)).size < area.db.routers.length) seen.split++;
			if (got.tree.some((t) => t.key.startsWith('r:') && t.parents.some((p) => p.startsWith('n:')))) seen.viaLan++;
			if (got.tree.some((t) => t.key.startsWith('n:') && t.parents.length > 1 && t.parents.includes(got.root))) seen.mixed++;
			if (got.tree.some((t) => t.nextHops.some((h) => h.router !== null && h.address === null))) seen.noAddress++;
			if (got.notes.some((n) => n.kind === 'not-transit')) seen.bitClear++;
			if (got.notes.some((n) => n.kind === 'one-way' || n.kind === 'missing')) seen.damaged++;
		}
		for (const [kind, count] of Object.entries(seen)) expect(count, kind).toBeGreaterThan(kind === 'mixed' ? 5 : 50);
	});
});
