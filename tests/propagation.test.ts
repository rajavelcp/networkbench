import { describe, expect, it } from 'vitest';
import { BOX, MAX_NAME, type RoutePath, buildPropagation, layoutGraph, pickPrefixes, shortName } from '../src/lib/propagation';

// Documentation AS numbers (RFC 5398). Paths run from the RIS peer to the origin, as bgp-state
// gives them. Expected values are counted by hand from these paths.
const O = 64496; // origin
const A = 64497;
const B = 64498;
const C = 64499;
const D = 64500;
const E = 64501;

const route = (peer: string, path: unknown[], prefix = '192.0.2.0/24'): RoutePath => ({ prefix, peer, path });

const SAMPLE: RoutePath[] = [
	route('p1', [E, A, O]),
	route('p2', [D, A, A, O]), // A prepends once
	route('p3', [C, B, O]),
	route('p4', [A, B, O]), // B hands to A: both in column 1
	route('p2', [D, O], '198.51.100.0/24'), // same peer, another prefix
	route('p5', [B, E, A, O]), // E (column 2) hands to B (column 1)
];

const graph = (routes = SAMPLE, options = {}) => buildPropagation(routes, options).v4!;
const node = (g: ReturnType<typeof graph>, asn: number) => g.nodes.find((n) => n.asn === asn);
const edge = (g: ReturnType<typeof graph>, from: number, to: number) => g.edges.find((e) => e.from === from && e.to === to);

describe('route propagation graph', () => {
	it('counts paths, peers and prefixes', () => {
		const g = graph();
		expect([g.paths, g.peers, g.origins, g.prefixes]).toEqual([6, 5, [O], ['192.0.2.0/24', '198.51.100.0/24']]);
		expect(g.skipped).toEqual([]);
	});

	it('puts each AS in the column of its shortest distance from the origin', () => {
		const g = graph();
		expect(g.nodes.map((n) => [n.asn, n.column])).toEqual([
			[O, 0],
			[A, 1], // 4 paths
			[B, 1], // 3
			[D, 1], // 2
			[E, 2], // 2
			[C, 2], // 1
		]);
	});

	it('counts the paths and peers through each AS', () => {
		const g = graph();
		expect(node(g, O)).toEqual({ asn: O, column: 0, paths: 6, peers: 5, prepended: 0, ownView: 0 });
		expect(node(g, A)).toEqual({ asn: A, column: 1, paths: 4, peers: 4, prepended: 1, ownView: 1 });
		expect(node(g, D)).toEqual({ asn: D, column: 1, paths: 2, peers: 1, prepended: 0, ownView: 2 });
	});

	it('counts the paths an AS gave RIS itself', () => {
		// A is the RIS peer on p4 only; on p1, p2 and p5 it carries the routes on.
		expect(node(graph(), A)?.ownView).toBe(1);
		expect(node(graph([route('p1', [O])]), O)).toMatchObject({ paths: 1, ownView: 1 });
	});

	it('collapses prepending into one link', () => {
		const g = graph();
		expect(edge(g, A, A)).toBeUndefined();
		expect(edge(g, O, A)).toEqual({ from: O, to: A, paths: 3, peers: 3, kind: 'forward' }); // p1, p2, p5
	});

	it('weighs each link by the paths that cross it, busiest first', () => {
		const g = graph();
		expect(g.edges.map((e) => [e.from, e.to, e.paths, e.kind])).toEqual([
			[O, A, 3, 'forward'],
			[O, B, 2, 'forward'],
			[A, E, 2, 'forward'],
			[O, D, 1, 'forward'],
			[A, D, 1, 'across'],
			[B, A, 1, 'across'],
			[B, C, 1, 'forward'],
			[E, B, 1, 'back'],
		]);
	});

	it('keeps the busiest ASes of each column and sums up the rest', () => {
		const g = graph(SAMPLE, { perColumn: 1 });
		expect(g.nodes.map((n) => n.asn)).toEqual([O, A, E]);
		expect(g.others).toEqual([
			{ column: 1, ases: 2, paths: 5 }, // B and D: every path but p1
			{ column: 2, ases: 1, paths: 1 }, // C
		]);
		expect(g.edges.map((e) => [e.from, e.to])).toEqual([
			[O, A],
			[A, E],
		]);
	});

	it('keeps an AS beyond column 1 only when a kept AS hands it routes', () => {
		// C (3 paths) is busier than E (2) in column 2, but only B, which is not kept, hands it routes.
		const routes = [...SAMPLE, route('p6', [C, B, O]), route('p7', [C, B, O]), ...['p8', 'p9', 'p10'].map((peer) => route(peer, [A, O]))];
		const g = graph(routes, { perColumn: 1 });
		expect(g.nodes.map((n) => n.asn)).toEqual([O, A, E]);
		expect(g.others.find((o) => o.column === 2)).toEqual({ column: 2, ases: 1, paths: 3 });
	});

	it('stops at the depth asked for', () => {
		const g = graph(SAMPLE, { depth: 1 });
		expect(g.nodes.map((n) => n.asn)).toEqual([O, A, B, D]);
		expect(g.others).toEqual([]);
	});

	it('leaves out paths it cannot read, and says why', () => {
		const routes = [
			route('p1', [A, O]),
			route('p2', [B, [C, D], O]), // an AS set
			route('p3', ['64497', O]),
			route('p4', [0, O]),
			route('p5', [A, O, A, O]), // a loop
			route('p6', []),
			route('p7', [A, B]), // another origin
		];
		const g = graph(routes, { origin: O });
		expect(g.paths).toBe(1);
		expect(g.skipped).toEqual([
			{ reason: 'other-origin', paths: 1 },
			{ reason: 'not-asn', paths: 3 },
			{ reason: 'loop', paths: 1 },
			{ reason: 'empty', paths: 1 },
		]);
	});

	it('makes every origin a root when none is given', () => {
		const g = graph([route('p1', [A, O]), route('p2', [A, B]), route('p3', [C, B])]);
		expect(g.origins).toEqual([O, B]);
		expect(g.nodes.map((n) => [n.asn, n.column])).toEqual([
			[B, 0],
			[O, 0],
			[A, 1],
			[C, 1],
		]);
	});

	it('builds IPv4 and IPv6 apart', () => {
		const p = buildPropagation([route('p1', [A, O]), route('p1', [B, O], '2001:db8::/32')]);
		expect(p.v4!.nodes.map((n) => n.asn)).toEqual([O, A]);
		expect(p.v6!.nodes.map((n) => n.asn)).toEqual([O, B]);
		expect(buildPropagation([route('p1', [A, O])]).v6).toBeNull();
		expect(buildPropagation([]).v4).toBeNull();
	});

	it('accepts AS numbers above 65535', () => {
		const g = graph([route('p1', [4200000000, 65536, O])]);
		expect(g.nodes.map((n) => n.asn)).toEqual([O, 65536, 4200000000]);
	});
});

describe('the prefixes asked for in an AS lookup', () => {
	it('takes the largest of each family first, then by address', () => {
		const announced = ['198.51.100.0/24', '192.0.2.0/24', '203.0.113.0/25', '10.0.0.0/8', '2001:db8:1::/48', '2001:db8::/32'];
		expect(pickPrefixes(announced, 2)).toEqual(['10.0.0.0/8', '192.0.2.0/24', '2001:db8::/32', '2001:db8:1::/48']);
	});

	it('takes every prefix of a small AS, once', () => {
		expect(pickPrefixes(['192.0.2.0/24', '192.0.2.0/24', 'not a prefix'])).toEqual(['192.0.2.0/24']);
	});

	it('orders addresses by value, not as text', () => {
		expect(pickPrefixes(['192.0.2.128/25', '192.0.2.0/25', '9.0.0.0/25'], 3)).toEqual(['9.0.0.0/25', '192.0.2.0/25', '192.0.2.128/25']);
	});
});

describe('short names for the graph', () => {
	// Holders as RIPEstat's as-overview gave them in November 2026.
	it.each([
		['HURRICANE - Hurricane Electric LLC', 'Hurricane Electric'],
		['CLOUDFLARENET - Cloudflare, Inc.', 'Cloudflare'],
		['COGENT-174 - Cogent Communications, LLC', 'Cogent Communications'],
		['LEVEL3 - Level 3 Parent, LLC', 'Level 3 Parent'],
		['TWELVE99 Arelion Sweden AB', 'Arelion Sweden'],
		['SURFNET-NL SURF B.V.', 'SURF'],
		['NL-BIT BIT BV', 'BIT'],
		['SEABONE-NET TELECOM ITALIA SPARKLE S.p.A.', 'Telecom Italia Sparkle'],
		['RETN-AS RETN Limited', 'RETN'],
		['MICROSOFT-CORP-MSN-AS-BLOCK - Microsoft Corporation', 'Microsoft'],
		['PCCWG-APAC-HK - PCCW Global (HK) Ltd.', 'PCCW Global (HK)'],
		['CW - IDDQD-AS', 'IDDQD-AS'],
		['UUNET - Verizon Business', 'Verizon Business'],
		['CHINANET-BACKBONE - No.31,Jin-rong Street', 'CHINANET-BACKBONE'],
		['AS6453 - TATA COMMUNICATIONS (AMERICA) INC', 'TATA Communications…'],
		['LibertyGlobal Liberty Global Europe Holding B.V.', 'Liberty Global Europe…'],
		['EXAMPLE-NET Example Networks, SE', 'Example Networks'],
		['SINGTEL-AS-AP - Singapore Telecommunications Ltd', 'Singapore Telecommunications'],
		['TELXIUS TELEFONICA GLOBAL SOLUTIONS SL', 'Telefonica Global Solutions'],
		['RJIPL-SG - Reliance Jio Infocomm Pte Ltd Singapore', 'Reliance Jio Infocomm'],
		['RELIANCEJIO-IN - Reliance Jio Infocomm Limited', 'Reliance Jio Infocomm'],
		['INIT7 Init7 (Switzerland) Ltd.', 'Init7 (Switzerland)'],
		['HIVANE Hivane Association', 'Hivane Association'],
		['EXAMPLE - Examplenetworkcommunicationsholding Group', 'Examplenetworkcommunication…'],
		['LONELY', 'LONELY'],
	])('%s → %s', (holder, name) => {
		expect(shortName(holder)).toBe(name);
		expect(shortName(holder).length).toBeLessThanOrEqual(MAX_NAME);
	});
});

describe('graph layout', () => {
	const step = BOX.width + BOX.columnGap;
	const row = BOX.height + BOX.rowGap;

	it('places columns left to right and centres each one', () => {
		const l = layoutGraph(graph());
		expect([l.width, l.height]).toEqual([3 * BOX.width + 2 * BOX.columnGap, 3 * row - BOX.rowGap]);
		const at = (asn: number) => l.boxes.find((b) => b.asn === asn)!;
		expect([at(O).x, at(O).y]).toEqual([0, row]); // one box in the middle of three rows
		expect([at(A).x, at(A).y, at(B).y, at(D).y]).toEqual([step, 0, row, 2 * row]);
		expect(at(E).x).toBe(2 * step);
	});

	it('puts a later column next to the ASes that hand it routes', () => {
		// A stays the busiest in column 1 (top), B second. C is now busier than E, so the engine lists
		// it first, but E gets routes from A and C from B, so E is drawn above C.
		const routes = [...SAMPLE, ...['p6', 'p7', 'p8'].map((peer) => route(peer, [C, B, O])), ...['p9', 'p10', 'p11', 'p12'].map((peer) => route(peer, [A, O]))];
		const g = graph(routes);
		expect(g.nodes.filter((n) => n.column === 2).map((n) => n.asn)).toEqual([C, E]);
		const l = layoutGraph(g);
		const y = (asn: number) => l.boxes.find((b) => b.asn === asn)!.y;
		expect(y(E)).toBeLessThan(y(C));
	});

	it('adds a box for the rest of a column, last', () => {
		const l = layoutGraph(graph(SAMPLE, { perColumn: 1 }));
		expect(l.boxes.map((b) => [b.asn, b.column])).toEqual([
			[O, 0],
			[A, 1],
			[null, 1],
			[E, 2],
			[null, 2],
		]);
	});

	it('draws only forward links, busiest on top, thicker for more paths', () => {
		const l = layoutGraph(graph());
		expect(l.links.every((k) => k.edge.kind === 'forward')).toBe(true);
		expect(l.links.at(-1)!.edge).toMatchObject({ from: O, to: A, paths: 3 });
		expect(l.links.at(-1)!.width).toBe(6);
		expect(l.links[0].width).toBeCloseTo(1 + 5 / 3, 1);
		// From the right side of the origin's box to the left side of A's.
		expect(l.links.at(-1)!.d).toBe(`M${BOX.width} ${row + BOX.height / 2}C${BOX.width + BOX.columnGap / 2} ${row + BOX.height / 2} ${BOX.width + BOX.columnGap / 2} ${BOX.height / 2} ${step} ${BOX.height / 2}`);
	});
});

describe('notes on what the paths show', () => {
	const X = 64502;
	const notes = (routes: RoutePath[], options = {}) => graph(routes, options).notes;
	const texts = (routes: RoutePath[], kind: string, options = {}) => notes(routes, options).filter((n) => n.kind === kind).map((n) => n.text);
	const P = '192.0.2.0/24';
	const Q = '198.51.100.0/24';
	const R = '203.0.113.0/24';

	it('says when every path to a prefix goes through one AS', () => {
		expect(texts([route('p1', [A, X, O]), route('p2', [B, X, X, O]), route('p3', [C, A, X, O])], 'one-upstream')).toEqual([`All 3 paths to ${P} go through AS${X}.`]);
	});

	it('counts RIS peers that connect to the origin directly apart', () => {
		const routes = [route('p1', [A, X, O]), route('p2', [B, X, O]), route('p3', [D, O]), route('p4', [X, O]), route('p4', [X, O], Q)];
		expect(texts(routes, 'one-upstream')).toEqual([`Apart from 2 RIS peers that connect to AS${O} directly, all 2 paths to ${P} go through AS${X}.`]);
	});

	it('says nothing when the paths go through two ASes, come from one peer, or have two origins', () => {
		expect(texts([route('p1', [A, X, O]), route('p2', [B, A, O])], 'one-upstream')).toEqual([]);
		expect(texts([route('p1', [A, X, O]), route('p1', [B, X, O]), route('p2', [D, O])], 'one-upstream')).toEqual([]);
		expect(texts([route('p1', [A, X, O]), route('p2', [B, X, O]), route('p3', [B, X, E])], 'one-upstream')).toEqual([]);
	});

	it('reports prepending by the origin per neighbor, with its counts', () => {
		const routes = [
			route('p1', [C, A, O, O, O]),
			route('p2', [D, A, O, O, O]),
			route('p3', [E, A, O]), // A gets O's routes without prepending on this path
			route('p4', [B, O, O]),
			route('p5', [D, X, O, O]),
			route('p6', [E, X, O, O, O]),
			route('p7', [A, X, O, O]),
			route('p8', [C, B, B, O]), // B prepends itself: not the origin
		];
		expect(texts(routes, 'prepend')).toEqual([
			`AS${O} prepends itself usually once toward AS${X}, on all 3 paths through that link.`,
			`AS${O} prepends itself twice toward AS${A}, on 2 of the 3 paths through that link.`,
			`AS${O} prepends itself once toward AS${B}, on 1 of the 2 paths through that link.`,
		]);
		expect(texts([route('p1', [A, O, O])], 'prepend')).toEqual([`AS${O} prepends itself once toward AS${A}, on the one path through that link.`]);
	});

	it('sums up prepending beyond the first few links', () => {
		const neighbors = [64510, 64511, 65536, 65537, 65538, 65539, 65540];
		const routes = neighbors.flatMap((n, i) => Array.from({ length: 8 - i }, (_, k) => route(`p${i}-${k}`, [n, O, O])));
		const found = texts(routes, 'prepend');
		expect(found).toHaveLength(6);
		expect(found[0]).toBe(`AS${O} prepends itself once toward AS64510, on all 8 paths through that link.`);
		expect(found[5]).toBe(`AS${O} also prepends itself toward 2 other ASes.`);
	});

	it('says when a prefix is seen by fewer than half the peers of the best-seen one', () => {
		const peers = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => route(`p${i}`, [A, X, O], prefix));
		const routes = [...peers(P, 7), ...peers(Q, 3), ...peers(R, 4)];
		expect(texts(routes, 'fewer-peers', { origin: O })).toEqual([`${Q} is seen by 3 RIS peers, fewer than half of the 7 that see ${P}.`]);
		expect(texts(peers(P, 7), 'fewer-peers')).toEqual([]);
	});

	it('puts one-upstream notes first, then prepending, then fewer peers', () => {
		const routes = [route('p1', [A, X, O, O]), route('p2', [B, X, O]), route('p3', [A, X, O], Q), route('p4', [A, X, O], Q), route('p5', [A, X, O], Q), route('p6', [A, X, O], Q), route('p7', [A, X, O], Q)];
		expect(notes(routes).map((n) => n.kind)).toEqual(['one-upstream', 'one-upstream', 'prepend', 'fewer-peers']);
	});
});
