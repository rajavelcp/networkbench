import { describe, expect, it } from 'vitest';
import { AREAS_DATABASE, COMPLEX_DATABASE, OSPF_SAMPLES, SIMPLE_DATABASE } from '../src/lib/ospf/examples';
import { parseDatabase } from '../src/lib/ospf/parse';
import { FAN, type GraphLayout, LANE, NODE, explain, sweepView } from '../src/lib/ospf/view';
import { idText } from '../src/lib/ospf/spf';
import type { AreaLsas } from '../src/lib/ospf/table';
import { type Adapter, type Change, V2, sweep, sweepTable } from '../src/lib/ospf/whatif';
import { V3 } from '../src/lib/ospf/whatif3';
import { explainAny, parseAny } from '../src/lib/ospf/versions';
import { lsdbOf } from '../src/lib/ospf/view';

// Every router of every sample as the root, as pasted and with each single failure: the drawings
// the tests below check. The OSPFv3 sample is read as OSPFv3.
function* everyDrawing() {
	for (const sample of OSPF_SAMPLES) {
		const p = parseAny(sample.config);
		const adapter = (p.version === 3 ? V3 : V2) as Adapter<AreaLsas>;
		const db = p.parsed.areas[0].db as AreaLsas;
		for (const r of adapter.routers(db)) {
			const root = idText(r.id);
			yield { name: `${sample.id} from ${root}`, g: explainAny(p, { root }).graph! };
			for (const c of adapter.failures(db, r.id)) yield { name: `${sample.id} from ${root} without ${JSON.stringify(c)}`, g: explainAny(p, { root, changes: [c] }).graph! };
		}
	}
}

// A database of point-to-point links, each [router, router, cost, cost back], for the shapes the
// samples do not have.
type Link = [number, number, number, number];
function linksDatabase(links: Link[]) {
	const ids = [...new Set(links.flatMap(([a, b]) => [a, b]))].sort((a, b) => a - b);
	const lsa = (id: number) => {
		const ends = links.flatMap(([a, b, there, back], i) => (a === id ? [{ to: b, cost: there, i, host: 1 }] : b === id ? [{ to: a, cost: back, i, host: 2 }] : []));
		return [
			'  LS age: 5',
			'  Options: (No TOS-capability, DC)',
			'  LS Type: Router Links',
			`  Link State ID: 192.0.2.${id}`,
			`  Advertising Router: 192.0.2.${id}`,
			'  LS Seq Number: 80000002',
			`  Number of Links: ${ends.length}`,
			...ends.flatMap(({ to, cost, i, host }) => [
				'',
				'    Link connected to: another Router (point-to-point)',
				`     (Link ID) Neighboring Router ID: 192.0.2.${to}`,
				`     (Link Data) Router Interface address: 172.16.${i}.${host}`,
				'      Number of MTID metrics: 0',
				`       TOS 0 Metrics: ${cost}`,
			]),
		].join('\n');
	};
	return `R1#show ip ospf database router\n\n            OSPF Router with ID (192.0.2.1) (Process ID 1)\n\n                Router Link States (Area 0)\n\n${ids.map(lsa).join('\n\n')}\n`;
}
const drawn = (links: Link[]) => explain(parseDatabase(linksDatabase(links))).graph!;
const MOST = 65535;
const spokes = (hub: number, first: number, count: number, cost = MOST) => Array.from({ length: count }, (_, i): Link => [hub, first + i, cost, cost]);
// Every router linked to every other.
const mesh = (count: number, cost = MOST) => Array.from({ length: count - 1 }, (_, i) => spokes(i + 1, i + 2, count - i - 1, cost)).flat();
const SHAPES: Record<string, Link[]> = {
	'long links from one router': [[1, 2, 10, MOST], [2, 3, 10, MOST], [3, 4, 10, MOST], [4, 5, 10, MOST], [1, 3, MOST, MOST], [1, 4, MOST, MOST], [1, 5, MOST, MOST], [2, 4, MOST, MOST], [2, 5, MOST, MOST]],
	'long links to two routers in one column': [[1, 2, 10, MOST], [2, 3, 10, MOST], [2, 4, 10, MOST], [1, 3, MOST, MOST], [1, 4, MOST, MOST]],
	'a hub with 60 neighbors': spokes(1, 2, 60),
	'a hub with 60 neighbors, from one of them': [[1, 2, 10, 10], ...spokes(2, 3, 60)],
	'two hubs with the same 20 neighbors': [...spokes(1, 2, 20, 10), ...spokes(30, 2, 20)],
	'20 leaves with four spines, from a leaf': [30, 31, 32, 33].flatMap((spine) => spokes(spine, 1, 20)),
	'a full mesh of 6': mesh(6),
	'a full mesh of 8 at cost 10': mesh(8, 10),
	'a full mesh of 15': mesh(15),
};

// Each cost as drawn: 12px mono, 7.2px a character, centred on its point.
const costsOf = (g: GraphLayout) => g.edges.flatMap((e) => e.labels.flatMap((l, k) => (l ? [{ ...l, half: (String(e.costs[k]).length * NODE.char) / 2 }] : [])));
function touching(g: GraphLayout) {
	const costs = costsOf(g);
	return costs.flatMap((p, i) => costs.slice(i + 1).filter((q) => Math.abs(p.x - q.x) < p.half + q.half + 2 && Math.abs(p.y - q.y) < 12).map((q) => JSON.stringify([p, q])));
}
const underBox = (g: GraphLayout) => costsOf(g).filter((p) => g.nodes.some((n) => p.x + p.half > n.x && p.x - p.half < n.x + g.nodeWidth && p.y + 5 > n.y && p.y - 5 < n.y + NODE.height));
// The links that run through a box other than their own two.
const throughBox = (g: GraphLayout) =>
	g.edges.filter((e) => {
		for (let s = 0; s + 3 < e.curve.length; s += 3) {
			const [p0, c1, c2, p3] = e.curve.slice(s, s + 4);
			for (let i = 1; i < 40; i++) {
				const t = i / 40;
				const u = 1 - t;
				const x = u ** 3 * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t ** 3 * p3.x;
				const y = u ** 3 * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t ** 3 * p3.y;
				if (g.nodes.some((n) => n.key !== e.from && n.key !== e.to && x > n.x && x < n.x + g.nodeWidth && y > n.y && y < n.y + NODE.height)) return true;
			}
		}
		return false;
	});

const hops = (v: ReturnType<typeof explain>, prefix: string) =>
	v.routes.find((r) => r.prefix === prefix)!.hops.map((h) => [h.nextHop, h.router, h.out].join(' '));

describe('explain: the simple sample', () => {
	const parsed = parseDatabase(SIMPLE_DATABASE);
	const v = explain(parsed);

	it('reads all of it and calculates from the router it was taken on', () => {
		expect(v.problems).toEqual([]);
		expect(v.notReadNotes).toEqual([]);
		expect(v.root).toBe('192.0.2.1');
		expect(v.routers.map((r) => r.label)).toEqual(['192.0.2.1 (this router)', '192.0.2.2', '192.0.2.3', '192.0.2.4']);
		expect(v.headline!.text).toBe('From 192.0.2.1, the router the output was taken on: 9 routes in area 0, 3 with equal-cost paths.');
		expect(v.messages).toEqual([]);
	});

	it('reaches R4 through R2 and R3 at 12, and says the direct link loses', () => {
		expect(v.routes.find((r) => r.prefix === '203.0.113.128/25')!.cost).toBe(12);
		expect(hops(v, '203.0.113.128/25')).toEqual(['198.51.100.2 192.0.2.2 198.51.100.1', '198.51.100.6 192.0.2.3 198.51.100.5']);
		expect(v.routes.find((r) => r.prefix === '203.0.113.0/26')!.lost).toEqual(['Also reached through 192.0.2.4, at 12: 1 more.']);
		expect(v.routes.find((r) => r.prefix === '198.51.100.8/30')!.lost).toEqual(['Also advertised by 192.0.2.4, at 41: 11 more.']);
		expect(hops(v, '192.0.2.1/32')).toEqual(['connected  ']);
	});

	it('writes out each path to a chosen route and marks them in the drawing', () => {
		const chosen = explain(parsed, { selected: '203.0.113.128/25' });
		expect(chosen.paths).toEqual([
			'From 192.0.2.1: 10 to 192.0.2.2, then 1 to the network 203.0.113.0/26, then 0 to 192.0.2.4, then 1 to 203.0.113.128/25; 12 in all.',
			'From 192.0.2.1: 10 to 192.0.2.3, then 1 to the network 203.0.113.0/26, then 0 to 192.0.2.4, then 1 to 203.0.113.128/25; 12 in all.',
		]);
		expect(chosen.graph!.nodes.filter((n) => n.onPath).map((n) => n.label)).toEqual(['192.0.2.1', '192.0.2.2', '192.0.2.3', '203.0.113.0/26', '192.0.2.4']);
		const direct = chosen.graph!.edges.find((e) => e.from === 'r:192.0.2.1' && e.to === 'r:192.0.2.4')!;
		expect(direct).toMatchObject({ tree: false, onPath: false, oneWay: false, costs: [30, 30] });
		// A transit network's own route ends at the network.
		expect(explain(parsed, { selected: '203.0.113.0/26' }).paths[0]).toBe('From 192.0.2.1: 10 to 192.0.2.2, then 1 to the network 203.0.113.0/26; 11 in all.');
		expect(explain(parsed, { selected: '192.0.2.1/32' }).paths).toEqual(['From 192.0.2.1: 1 to 192.0.2.1/32; 1 in all.']);
		expect(explain(parsed, { selected: '192.0.2.99/32' }).selected).toBeNull();
	});

	it('lays the area out in columns by links from the root', () => {
		expect(v.graph!.nodes.map((n) => [n.label, (n.x - NODE.margin) / (NODE.width + NODE.columnGap), n.sub])).toEqual([
			['192.0.2.1', 0, 'root'],
			['192.0.2.2', 1, 'cost 10'],
			['192.0.2.3', 1, 'cost 10'],
			['203.0.113.0/26', 2, 'cost 11'],
			['192.0.2.4', 3, 'cost 11'],
		]);
	});

	it('runs its tries', () => {
		const [fromR4, onePath] = OSPF_SAMPLES[0].tries;
		const r4 = explain(parsed, { root: fromR4.root });
		// R4 reaches R1 across the LAN and through R2 or R3 (1 + 0 + 10), not over its own link (30).
		expect(r4.headline!.text).toBe('From 192.0.2.4: 9 routes in area 0, 1 with equal-cost paths.');
		expect(hops(r4, '192.0.2.1/32')).toEqual(['203.0.113.2 192.0.2.2 203.0.113.4', '203.0.113.3 192.0.2.3 203.0.113.4']);
		expect(r4.routes.find((r) => r.prefix === '192.0.2.1/32')!.cost).toBe(12);
		expect(r4.routes.find((r) => r.prefix === '198.51.100.8/30')!.lost).toEqual(['Also advertised by 192.0.2.1, at 41: 11 more.']);
		const one = explain(parsed, { maximumPaths: onePath.maximumPaths });
		expect(one.routes.find((r) => r.prefix === '203.0.113.128/25')!.limited).toBe(
			'2 equal-cost paths, and maximum-paths is 1: the router installs 1, and Cisco does not document which.',
		);
		expect(one.routes.filter((r) => r.limited).map((r) => r.prefix)).toEqual(['192.0.2.4/32', '203.0.113.0/26', '203.0.113.128/25']);
		expect(explain(parsed).routes.some((r) => r.limited)).toBe(false);
	});
});

describe('explain: the complex sample', () => {
	const parsed = parseDatabase(COMPLEX_DATABASE);
	const v = explain(parsed);

	it('says spine 2 is a stub router and the border leaf\'s link to spine 1 is one way', () => {
		expect(v.notReadNotes).toEqual([]);
		expect(v.headline!.text).toBe('From 192.0.2.21, the router the output was taken on: 14 routes in area 0.');
		expect(v.messages).toEqual([
			{
				text: 'Router 192.0.2.12 advertises every link to other routers at 65535, as a stub router does (max-metric router-lsa, RFC 6987). Paths through it are used only when there is no other way.',
			},
			{ tone: 'warn', text: 'Router 192.0.2.23 lists a point-to-point link to 192.0.2.11, which lists none back, so the link is not used.' },
		]);
		expect(v.graph!.edges.find((e) => e.oneWay)).toMatchObject({ from: 'r:192.0.2.11', to: 'r:192.0.2.23', costs: [null, 10] });
	});

	it('reaches leaf 2 through spine 1 only, and the border leaf through spine 2 only', () => {
		expect(hops(v, '203.0.113.22/32')).toEqual(['198.51.100.1 192.0.2.11 198.51.100.0']);
		expect(hops(v, '203.0.113.23/32')).toEqual(['198.51.100.3 192.0.2.12 198.51.100.2']);
		expect(explain(parsed, { selected: '203.0.113.23/32' }).paths).toEqual([
			'From 192.0.2.21: 10 to 192.0.2.12, then 65535 to 192.0.2.23, then 1 to 203.0.113.23/32; 65546 in all.',
		]);
	});

	it('runs its tries', () => {
		const [spine1, border] = OSPF_SAMPLES[1].tries;
		const s1 = explain(parsed, { root: spine1.root });
		// Spine 1 reaches spine 2 through either leaf, at 20.
		expect(s1.headline!.text).toBe('From 192.0.2.11: 14 routes in area 0, 5 with equal-cost paths.');
		// Spine 1 lists no link to the border leaf, so reaches it through a leaf and spine 2.
		expect(s1.routes.find((r) => r.prefix === '203.0.113.23/32')!.cost).toBe(10 + 10 + 65535 + 1);
		const b = explain(parsed, { root: border.root });
		expect(b.routes.find((r) => r.prefix === '203.0.113.21/32')!.cost).toBe(10 + 65535 + 1);
		expect(b.messages.map((m) => m.text)).toContain('Router 192.0.2.23 lists a point-to-point link to 192.0.2.11, which lists none back, so the link is not used.');
	});
});

describe('explain: the areas sample', () => {
	const parsed = parseDatabase(AREAS_DATABASE);
	const v = explain(parsed);
	const row = (view: ReturnType<typeof explain>, prefix: string) => view.routes.find((r) => r.prefix === prefix)!;

	it('reads every LSA', () => {
		expect([parsed.problems, parsed.limits, parsed.notes]).toEqual([[], [], []]);
		expect(parsed.areas.map((a) => a.name)).toEqual(['0', '1']);
	});

	it('counts the routes of the area border router by where they come from', () => {
		expect(v.headline!.text).toBe(
			'From 192.0.2.2, the router the output was taken on: 13 routes (6 in area 0, 2 in area 1, 2 inter-area and 3 external), 4 with equal-cost paths.',
		);
		expect(v.messages.map((m) => m.text)).toEqual([
			'Router 192.0.2.2 is an area border router: area ranges configured on it are not in the database, and it ignores a summary that falls in one of its own active ranges.',
		]);
		expect(v.routes.map((r) => `${r.code} ${r.prefix} ${r.cost}`)).toEqual([
			'O 192.0.2.1/32 11',
			'O 192.0.2.2/32 1',
			'O 192.0.2.3/32 21',
			'O 198.51.100.0/31 10',
			'O 198.51.100.2/31 20',
			'O 198.51.100.4/31 20',
			'O 192.0.2.4/32 6',
			'O 198.51.100.8/31 5',
			'O IA 198.51.100.128/26 30',
			'O IA 198.51.100.192/26 32',
			'O E1 203.0.113.128/25 45',
			'O E2 0.0.0.0/0 1',
			'O N2 203.0.113.0/25 20',
		]);
		// Its own summaries into area 1 are not listed as unused.
		expect(v.unused).toEqual([]);
	});

	it('explains each kind of route', () => {
		expect(row(v, '192.0.2.4/32').lost).toEqual(['In area 1.']);
		expect(row(v, '203.0.113.128/25').costNote).toBe('25 to the ASBR, then 20');
		expect(row(v, '0.0.0.0/0').costNote).toBe('type 2; 10 to the ASBR');
		// The type 7 LSA in the NSSA, at its forwarding address.
		expect(row(v, '203.0.113.0/25').costNote).toBe('type 2; 6 to the forwarding address 192.0.2.4');
		expect(hops(v, '203.0.113.0/25')).toEqual(['198.51.100.9 192.0.2.4 198.51.100.8']);
		expect(explain(parsed, { selected: '203.0.113.128/25' }).paths).toEqual([
			'From 192.0.2.2: 20 to 192.0.2.3, then 5 to the ASBR 192.0.2.9, then 20 out of the AS to 203.0.113.128/25; 45 in all.',
			'From 192.0.2.2: 10 to 192.0.2.1, then 10 to 192.0.2.3, then 5 to the ASBR 192.0.2.9, then 20 out of the AS to 203.0.113.128/25; 45 in all.',
		]);
		expect(explain(parsed, { selected: '198.51.100.192/26' }).paths[0]).toBe(
			'From 192.0.2.2: 20 to 192.0.2.3, then 12 to 198.51.100.192/26 in its summary; 32 in all.',
		);
		expect(explain(parsed, { selected: '203.0.113.0/25' }).paths).toEqual([
			'The paths to 203.0.113.0/25 leave the area drawn: they go through another area.',
		]);
		expect(explain(parsed, { area: '1', selected: '203.0.113.0/25' }).paths).toEqual([
			'From 192.0.2.2: 5 to 192.0.2.4, then 1 to the forwarding address 192.0.2.4, then out of the AS to 203.0.113.0/25 at type 2 metric 20; 6 to the forwarding address.',
		]);
	});

	it('runs its tries', () => {
		const [r1, r4] = OSPF_SAMPLES[2].tries;
		const one = explain(parsed, { root: r1.root });
		expect(one.headline!.text).toBe('From 192.0.2.1: 12 routes (6 in area 0, 4 inter-area and 2 external), 1 with equal-cost paths.');
		// The type 5 LSA the border router translated from the NSSA, through its forwarding address.
		expect(row(one, '203.0.113.0/25')).toMatchObject({ code: 'O E2', costNote: 'type 2; 16 to the forwarding address 192.0.2.4' });
		expect(explain(parsed, { root: r1.root, selected: '203.0.113.0/25' }).paths).toEqual([
			'From 192.0.2.1: 10 to 192.0.2.2, then 6 to the forwarding address 192.0.2.4, then out of the AS to 203.0.113.0/25 at type 2 metric 20; 16 to the forwarding address.',
		]);
		const four = explain(parsed, { area: r4.area, root: r4.root });
		expect(four.headline!.text).toBe('From 192.0.2.4: 9 routes (2 in area 1 and 7 inter-area).');
		expect(four.unused).toHaveLength(3);
		expect(four.unused[0]).toBe('External route 0.0.0.0/0 from 192.0.2.1: not used, as area 1 is an NSSA, which holds no type 5 LSAs.');
	});

	it('follows a failure into the other areas’ routes', () => {
		const w = explain(parsed, { changes: [{ kind: 'router', id: 'r:192.0.2.3' }] }).whatIf!;
		const after = (prefix: string) => w.impacts.find((i) => i.prefix === prefix);
		// Without the border router to area 2, its summaries and the ASBR behind it go.
		expect(after('198.51.100.128/26')?.kind).toBe('unreachable');
		expect(after('203.0.113.128/25')?.kind).toBe('unreachable');
		expect(after('0.0.0.0/0')).toBeUndefined();
		const s = sweepTable(lsdbOf(parsed), parsed.areas[0].id, parsed.routerId!);
		expect(s.rows.length).toBeGreaterThan(0);
	});
});

describe('explain: problems and areas', () => {
	it('passes on the parser\'s problems and notes', () => {
		expect(explain(parseDatabase('Link ID         ADV Router      Age\n')).problems).toEqual([
			'This is the summary table, without the links. Paste "show ip ospf database router" and "show ip ospf database network" (on NX-OS, with "detail").',
		]);
		expect(explain(parseDatabase('nothing here')).problems).toEqual(['No router LSAs were found. Paste "show ip ospf database router" and "show ip ospf database network".']);
	});

	it('offers each area and calculates in the one chosen', () => {
		const two = `${SIMPLE_DATABASE}\n${SIMPLE_DATABASE.replaceAll('(Area 0)', '(Area 1)').replace('R1#show ip ospf database router', '')}`;
		const parsed = parseDatabase(two);
		const v = explain(parsed, { area: '1' });
		expect(v.areas).toEqual([
			{ value: '0', label: 'Area 0' },
			{ value: '1', label: 'Area 1' },
		]);
		expect(v.area).toBe('1');
		expect(v.headline!.text).toMatch(/in area 1, /);
	});
});

describe('explain: the drawing', () => {
	it('draws no link through a box other than its own two, from every router of both samples, with and without each failure', () => {
		for (const { name, g } of everyDrawing()) expect(throughBox(g).map((e) => `${e.from} to ${e.to}`), name).toEqual([]);
	});

	it('arches a link that skips a column above the boxes', () => {
		const g = explain(parseDatabase(SIMPLE_DATABASE)).graph!;
		const backup = g.edges.find((e) => e.from === 'r:192.0.2.1' && e.to === 'r:192.0.2.4')!;
		const boxes = Math.min(...g.nodes.map((n) => n.y));
		expect(boxes).toBeGreaterThanOrEqual(NODE.margin + LANE);
		expect(Math.min(...backup.curve.map((p) => p.y))).toBeLessThan(boxes);
		expect(backup.labels.every((l) => l && l.y < boxes - 6)).toBe(true);
	});

	it.each(Object.entries(SHAPES))('keeps lines out of other boxes, and costs clear of boxes and each other: %s', (_, links) => {
		const g = drawn(links);
		expect(throughBox(g)).toEqual([]);
		expect(underBox(g)).toEqual([]);
		expect(touching(g)).toEqual([]);
	});

	it('gives long links from one router a lane each', () => {
		const g = drawn(SHAPES['long links from one router']);
		const long = g.edges.filter((e) => e.labels[0]!.y < Math.min(...g.nodes.map((n) => n.y)));
		expect(long).toHaveLength(5);
		expect(new Set(long.map((e) => e.labels[0]!.y)).size).toBe(5);
	});

	it('draws a hub past FAN neighbors as one line with branches, each with both costs on its neighbor’s row', () => {
		const starts = (count: number) => new Set(drawn(spokes(1, 2, count)).edges.map((e) => e.curve[0].y)).size;
		expect(starts(FAN)).toBe(FAN);
		expect(starts(FAN + 1)).toBe(1);
		const g = drawn(spokes(1, 2, 60));
		for (const e of g.edges) {
			const box = g.nodes.find((n) => n.key === e.to)!;
			for (const l of e.labels) expect(l!.y > box.y && l!.y < box.y + NODE.height).toBe(true);
		}
	});

	it('puts each cost between the routers of a full mesh beside its own box', () => {
		const g = drawn(mesh(8));
		const column = g.nodes.find((n) => !n.root)!.x;
		const inner = g.edges.filter((e) => e.from !== 'r:192.0.2.1' && e.to !== 'r:192.0.2.1');
		expect(inner).toHaveLength(21);
		for (const e of inner)
			for (const [k, key] of [e.from, e.to].entries()) {
				const box = g.nodes.find((n) => n.key === key)!;
				expect(box.x).toBe(column);
				expect(e.labels[k]!.y > box.y && e.labels[k]!.y < box.y + NODE.height).toBe(true);
			}
	});

	it('moves no box of a full mesh when a link or router is taken away', () => {
		const parsed = parseDatabase(linksDatabase(mesh(6)));
		const places = (changes: Change[]) => explain(parsed, { changes }).graph!.nodes.map((n) => [n.key, n.x, n.y]);
		for (const c of V2.failures(parsed.areas[0].db, parsed.routerId!)) expect(places([c]), JSON.stringify(c)).toEqual(places([]));
	});

	it('keeps lines and costs out of boxes, and costs apart, in 400 random areas', () => {
		let seed = 7;
		const below = (n: number) => {
			seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
			return (seed >>> 16) % n;
		};
		const cost = () => [1, 10, 100, 1000, MOST][below(5)];
		let long = 0;
		for (let n = 0; n < 400; n++) {
			const count = 4 + below(11);
			const links: Link[] = [];
			for (let i = 2; i <= count; i++) links.push([1 + below(i - 1), i, cost(), cost()]);
			// Every fourth area is dense, with two more links for each router.
			for (let i = n % 4 ? below(count) : count * 2; i > 0; i--) {
				const [a, b] = [1 + below(count), 1 + below(count)];
				if (a < b && !links.some(([p, q]) => p === a && q === b)) links.push([a, b, cost(), cost()]);
			}
			const g = drawn(links);
			long += g.edges.filter((e) => e.labels[0]!.y < Math.min(...g.nodes.map((box) => box.y))).length;
			expect(throughBox(g), JSON.stringify(links)).toEqual([]);
			expect(underBox(g), JSON.stringify(links)).toEqual([]);
			expect(touching(g), JSON.stringify(links)).toEqual([]);
		}
		expect(long).toBeGreaterThan(50);
	});
});

describe('explain: cost labels', () => {
	it('keeps every pair of costs apart, from every router of both samples, with and without each failure', () => {
		for (const { name, g } of everyDrawing()) expect(touching(g), name).toEqual([]);
	});

	it('keeps the two costs of a link apart when both are 65535', () => {
		const g = explain(parseDatabase(COMPLEX_DATABASE.replace(/(TOS 0 Metrics: )\d+/g, '$165535'))).graph!;
		const pairs = g.edges.filter((e) => e.labels[0] && e.labels[1] && g.nodes.find((n) => n.key === e.from)!.x !== g.nodes.find((n) => n.key === e.to)!.x);
		expect(pairs.length).toBeGreaterThan(0);
		for (const { labels: [p, q] } of pairs) expect(Math.abs(p!.x - q!.x) >= 5 * NODE.char + 2 || Math.abs(p!.y - q!.y) >= 12).toBe(true);
	});
});

describe('explain: what if', () => {
	const parsed = parseDatabase(SIMPLE_DATABASE);
	const link: Change = { kind: 'link', a: 'r:192.0.2.1', b: 'r:192.0.2.2' };

	it('offers every single failure and every link end’s cost, and nothing changed at first', () => {
		const w = explain(parsed).whatIf!;
		expect(w.fail.map((c) => c.label)).toEqual([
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
		expect(w.costs.map((c) => c.label)).toContain('192.0.2.4 toward the LAN 203.0.113.0/26 (now 1)');
		expect(w.changes).toEqual([]);
		expect(w.summary).toBeNull();
	});

	it('takes the link between R1 and R2 away: says what moves, and draws the link taken away', () => {
		const v = explain(parsed, { changes: [link] });
		const w = v.whatIf!;
		expect(w.changes.map((c) => c.label)).toEqual(['the link between 192.0.2.1 and 192.0.2.2']);
		expect(w.fail.map((c) => c.label)).not.toContain('the link between 192.0.2.1 and 192.0.2.2');
		expect(w.summary).toBe(
			'With the link between 192.0.2.1 and 192.0.2.2 down, 5 routes change: 1 cost more, 3 with fewer equal-cost paths and 1 no longer advertised.',
		);
		expect(w.impacts.map((i) => [i.prefix, i.what, i.before, i.after])).toEqual([
			['192.0.2.2/32', 'cost more', '11 via 192.0.2.2', '12 via 192.0.2.3'],
			['192.0.2.4/32', 'fewer paths', '12 via 192.0.2.2 and 192.0.2.3', '12 via 192.0.2.3'],
			['203.0.113.0/26', 'fewer paths', '11 via 192.0.2.2 and 192.0.2.3', '11 via 192.0.2.3'],
			['203.0.113.128/25', 'fewer paths', '12 via 192.0.2.2 and 192.0.2.3', '12 via 192.0.2.3'],
			['198.51.100.0/30', 'not advertised', '10, connected', 'no longer advertised'],
		]);
		expect(v.graph!.edges.filter((e) => e.removed).map((e) => `${e.from} ${e.to}`)).toEqual(['r:192.0.2.1 r:192.0.2.2']);
		expect(v.graph!.edges.find((e) => e.removed)!.oneWay).toBe(false);
		expect(hops(v, '203.0.113.128/25')).toEqual(['198.51.100.6 192.0.2.3 198.51.100.5']);
	});

	it('takes a router away: keeps it in the drawing, marked, and in the routers list', () => {
		const v = explain(parsed, { changes: [{ kind: 'router', id: 'r:192.0.2.2' }] });
		expect(v.graph!.nodes.filter((n) => n.removed).map((n) => [n.label, n.sub])).toEqual([['192.0.2.2', 'taken away']]);
		expect(v.graph!.edges.filter((e) => e.removed)).toHaveLength(2);
		expect(v.routerRows.find((r) => r.id === '192.0.2.2')!.flags).toEqual(['taken away']);
		expect(v.whatIf!.summary).toBe('With router 192.0.2.2 down, 5 routes change: 3 with fewer equal-cost paths and 2 no longer advertised.');
	});

	it('never takes the calculating router away', () => {
		const v = explain(parsed, { changes: [{ kind: 'router', id: 'r:192.0.2.1' }] });
		expect(v.whatIf!.changes).toEqual([]);
		expect(v.routes).toEqual(explain(parsed).routes);
	});

	it('changes a cost: marks the changed end on the drawing', () => {
		const v = explain(parsed, { changes: [{ kind: 'cost', from: 'r:192.0.2.1', to: 'r:192.0.2.4', metric: 11 }] });
		const backup = v.graph!.edges.find((e) => e.from === 'r:192.0.2.1' && e.to === 'r:192.0.2.4')!;
		expect(backup.costs).toEqual([11, 30]);
		expect(backup.changed).toEqual([true, false]);
		expect(v.whatIf!.summary).toMatch(/^With 192\.0\.2\.1’s cost toward 192\.0\.2\.4 at 11, /);
		expect(v.whatIf!.costs.map((c) => c.label)).toContain('192.0.2.1 toward 192.0.2.4 (now 11)');
	});

	it('keeps the changes in order and says them together', () => {
		const v = explain(parsed, { changes: [link, { kind: 'link', a: 'r:192.0.2.1', b: 'r:192.0.2.3' }] });
		expect(v.whatIf!.summary).toMatch(/^With the link between 192\.0\.2\.1 and 192\.0\.2\.2 down and the link between 192\.0\.2\.1 and 192\.0\.2\.3 down, /);
		expect(v.whatIf!.impacts.find((i) => i.prefix === '203.0.113.128/25')!.after).toBe('31 via 192.0.2.4');
	});

	it('words the sweep of both samples', () => {
		const said = OSPF_SAMPLES.filter((sample) => parseAny(sample.config).version === 2).map((sample) => {
			const p = parseDatabase(sample.config);
			const db = p.areas[0].db;
			return sweepView(sweep(db, p.routerId!), db);
		});
		expect(said[0].summary).toBe('None of 9 single failures leaves a route unreachable. 2 change no route but what the failure itself took away.');
		expect(said[0].rows[0]).toMatchObject({ label: '192.0.2.4’s link to the LAN 203.0.113.0/26', unreachable: 0, costUp: 2, fewer: 0 });
		expect(said[1].summary).toBe('2 of 9 single failures leave routes unreachable. 3 change no route but what the failure itself took away.');
		expect(said[1].rows.slice(0, 2).map((r) => r.label)).toEqual(['the link between 192.0.2.12 and 192.0.2.23', 'router 192.0.2.12']);
		expect(JSON.parse(said[1].rows[1].value)).toEqual({ kind: 'router', id: 'r:192.0.2.12' });
	});
});
