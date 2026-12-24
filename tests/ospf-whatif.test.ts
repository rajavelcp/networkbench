import { describe, expect, it } from 'vitest';
import { COMPLEX_DATABASE, SIMPLE_DATABASE } from '../src/lib/ospf/examples';
import { parseDatabase } from '../src/lib/ospf/parse';
import { hopKey, idText, spf } from '../src/lib/ospf/spf';
import { type Change, applyChanges, changeLabel, compare, failures, sweep } from '../src/lib/ospf/whatif';
import { network, randomArea, rng, router, stub, transit, wire } from './fixtures/ospf-random';

const simple = parseDatabase(SIMPLE_DATABASE).areas[0].db;
const complex = parseDatabase(COMPLEX_DATABASE).areas[0].db;
const R = (n: number) => `r:192.0.2.${n}`;

const impactsOf = (db: typeof simple, root: string, changes: Change[]) => {
	const rootId = db.routers.find((r) => `r:${idText(r.id)}` === root)!.id;
	const after = applyChanges(db, changes);
	return compare(spf(db, rootId), spf(after, rootId), after).map((i) => `${i.prefix} ${i.kind} ${i.before.cost}>${i.after?.cost ?? '-'} ${i.after?.nextHops.length ?? 0}`);
};

describe('applyChanges', () => {
	it('takes a link away with its subnet from both ends', () => {
		const after = applyChanges(simple, [{ kind: 'link', a: R(1), b: R(2) }]);
		const [r1, r2] = after.routers;
		expect(r1.links.some((l) => l.kind === 'p2p' && l.neighbor === r2.id)).toBe(false);
		expect(r1.links.filter((l) => l.kind === 'stub').map((l) => idText((l as { network: bigint }).network))).toEqual(['198.51.100.4', '198.51.100.8', '192.0.2.1']);
		expect(r2.links.filter((l) => l.kind === 'stub').map((l) => idText((l as { network: bigint }).network))).toEqual(['192.0.2.2']);
		// The database it was given is left as it was.
		expect(simple.routers[0].links).toHaveLength(7);
	});

	it('takes a router away from its neighbors and its LANs', () => {
		const after = applyChanges(simple, [{ kind: 'router', id: R(4) }]);
		expect(after.routers.map((r) => idText(r.id))).toEqual(['192.0.2.1', '192.0.2.2', '192.0.2.3']);
		expect(after.networks[0].attached.map(idText)).toEqual(['192.0.2.2', '192.0.2.3']);
		expect(after.routers[0].links.some((l) => l.kind === 'stub' && idText(l.network) === '198.51.100.8')).toBe(false);
	});

	it('changes one end\'s cost, and its subnet\'s with it', () => {
		const after = applyChanges(simple, [{ kind: 'cost', from: R(1), to: R(2), metric: 40 }]);
		expect(after.routers[0].links.slice(0, 2).map((l) => l.metric)).toEqual([40, 40]);
		expect(after.routers[1].links[0].metric).toBe(10);
	});
});

describe('compare', () => {
	it('says what one link down does in the simple sample', () => {
		expect(impactsOf(simple, R(1), [{ kind: 'link', a: R(1), b: R(2) }])).toEqual([
			'192.0.2.2/32 cost-up 11>12 1',
			'192.0.2.4/32 fewer 12>12 1',
			'198.51.100.0/30 gone 10>- 0',
			'203.0.113.0/26 fewer 11>11 1',
			'203.0.113.128/25 fewer 12>12 1',
		]);
	});

	it('falls back to the direct link when both R2 and R3 are taken away', () => {
		expect(impactsOf(simple, R(1), [{ kind: 'router', id: R(2) }, { kind: 'router', id: R(3) }])).toEqual([
			'192.0.2.2/32 gone 11>- 0',
			'192.0.2.3/32 gone 11>- 0',
			'192.0.2.4/32 cost-up 12>31 1',
			'198.51.100.0/30 gone 10>- 0',
			'198.51.100.4/30 gone 10>- 0',
			'203.0.113.0/26 cost-up 11>31 1',
			'203.0.113.128/25 cost-up 12>31 1',
		]);
	});

	it('finds the border leaf cut off when spine 2 goes, as its link to spine 1 is one way', () => {
		expect(impactsOf(complex, R(21), [{ kind: 'router', id: R(12) }]).filter((i) => !i.includes(' gone '))).toEqual([
			'192.0.2.23/32 unreachable 65546>- 0',
			'198.51.100.8/31 unreachable 65555>- 0',
			'203.0.113.23/32 unreachable 65546>- 0',
		]);
	});

	it('moves the next hop when a LAN reached directly is then reached through another router', () => {
		// R1 is on the LAN at 4 and reaches it through R2 at 3 + 1 too. R3 on the LAN is reached
		// through R1's own interface only (the reading in spf.ts), then through R2 once R1's link
		// to the LAN goes: the same cost, another next hop.
		const r1 = router('192.0.2.1', [transit('10.0.1.2', '10.0.1.1', 4)]);
		const r2 = router('192.0.2.2', [transit('10.0.1.2', '10.0.1.2', 1)]);
		const r3 = router('192.0.2.3', [transit('10.0.1.2', '10.0.1.3', 1), stub('203.0.113.0/24', 1)]);
		wire(r1, r2, '198.51.100.0', 3);
		const db = { routers: [r1, r2, r3], networks: [network('10.0.1.2', '192.0.2.2', 24, ['192.0.2.1', '192.0.2.2', '192.0.2.3'])] };
		const after = applyChanges(db, [{ kind: 'link', a: R(1), b: 'n:10.0.1.2' }]);
		const moved = compare(spf(db, r1.id), spf(after, r1.id), after).find((i) => i.prefix === '203.0.113.0/24')!;
		expect(moved.kind).toBe('moved');
		expect(moved.before.nextHops.map(hopKey)).toEqual(['192.0.2.3|10.0.1.3|10.0.1.1']);
		expect(moved.after!.nextHops.map(hopKey)).toEqual(['192.0.2.2|198.51.100.2|198.51.100.1']);
		expect(moved.after!.cost).toBe(moved.before.cost);
	});

	it('lowers a cost and gains an equal-cost path', () => {
		// R1's own link to R4 at 11 reaches R4 at 11, level with the two paths over the LAN.
		expect(impactsOf(simple, R(1), [{ kind: 'cost', from: R(1), to: R(4), metric: 11 }])).toEqual([
			'192.0.2.4/32 more 12>12 3',
			'198.51.100.8/30 cost-down 30>11 1',
			'203.0.113.128/25 more 12>12 3',
		]);
	});
});

describe('sweep', () => {
	it('ranks the complex sample\'s single failures from leaf 1', () => {
		const s = sweep(complex, complex.routers[0].id);
		expect(s.incomplete).toBe(false);
		// unreachable, cost up, fewer paths, gone. Spine 2 and its link to the border leaf each cut
		// the leaf off, as the leaf's link to spine 1 is listed by the leaf only.
		expect(s.rows.map((r) => `${changeLabel(r.change, complex)}: ${r.unreachable} ${r.costUp} ${r.fewer} ${r.gone}`)).toEqual([
			'the link between 192.0.2.12 and 192.0.2.23: 3 0 0 1',
			'router 192.0.2.12: 3 0 0 4',
			'the link between 192.0.2.11 and 192.0.2.21: 0 5 0 1',
			'the link between 192.0.2.12 and 192.0.2.21: 0 5 0 1',
			'the link between 192.0.2.11 and 192.0.2.22: 0 3 0 1',
			'router 192.0.2.11: 0 3 0 4',
		]);
		// Leaf 2's link to spine 2, and leaf 2 and the border leaf themselves (their own routes only).
		expect(s.unchanged).toBe(3);
	});

	it('lists every link and router but the root', () => {
		expect(failures(simple, simple.routers[0].id).map((c) => changeLabel(c, simple))).toEqual([
			'the link between 192.0.2.1 and 192.0.2.2',
			'the link between 192.0.2.1 and 192.0.2.3',
			'the link between 192.0.2.1 and 192.0.2.4',
			'192.0.2.2’s link to the LAN 203.0.113.0/26',
			'192.0.2.3’s link to the LAN 203.0.113.0/26',
			'192.0.2.4’s link to the LAN 203.0.113.0/26',
			'router 192.0.2.2',
			'router 192.0.2.3',
			'router 192.0.2.4',
		]);
		// The backup link and R4 itself change nothing but their own routes.
		const s = sweep(simple, simple.routers[0].id);
		expect(s.rows.map((r) => `${changeLabel(r.change, simple)}: ${r.unreachable} ${r.costUp} ${r.fewer} ${r.gone}`)).toEqual([
			'192.0.2.4’s link to the LAN 203.0.113.0/26: 0 2 0 0',
			'the link between 192.0.2.1 and 192.0.2.2: 0 1 3 1',
			'the link between 192.0.2.1 and 192.0.2.3: 0 1 3 1',
			'192.0.2.2’s link to the LAN 203.0.113.0/26: 0 0 3 0',
			'192.0.2.3’s link to the LAN 203.0.113.0/26: 0 0 3 0',
			'router 192.0.2.2: 0 0 3 2',
			'router 192.0.2.3: 0 0 3 2',
		]);
		expect(s.unchanged).toBe(2);
	});
});

// --- Random check: a failure changes a route exactly as its shortest paths say it must.

describe('compare: random check against the shortest paths', () => {
	it('changes a route only as far as its shortest paths use the failure', () => {
		const next = rng(31);
		const seen = { none: 0, some: 0, all: 0 };
		for (let i = 0; i < 800; i++) {
			const area = randomArea(next);
			const before = spf(area.db, area.root);
			if (before.error || before.limits.length) continue;
			const reached = new Map(before.tree.map((t) => [t.key, t]));
			const mixed = before.tree.some((t) => t.key.startsWith('n:') && t.parents.includes(before.root) && t.parents.length > 1);
			for (const change of failures(area.db, area.root)) {
				const afterDb = applyChanges(area.db, [change]);
				const impacts = new Map(compare(before, spf(afterDb, area.root), afterDb).map((x) => [x.prefix, x]));
				// Whether a step of a shortest path, from one vertex to the next, stays clear of the
				// failure.
				const clear = (from: string, to: string) =>
					change.kind === 'router'
						? from !== change.id && to !== change.id
						: change.kind === 'link'
							? !([from, to].includes(change.a) && [from, to].includes(change.b))
							: true;
				// Some shortest path to the vertex is clear, or every one is.
				const some = (key: string): boolean => key === before.root || reached.get(key)!.parents.some((p) => clear(p, key) && some(p));
				const every = (key: string): boolean => key === before.root || reached.get(key)!.parents.every((p) => clear(p, key) && every(p));
				for (const r of before.routes) {
					const prefix = `${idText(r.network)}/${r.length}`;
					const impact = impacts.get(prefix);
					const context = `${prefix} after ${changeLabel(change, area.db)} in ${JSON.stringify(area.db, (_, v) => (typeof v === 'bigint' ? idText(v) : v))}`;
					expect(impact?.kind, context).not.toBe('cost-down');
					if (impact?.kind === 'gone') continue;
					// A failed link's own subnet: the router it was reached from no longer advertises it.
					const stillAdvertised = (end: string) =>
						!end.startsWith('r:') ||
						afterDb.routers.some((x) => `r:${idText(x.id)}` === end && x.links.some((l) => l.kind === 'stub' && `${idText(l.network)}/${l.length}` === prefix));
					if (!r.from.every(stillAdvertised)) continue;
					const ends = r.from.filter((e) => !(change.kind === 'router' && e === change.id));
					if (ends.length === r.from.length && r.from.every(every)) {
						seen.none++;
						expect(impact, context).toBeUndefined();
					} else if (!ends.some(some)) {
						seen.all++;
						expect(['cost-up', 'unreachable'], context).toContain(impact?.kind);
					} else {
						seen.some++;
						if (!impact) continue;
						expect(impact.after!.cost, context).toBe(r.cost);
						// A LAN the root reaches both directly and through another router: by the reading in
						// spf.ts, the routers on it are reached through the root's own interface only, so a
						// path through the other router can bring its next hop in once the direct one goes.
						if (mixed) {
							expect(['fewer', 'moved'], context).toContain(impact.kind);
							continue;
						}
						expect(impact.kind, context).toBe('fewer');
						const was = new Set(r.nextHops.map(hopKey));
						expect(impact.after!.nextHops.every((h) => was.has(hopKey(h))), context).toBe(true);
					}
				}
			}
		}
		expect(seen.none).toBeGreaterThan(1000);
		expect(seen.all).toBeGreaterThan(300);
		expect(seen.some).toBeGreaterThan(50);
	}, 30_000);
});
