import { describe, expect, it } from 'vitest';
import { type Database, type ExternalLsa, type RouterLsa, type SummaryLsa, MAX_AGE, hopKey, idText, routerKey, spf } from '../src/lib/ospf/spf';
import { LS_INFINITY, type Lsdb, type Table, prefixText, routingTable } from '../src/lib/ospf/table';
import { ip, randomArea, rng, router, stub, wire } from './fixtures/ospf-random';

const sum = (prefix: string, adv: string, metric: number, over: Partial<SummaryLsa> = {}): SummaryLsa => {
	const [n, l] = prefix.split('/');
	return { id: ip(n), length: Number(l), adv: ip(adv), metric, ...over };
};
const asbrSum = (asbr: string, adv: string, metric: number): SummaryLsa => ({ id: ip(asbr), length: 32, adv: ip(adv), metric });
const ext = (prefix: string, adv: string, type: 1 | 2, metric: number, over: Partial<ExternalLsa> = {}): ExternalLsa => {
	const [n, l] = prefix.split('/');
	return { network: ip(n), length: Number(l), adv: ip(adv), type, metric, forward: 0n, tag: 0n, ...over };
};
const route = (t: Table, prefix: string) => t.routes.find((r) => prefixText(r.network, r.length) === prefix);
const said = (t: Table, prefix: string) => {
	const r = route(t, prefix);
	if (!r) return undefined;
	return `${r.type} ${r.cost}${r.distance !== null && r.type.endsWith('2') ? `/${r.distance}` : ''} via ${r.nextHops.map((h) => (h.router === null ? 'connected' : idText(h.router))).join(',')}`;
};
const unused = (t: Table, prefix: string) => t.unused.filter((u) => u.prefix === prefix).map((u) => u.reason);

// Area 0: R1 (the root) to R2 at 10 and R3 at 20, R2 and R3 to R4 at 5. R2 and R3 are area
// border routers, R4 an ASBR.
function backbone(): Database {
	const r1 = router('192.0.2.1', [stub('192.0.2.1/32', 1)]);
	const r2 = router('192.0.2.2', [], { abr: true });
	const r3 = router('192.0.2.3', [], { abr: true });
	const r4 = router('192.0.2.4', [stub('203.0.113.0/28', 1)], { asbr: true });
	wire(r1, r2, '198.51.100.0', 10);
	wire(r1, r3, '198.51.100.4', 20);
	wire(r2, r4, '198.51.100.8', 5);
	wire(r3, r4, '198.51.100.12', 5);
	return { routers: [r1, r2, r3, r4], networks: [] };
}
const R1 = ip('192.0.2.1');
const one = (db: Database, externals: ExternalLsa[] = []): Lsdb => ({ areas: [{ id: 0n, db }], externals });

describe('routingTable: inter-area routes', () => {
	it('adds a summary’s metric to the distance to its area border router', () => {
		const db = { ...backbone(), summaries: [sum('198.51.100.64/27', '192.0.2.2', 7)] };
		const t = routingTable(one(db), R1);
		expect(said(t, '198.51.100.64/27')).toBe('inter 17 via 192.0.2.2');
		expect(route(t, '198.51.100.64/27')!.via).toEqual([ip('192.0.2.2')]);
	});

	it('joins the next hops of equal summaries from two area border routers', () => {
		const db = { ...backbone(), summaries: [sum('198.51.100.64/27', '192.0.2.2', 15), sum('198.51.100.64/27', '192.0.2.3', 5)] };
		const t = routingTable(one(db), R1);
		expect(said(t, '198.51.100.64/27')).toBe('inter 25 via 192.0.2.2,192.0.2.3');
		expect(route(t, '198.51.100.64/27')!.via).toEqual([ip('192.0.2.2'), ip('192.0.2.3')]);
	});

	it('keeps the cheaper summary and lists the other as an offer', () => {
		const db = { ...backbone(), summaries: [sum('198.51.100.64/27', '192.0.2.2', 15), sum('198.51.100.64/27', '192.0.2.3', 6)] };
		const t = routingTable(one(db), R1);
		expect(said(t, '198.51.100.64/27')).toBe('inter 25 via 192.0.2.2');
		expect(route(t, '198.51.100.64/27')!.offers.map((o) => `${o.type} ${o.cost} ${idText(o.by!)}`)).toEqual(['inter 25 192.0.2.2', 'inter 26 192.0.2.3']);
	});

	it('uses no summary that is at MaxAge, unreachable, from a router without the B bit, not reached or its own', () => {
		const db = backbone();
		db.routers.push(router('192.0.2.9', [], { abr: true }));
		db.summaries = [
			sum('198.51.100.64/27', '192.0.2.2', 1, { age: MAX_AGE }),
			sum('198.51.100.96/27', '192.0.2.2', LS_INFINITY),
			sum('198.51.100.128/27', '192.0.2.4', 1),
			sum('198.51.100.160/27', '192.0.2.9', 1),
			sum('198.51.100.192/27', '192.0.2.1', 1),
		];
		const t = routingTable(one(db), R1);
		expect(t.routes.filter((r) => r.type === 'inter')).toEqual([]);
		expect(unused(t, '198.51.100.64/27')).toEqual(['it is at MaxAge (being flushed)']);
		expect(unused(t, '198.51.100.96/27')).toEqual(['its metric is LSInfinity (unreachable)']);
		expect(unused(t, '198.51.100.128/27')).toEqual(['its advertising router 192.0.2.4 does not say it is an area border router (no B bit)']);
		expect(unused(t, '198.51.100.160/27')).toEqual(['its advertising router 192.0.2.9 is not reached in area 0']);
		expect(unused(t, '198.51.100.192/27')).toEqual([]);
	});

	it('prefers an intra-area route to a summary for the same prefix', () => {
		const db = { ...backbone(), summaries: [sum('203.0.113.0/28', '192.0.2.2', 1)] };
		const t = routingTable(one(db), R1);
		expect(said(t, '203.0.113.0/28')).toBe('intra 16 via 192.0.2.2');
		expect(route(t, '203.0.113.0/28')!.offers.map((o) => `${o.type} ${o.cost}`)).toEqual(['intra 16', 'inter 11']);
	});
});

describe('routingTable: external routes', () => {
	it('costs a type 1 route as distance plus metric, a type 2 route by its metric', () => {
		const t = routingTable(one(backbone(), [ext('0.0.0.0/0', '192.0.2.4', 2, 20), ext('203.0.113.64/26', '192.0.2.4', 1, 20)]), R1);
		expect(said(t, '0.0.0.0/0')).toBe('E2 20/15 via 192.0.2.2');
		expect(said(t, '203.0.113.64/26')).toBe('E1 35 via 192.0.2.2');
		expect(route(t, '0.0.0.0/0')!.via).toEqual([ip('192.0.2.4')]);
	});

	it('prefers type 1 to type 2 whatever the cost, and between type 2 routes the shorter distance', () => {
		const db = backbone();
		db.routers[2].asbr = true;
		const t = routingTable(
			one(db, [ext('203.0.113.64/26', '192.0.2.4', 2, 1), ext('203.0.113.64/26', '192.0.2.3', 1, 100), ext('203.0.113.128/26', '192.0.2.4', 2, 20), ext('203.0.113.128/26', '192.0.2.3', 2, 20)]),
			R1,
		);
		expect(said(t, '203.0.113.64/26')).toBe('E1 120 via 192.0.2.2,192.0.2.3');
		expect(said(t, '203.0.113.128/26')).toBe('E2 20/15 via 192.0.2.2');
	});

	it('joins the next hops of equal type 2 routes from two ASBRs', () => {
		// R6, an ASBR, straight from R1 at 15: as far as R4 is through R2.
		const db = backbone();
		const r6 = router('192.0.2.6', [], { asbr: true });
		wire(db.routers[0], r6, '198.51.100.24', 15);
		db.routers.push(r6);
		const t = routingTable(one(db, [ext('203.0.113.128/26', '192.0.2.4', 2, 20), ext('203.0.113.128/26', '192.0.2.6', 2, 20)]), R1);
		expect(said(t, '203.0.113.128/26')).toBe('E2 20/15 via 192.0.2.2,192.0.2.6');
		expect(route(t, '203.0.113.128/26')!.via).toEqual([ip('192.0.2.4'), ip('192.0.2.6')]);
	});

	it('sends traffic to a forwarding address by the route that holds it', () => {
		const t = routingTable(one(backbone(), [ext('203.0.113.64/26', '192.0.2.4', 1, 20, { forward: ip('198.51.100.6') })]), R1);
		expect(said(t, '203.0.113.64/26')).toBe('E1 40 via 192.0.2.3');
		expect(route(t, '203.0.113.64/26')!.forward).toBe(ip('198.51.100.6'));
		const lost = routingTable(one(backbone(), [ext('203.0.113.64/26', '192.0.2.4', 1, 20, { forward: ip('10.9.9.9') })]), R1);
		expect(route(lost, '203.0.113.64/26')).toBeUndefined();
		expect(unused(lost, '203.0.113.64/26')).toEqual(['its forwarding address 10.9.9.9 is in no intra-area or inter-area route']);
	});

	it('takes the longest route that holds a forwarding address', () => {
		// R1's own /25 at 50 is listed before its /30 to R3 at 20, which holds the address too.
		const db = backbone();
		db.routers[0].links.splice(1, 0, stub('198.51.100.0/25', 50));
		const t = routingTable(one(db, [ext('203.0.113.64/26', '192.0.2.4', 1, 20, { forward: ip('198.51.100.6') })]), R1);
		expect(said(t, '203.0.113.64/26')).toBe('E1 40 via 192.0.2.3');
	});

	it('uses no external route from a router without the E bit, not reached, or behind an intra-area route', () => {
		const t = routingTable(one(backbone(), [ext('203.0.113.64/26', '192.0.2.2', 2, 20), ext('203.0.113.128/26', '192.0.2.8', 2, 20), ext('203.0.113.0/28', '192.0.2.4', 1, 1)]), R1);
		expect(unused(t, '203.0.113.64/26')).toEqual(['192.0.2.2 does not say it is an ASBR (no E bit)']);
		expect(unused(t, '203.0.113.128/26')).toEqual(['its ASBR 192.0.2.8 is not reached, in an area or through a type 4 summary']);
		expect(said(t, '203.0.113.0/28')).toBe('intra 16 via 192.0.2.2');
	});

	it('reaches an ASBR in another area through a type 4 summary', () => {
		const db = { ...backbone(), asbrSummaries: [asbrSum('192.0.2.9', '192.0.2.3', 4)] };
		const t = routingTable(one(db, [ext('0.0.0.0/0', '192.0.2.9', 1, 10)]), R1);
		expect(said(t, '0.0.0.0/0')).toBe('E1 34 via 192.0.2.2,192.0.2.3');
	});
});

// Area 0 as above with R2 also in area 1, which is an NSSA: R2 to R5 at 3, R5 an ASBR.
function twoAreas(): Lsdb {
	const r2 = router('192.0.2.2', [], { abr: true });
	const r5 = router('192.0.2.5', [], { asbr: true });
	wire(r2, r5, '198.51.100.16', 3);
	const area1: Database = { routers: [r2, r5], networks: [], nssa: [ext('203.0.113.192/26', '192.0.2.5', 2, 30, { translate: true })] };
	return { areas: [{ id: 0n, db: backbone() }, { id: 1n, db: area1 }], externals: [ext('0.0.0.0/0', '192.0.2.4', 2, 1)] };
}

describe('routingTable: NSSAs and area border routers', () => {
	it('gives a router in an NSSA its type 7 routes and no type 5 ones', () => {
		// R2 as if only in area 1.
		const t = routingTable({ ...twoAreas(), areas: [twoAreas().areas[1]] }, ip('192.0.2.2'));
		expect(said(t, '203.0.113.192/26')).toBe('N2 30/3 via 192.0.2.5');
		expect(route(t, '0.0.0.0/0')).toBeUndefined();
		expect(unused(t, '0.0.0.0/0')).toEqual(['area 1 is an NSSA, which holds no type 5 LSAs']);
		expect(t.limits).toEqual(['router 192.0.2.2 is an area border router and only area 1 of its areas was pasted, so routes it learns in its other areas are missing']);
	});

	it('uses no LSA the router originated itself', () => {
		const t = routingTable(twoAreas(), ip('192.0.2.5'));
		expect(route(t, '203.0.113.192/26')).toBeUndefined();
		expect(unused(t, '203.0.113.192/26')).toEqual([]);
	});

	it('as an area border router: routes from both areas, type 5 through the backbone, type 7 through the NSSA', () => {
		const t = routingTable(twoAreas(), ip('192.0.2.2'));
		expect(said(t, '198.51.100.16/30')).toBe('intra 3 via connected');
		expect(said(t, '0.0.0.0/0')).toBe('E2 1/5 via 192.0.2.4');
		expect(said(t, '203.0.113.192/26')).toBe('N2 30/3 via 192.0.2.5');
		expect(route(t, '203.0.113.192/26')!.area).toBe(1n);
	});

	it('as an area border router, uses the backbone’s summaries only', () => {
		const lsdb = twoAreas();
		lsdb.areas[1].db.summaries = [sum('198.51.100.64/27', '192.0.2.5', 1)];
		lsdb.areas[1].db.routers[1].abr = true;
		const t = routingTable(lsdb, ip('192.0.2.2'));
		expect(route(t, '198.51.100.64/27')).toBeUndefined();
		expect(unused(t, '198.51.100.64/27')).toEqual(['an area border router uses the backbone’s summaries only, not area 1’s']);
	});

	it('says when only one of an area border router’s areas was pasted', () => {
		const t = routingTable(one(backbone()), ip('192.0.2.2'));
		expect(t.limits).toEqual(['router 192.0.2.2 is an area border router and only area 0 of its areas was pasted, so routes it learns in its other areas are missing']);
	});

	it('does not model an area border router outside the backbone', () => {
		const lsdb = twoAreas();
		lsdb.areas[0].id = 2n;
		const t = routingTable(lsdb, ip('192.0.2.2'));
		expect(t.limits[0]).toBe('router 192.0.2.2 is in areas 2 and 1 but not the backbone, and which summaries it then uses is not modelled');
		expect(t.routes.filter((r) => r.type !== 'intra')).toEqual([]);
	});

	it('cannot tell which path to an ASBR in two areas it takes, when RFC1583Compatibility decides', () => {
		// R2 is an ASBR in both areas: in area 0 at 10 from R1; with R1 also in area 1 at 4 from R2.
		const lsdb = twoAreas();
		lsdb.areas[0].db.routers[1].asbr = true;
		const r1in1 = router('192.0.2.1', [], { abr: true });
		const r2in1 = lsdb.areas[1].db.routers[0];
		r2in1.asbr = true;
		wire(r1in1, r2in1, '198.51.100.20', 12);
		lsdb.areas[1].db.routers.push(r1in1);
		lsdb.externals.push(ext('203.0.113.64/26', '192.0.2.2', 2, 5));
		const t = routingTable(lsdb, R1);
		expect(route(t, '203.0.113.64/26')).toBeUndefined();
		expect(t.undecided.map((u) => u.prefix)).toEqual(['203.0.113.64/26']);
		expect(t.undecided[0].reason).toMatch(/^Its ASBR 192\.0\.2\.2 is reached in areas 0 and 1, and which path the router takes depends on RFC1583Compatibility/);
	});

	it('cannot tell between equal type 5 and type 7 routes', () => {
		const lsdb = twoAreas();
		lsdb.externals.push(ext('203.0.113.192/26', '192.0.2.4', 2, 30));
		lsdb.areas[1].db.nssa = [ext('203.0.113.192/26', '192.0.2.5', 2, 30)];
		// From R2: type 5 at distance 5, type 7 at 3; not equal.
		expect(said(routingTable(lsdb, ip('192.0.2.2')), '203.0.113.192/26')).toBe('N2 30/3 via 192.0.2.5');
		lsdb.areas[1].db.routers[1].links = lsdb.areas[1].db.routers[1].links.map((l) => ({ ...l, metric: 5 }));
		lsdb.areas[1].db.routers[0].links = lsdb.areas[1].db.routers[0].links.map((l) => ({ ...l, metric: 5 }));
		const t = routingTable(lsdb, ip('192.0.2.2'));
		expect(route(t, '203.0.113.192/26')).toBeUndefined();
		expect(t.undecided.map((u) => u.reason)).toEqual(['Type 5 and type 7 routes to 203.0.113.192/26 are equal, and RFC 3101’s choice between them is not modelled.']);
	});

	it('uses no type 5 LSA where it is not known that the area holds them', () => {
		const t = routingTable({ ...one(backbone(), [ext('0.0.0.0/0', '192.0.2.4', 2, 1)]), externalsIn: [] }, R1);
		expect(route(t, '0.0.0.0/0')).toBeUndefined();
		expect(t.limits).toEqual(['whether area 0 holds the type 5 LSAs (a stub area or NSSA holds none) is not known, so no routes from them are shown']);
	});
});

// --- Random cross-check: every summary and external route of random areas against a plain
// reading of 16.2 and 16.4 over the tree's costs (which tests/ospf.test.ts checks).

function plainTable(db: Database, externals: ExternalLsa[], root: bigint) {
	const tree = spf(db, root);
	const at = (id: bigint) => tree.tree.find((v) => v.key === routerKey(id));
	const lsa = (id: bigint) => db.routers.find((r) => r.id === id);
	type Option = { type: string; cost: number; distance: number; hops: string[] };
	const options = new Map<string, Option[]>();
	const add = (prefix: string, o: Option) => options.set(prefix, [...(options.get(prefix) ?? []), o]);
	for (const r of tree.routes) add(prefixText(r.network, r.length), { type: 'intra', cost: r.cost, distance: 0, hops: r.nextHops.map(hopKey) });
	for (const s of db.summaries ?? []) {
		const v = at(s.adv);
		if (s.adv === root || (s.age ?? 0) >= MAX_AGE || s.metric >= LS_INFINITY || !v || !lsa(s.adv)?.abr) continue;
		add(prefixText(s.id, s.length), { type: 'inter', cost: v.cost + s.metric, distance: 0, hops: v.nextHops.map(hopKey) });
	}
	const local = new Map(
		[...options].map(([p, list]) => {
			const min = Math.min(...list.filter((o) => o.type === 'intra').map((o) => o.cost));
			const inter = Math.min(...list.filter((o) => o.type === 'inter').map((o) => o.cost));
			return [p, list.some((o) => o.type === 'intra') ? list.filter((o) => o.type === 'intra' && o.cost === min) : list.filter((o) => o.cost === inter)];
		}),
	);
	for (const e of externals) {
		const v = at(e.adv);
		if (e.adv === root || (e.age ?? 0) >= MAX_AGE || e.metric >= LS_INFINITY || !v || !lsa(e.adv)?.asbr) continue;
		let distance = v.cost;
		let hops = v.nextHops.map(hopKey);
		if (e.forward !== 0n) {
			const holding = [...local].filter(([p]) => {
				const [n, l] = p.split('/');
				const len = Number(l);
				const m = len === 0 ? 0n : ((1n << 32n) - 1n) ^ ((1n << BigInt(32 - len)) - 1n);
				return (e.forward & m) === (ip(n) & m);
			});
			if (!holding.length) continue;
			const [, best] = holding.sort((x, y) => Number(y[0].split('/')[1]) - Number(x[0].split('/')[1]))[0];
			distance = best[0].cost;
			// On the router's own network, the forwarding address is the next hop.
			const owner = db.routers.find((r) => r.links.some((l) => (l.kind === 'p2p' || l.kind === 'transit') && l.address === e.forward));
			hops = [...new Set(best.flatMap((o) => o.hops))].map((h) => {
				const [router, , out] = h.split('|');
				return router === '-' ? `${owner ? idText(owner.id) : '-'}|${idText(e.forward)}|${out}` : h;
			});
		}
		add(prefixText(e.network, e.length), { type: e.type === 1 ? 'E1' : 'E2', cost: e.type === 1 ? distance + e.metric : e.metric, distance: e.type === 1 ? 0 : distance, hops });
	}
	const rank = (o: Option) => [['intra', 'inter', 'E1', 'E2'].indexOf(o.type), o.cost, o.distance];
	const want = new Map<string, string>();
	for (const [prefix, list] of options) {
		const key = (o: Option) => rank(o).join(' ');
		const sorted = [...list].sort((a, b) => {
			const [x, y] = [rank(a), rank(b)];
			return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
		});
		const best = sorted.filter((o) => key(o) === key(sorted[0]));
		const o = best[0];
		want.set(prefix, `${o.type} ${o.cost} ${o.type === 'E2' ? o.distance : '-'} ${[...new Set(best.flatMap((b) => b.hops))].sort().join(' ')}`);
	}
	return want;
}

describe('routingTable: random cross-check', () => {
	it('agrees with a plain reading of 16.2 and 16.4 on every route', () => {
		const next = rng(5_2026);
		const seen = { inter: 0, interTie: 0, intraWins: 0, e1: 0, e2: 0, e2ByDistance: 0, forward: 0, unused: 0 };
		for (let i = 0; i < 1500; i++) {
			const { db, root } = randomArea(next);
			// Advertising routers other than the root, now and then the root itself.
			const others = db.routers.map((r) => r.id).filter((id) => id !== root);
			const pick = () => (others.length && next(8) ? others[next(others.length)] : root);
			for (const r of db.routers as RouterLsa[]) {
				if (next(2) === 0) r.abr = true;
				if (next(2) === 0) r.asbr = true;
			}
			// 198.51.100.0/27 holds the first links' subnets, so a forwarding address falls in two routes.
			const prefixes = ['198.51.100.64/27', '198.51.100.0/27', '203.0.113.16/28', '0.0.0.0/0'];
			db.summaries = Array.from({ length: next(7) }, () => sum(prefixes[next(prefixes.length)], idText(pick()), 1 + next(3), next(15) === 0 ? { age: MAX_AGE } : {}));
			// Metrics from a narrow range, so equal type 2 metrics with other distances come up.
			const externals = Array.from({ length: next(6) }, () =>
				ext([...prefixes, '192.0.2.128/26', '192.0.2.192/26'][next(prefixes.length + 2)], idText(pick()), next(2) ? 1 : 2, 1 + next(3), next(4) === 0 ? { forward: ip(`198.51.100.${4 * next(8) + 1}`) } : {}),
			);
			const t = routingTable(one(db, externals), root);
			const want = plainTable(db, externals, root);
			const context = JSON.stringify({ db, externals }, (_, v) => (typeof v === 'bigint' ? idText(v) : v));
			expect(t.error, context).toBeUndefined();
			expect(t.undecided, context).toEqual([]);
			const got = new Map(
				t.routes.map((r) => [prefixText(r.network, r.length), `${r.type} ${r.cost} ${r.type === 'E2' ? r.distance : '-'} ${[...new Set(r.nextHops.map(hopKey))].sort().join(' ')}`]),
			);
			expect(got, context).toEqual(want);
			for (const r of t.routes) {
				if (r.type === 'inter') seen.inter++;
				if (r.type === 'inter' && r.via.length > 1) seen.interTie++;
				if (r.type === 'intra' && r.offers.some((o) => o.type !== 'intra')) seen.intraWins++;
				if (r.type === 'E1') seen.e1++;
				if (r.type === 'E2') seen.e2++;
				if (r.type === 'E2' && r.offers.some((o) => o.type === 'E2' && o.cost === r.cost && o.distance! > r.distance!)) seen.e2ByDistance++;
				if (r.forward !== null) seen.forward++;
			}
			seen.unused += t.unused.length;
		}
		expect(seen.inter).toBeGreaterThan(300);
		expect(seen.interTie).toBeGreaterThan(10);
		expect(seen.intraWins).toBeGreaterThan(50);
		expect(seen.e1).toBeGreaterThan(200);
		expect(seen.e2).toBeGreaterThan(200);
		expect(seen.e2ByDistance).toBeGreaterThan(5);
		expect(seen.forward).toBeGreaterThan(30);
		expect(seen.unused).toBeGreaterThan(300);
	}, 30_000);
});
