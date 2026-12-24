// Builders for OSPF databases and the random areas the OSPF tests check against: shared by
// tests/ospf.test.ts and tests/ospf-whatif.test.ts.
import { parseAddress } from '../../src/lib/ip';
import type { Database, NetworkLsa, RouterLink, RouterLsa } from '../../src/lib/ospf/spf';

export const ip = (text: string) => {
	const a = parseAddress(text);
	if (!a || a.family !== 4) throw new Error(text);
	return a.value;
};

export const p2p = (neighbor: string, address: string, metric: number): RouterLink => ({ kind: 'p2p', neighbor: ip(neighbor), address: ip(address), metric });
export const transit = (dr: string, address: string, metric: number): RouterLink => ({ kind: 'transit', dr: ip(dr), address: ip(address), metric });
export const stub = (prefix: string, metric: number): RouterLink => {
	const [network, length] = prefix.split('/');
	return { kind: 'stub', network: ip(network), length: Number(length), metric };
};
export const router = (id: string, links: RouterLink[], over: Partial<RouterLsa> = {}): RouterLsa => ({ id: ip(id), links, ...over });
export const network = (id: string, dr: string, length: number, attached: string[], over: Partial<NetworkLsa> = {}): NetworkLsa => ({
	id: ip(id),
	dr: ip(dr),
	length,
	attached: attached.map(ip),
	...over,
});

// A point-to-point link between two routers as Cisco advertises a numbered one: the link each
// way and the /30 as a stub from each end.
export function wire(a: RouterLsa, b: RouterLsa, subnet: string, metricA: number, metricB = metricA) {
	const base = ip(subnet);
	a.links.push({ kind: 'p2p', neighbor: b.id, address: base + 1n, metric: metricA }, { kind: 'stub', network: base, length: 30, metric: metricA });
	b.links.push({ kind: 'p2p', neighbor: a.id, address: base + 2n, metric: metricB }, { kind: 'stub', network: base, length: 30, metric: metricB });
}

// The high bits of the generator: its low bits repeat in short cycles (seed % 2 alternates).
export function rng(seed: number) {
	return (n: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return Math.floor((seed / 2 ** 31) * n);
	};
}

export interface Area {
	db: Database;
	root: bigint;
}

// Up to 6 routers, point-to-point links (parallel ones too) and up to 3 LANs, with small costs
// so ties are common, and now and then a link one way only, a missing LSA or a router left off
// a network LSA.
export function randomArea(next: (n: number) => number): Area {
	const count = 2 + next(5);
	const routers = Array.from({ length: count }, (_, i) => router(`192.0.2.${i + 1}`, []));
	const links = 1 + next(count * 2);
	for (let i = 0; i < links; i++) {
		const a = next(count);
		let b = next(count);
		if (a === b) b = (b + 1) % count;
		wire(routers[a], routers[b], `198.51.100.${4 * i}`, 1 + next(4), 1 + next(4));
	}
	const networks: NetworkLsa[] = [];
	const lans = next(4);
	for (let k = 0; k < lans; k++) {
		const members = routers.filter(() => next(2) === 0);
		if (members.length < 2) continue;
		const address = (j: number) => ip(`10.0.${k}.${j + 1}`);
		const dr = next(members.length);
		members.forEach((m, j) => m.links.push({ kind: 'transit', dr: address(dr), address: address(j), metric: 1 + next(4) }));
		networks.push({ id: address(dr), dr: members[dr].id, length: 24, attached: members.map((m) => m.id) });
	}
	for (const r of routers) if (next(3) === 0) r.links.push(stub(`203.0.113.${16 * next(4)}/28`, 1 + next(4)));
	// Damage, now and then.
	if (next(4) === 0) {
		const r = routers[next(count)];
		const i = r.links.findIndex((l) => l.kind === 'p2p');
		if (i >= 0) r.links.splice(i, 1);
	}
	if (networks.length && next(5) === 0) networks.pop();
	if (networks.length && next(5) === 0) networks[0].attached.pop();
	if (next(6) === 0) routers.splice(1 + next(count - 1), 1);
	return { db: { routers, networks }, root: routers[0].id };
}

