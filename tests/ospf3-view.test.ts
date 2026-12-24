import { describe, expect, it } from 'vitest';
import { IPV6_DATABASE, OSPF_SAMPLES } from '../src/lib/ospf/examples';
import { explainAny, parseAny, sweepViewAny } from '../src/lib/ospf/versions';
import { V3 } from '../src/lib/ospf/whatif3';
import { sweepTableWith } from '../src/lib/ospf/whatif';
import { NODE, lsdbOf } from '../src/lib/ospf/view';
import type { ParsedDatabase3 } from '../src/lib/ospf/parse3';

const p = parseAny(IPV6_DATABASE);
const hops = (v: ReturnType<typeof explainAny>, prefix: string) => v.routes.find((r) => r.prefix === prefix)!.hops.map((h) => [h.nextHop, h.router, h.out].join(' '));
const spines = ['fe80::11:1 192.0.2.11 interface 1', 'fe80::11:2 192.0.2.11 interface 2', 'fe80::12:1 192.0.2.12 interface 3'];

describe('explain: the OSPFv3 sample', () => {
	const v = explainAny(p);

	it('is read as OSPFv3, whole, from the leaf it was taken on', () => {
		expect(p.version).toBe(3);
		expect(v.problems).toEqual([]);
		expect(v.notReadNotes).toEqual([]);
		expect(v.messages).toEqual([]);
		expect(v.headline!.text).toBe('From 192.0.2.21, the router the output was taken on: 10 routes (8 in area 0, 1 inter-area and 1 external), 7 with equal-cost paths.');
	});

	it('keeps the two parallel links to spine 1 apart, with the spines’ link-local addresses', () => {
		expect(hops(v, '2001:db8:22::/64')).toEqual(spines);
		expect(v.routes.find((r) => r.prefix === '2001:db8:22::/64')!.cost).toBe(21);
		expect(hops(v, '2001:db8:ff::11/128')).toEqual(spines.slice(0, 2));
		expect(hops(v, '2001:db8:21::/64')).toEqual(['connected  ']);
		expect(v.routes.find((r) => r.prefix === '2001:db8:a::/64')!.cost).toBe(30);
	});

	it('takes the inter-area and external routes through leaf 3', () => {
		const ia = v.routes.find((r) => r.prefix === '2001:db8:100::/48')!;
		expect([ia.code, ia.cost, ia.from]).toEqual(['O IA', 25, ['192.0.2.23']]);
		const e2 = v.routes.find((r) => r.prefix === '::/0')!;
		expect([e2.code, e2.cost, e2.costNote]).toEqual(['O E2', 1, 'type 2; 20 to the ASBR']);
	});

	it('names the LAN by its prefix, in the drawing and the what-if', () => {
		expect(v.graph!.nodes.map((n) => n.label)).toEqual(['192.0.2.21', '192.0.2.11', '192.0.2.12', '192.0.2.22', '192.0.2.23', '2001:db8:a::/64']);
		expect(v.whatIf!.fail[0].label).toBe('192.0.2.22’s link to the LAN 2001:db8:a::/64');
	});

	it('widens the boxes for a long prefix, so it stays inside its box', () => {
		const long = explainAny(parseAny(IPV6_DATABASE.replaceAll('2001:DB8:A::', '2001:DB8:ABCD:1200::'))).graph!;
		const lan = long.nodes.find((n) => n.kind === 'network')!;
		expect(lan.label).toBe('2001:db8:abcd:1200::/64');
		expect(long.nodeWidth).toBeGreaterThanOrEqual(lan.label.length * NODE.char + NODE.pad * 2);
		expect(lan.x + long.nodeWidth).toBeLessThanOrEqual(long.width - NODE.margin);
		expect(v.graph!.nodeWidth).toBeLessThan(long.nodeWidth);
	});

	it('runs its tries', () => {
		const [mp, spine] = OSPF_SAMPLES.find((s) => s.id === 'ipv6')!.tries;
		const limited = explainAny(p, { maximumPaths: mp.maximumPaths });
		expect(limited.routes.filter((r) => r.limited).length).toBe(6);
		expect(limited.routes.find((r) => r.prefix === '::/0')!.limited).toBe('3 equal-cost paths, and maximum-paths is 2: the router installs 2, and Cisco does not document which.');
		const s1 = explainAny(p, { root: spine.root });
		expect(hops(s1, '2001:db8:21::/64')).toEqual(['fe80::21:1 192.0.2.21 interface 1', 'fe80::21:2 192.0.2.21 interface 2']);
		expect(hops(s1, '2001:db8:22::/64')).toEqual(['not known 192.0.2.22 interface 3']);
		expect(s1.messages.map((m) => m.text)).toEqual([
			'7 routes have a next hop without an address: an OSPFv3 next hop is the neighbor’s link-local address, from its Link LSA, which only the routers on that link hold. The database was taken on 192.0.2.21, so it holds that router’s links’ Link LSAs, not 192.0.2.11’s.',
		]);
	});

	it('takes one of the parallel links away on its own, and counts the links in the what-if', () => {
		const one = v.whatIf!.fail.find((f) => f.label === 'the link between 192.0.2.11 and 192.0.2.21 on 192.0.2.11’s interface 1')!;
		const w = explainAny(p, { changes: [JSON.parse(one.value)] });
		expect(hops(w, '2001:db8:22::/64')).toEqual([spines[1], spines[2]]);
		expect(w.whatIf!.summary).toBe('With the link between 192.0.2.11 and 192.0.2.21 on 192.0.2.11’s interface 1 down, 7 routes change: 7 with fewer equal-cost paths.');
		expect(w.whatIf!.impacts.find((i) => i.prefix === '2001:db8:22::/64')).toMatchObject({ before: '21 via 192.0.2.11 (2 links) and 192.0.2.12', after: '21 via 192.0.2.11 and 192.0.2.12' });
		const costs = v.whatIf!.costs.map((c) => c.label);
		expect(costs.slice(0, 3)).toEqual(['192.0.2.21 toward 192.0.2.11 on interface 1 (now 10)', '192.0.2.21 toward 192.0.2.11 on interface 2 (now 10)', '192.0.2.21 toward 192.0.2.12 (now 10)']);
		const cheaper = explainAny(p, { changes: [{ kind: 'cost', ...JSON.parse(v.whatIf!.costs[1].value), metric: 5 }] });
		expect(hops(cheaper, '2001:db8:ff::11/128')).toEqual([spines[1]]);
	});

	it('draws the parallel links apart, and marks only the one taken away or made dearer', () => {
		const pair = (x: ReturnType<typeof explainAny>) => x.graph!.edges.filter((e) => e.from === 'r:192.0.2.21' && e.to === 'r:192.0.2.11');
		expect(pair(v).map((e) => [e.tree, e.removed])).toEqual([
			[true, false],
			[true, false],
		]);
		const one = v.whatIf!.fail.find((f) => f.label === 'the link between 192.0.2.11 and 192.0.2.21 on 192.0.2.11’s interface 1')!;
		expect(pair(explainAny(p, { changes: [JSON.parse(one.value)] })).map((e) => [e.tree, e.removed])).toEqual([
			[false, true],
			[true, false],
		]);
		// At 20 on interface 1, only interface 2 carries the tree.
		const dearer = pair(explainAny(p, { changes: [{ kind: 'cost', ...JSON.parse(v.whatIf!.costs[0].value), metric: 20 }] }));
		expect(dearer.map((e) => [e.tree, e.costs[0], e.changed[0]])).toEqual([
			[false, 20, true],
			[true, 10, false],
		]);
	});

	it('sweeps every single failure', () => {
		const parsed = p.parsed as ParsedDatabase3;
		const s = sweepTableWith(V3, lsdbOf(parsed), 0n, parsed.routerId!);
		const said = sweepViewAny(p, s, 0n)!;
		// Leaf 3 is the only way to area 1 and out of the AS.
		expect(said.summary).toBe('1 of 13 single failures leaves routes unreachable. 3 change no route but what the failure itself took away.');
		expect(said.rows[0]).toMatchObject({ label: 'router 192.0.2.23', unreachable: 2 });
	});

	it('refuses a paste with both versions in it', () => {
		expect(explainAny(parseAny(`${IPV6_DATABASE}\n${OSPF_SAMPLES[0].config}`)).problems).toEqual(['The paste holds both OSPFv2 and OSPFv3 output. Paste one at a time.']);
	});
});
