// Builders for OSPFv3 databases and the random areas the OSPFv3 tests check against.
import { parseAddress } from '../../src/lib/ip';
import type { Database3, IntraPrefixLsa, Link3, LinkLsa, NetworkLsa3, Prefix3, RouterLsa3 } from '../../src/lib/ospf/spf3';
import { ip, rng } from './ospf-random';

export { ip, rng };

export const ip6 = (text: string) => {
	const a = parseAddress(text);
	if (!a || a.family !== 6) throw new Error(text);
	return a.value;
};

export const prefix = (text: string, metric: number, over: Partial<Prefix3> = {}): Prefix3 => {
	const [network, length] = text.split('/');
	return { network: ip6(network), length: Number(length), metric, ...over };
};

export const p2p3 = (iface: number, neighbor: string, neighborIface: number, metric: number): Link3 => ({ kind: 'p2p', iface, neighbor: ip(neighbor), neighborIface, metric });
export const transit3 = (iface: number, dr: string, drIface: number, metric: number): Link3 => ({ kind: 'transit', iface, neighbor: ip(dr), neighborIface: drIface, metric });
export const router3 = (id: string, links: Link3[], over: Partial<RouterLsa3> = {}): RouterLsa3 => ({ id: ip(id), lsid: 0, links, ...over });
export const network3 = (dr: string, iface: number, attached: string[], over: Partial<NetworkLsa3> = {}): NetworkLsa3 => ({ dr: ip(dr), iface, attached: attached.map(ip), ...over });
export const routerPrefixes = (id: string, prefixes: Prefix3[], over: Partial<IntraPrefixLsa> = {}): IntraPrefixLsa => ({ adv: ip(id), lsid: 0, ref: { kind: 'router', id: ip(id) }, prefixes, ...over });
export const lanPrefixes = (dr: string, iface: number, prefixes: Prefix3[], over: Partial<IntraPrefixLsa> = {}): IntraPrefixLsa => ({
	adv: ip(dr),
	lsid: iface,
	ref: { kind: 'network', dr: ip(dr), iface },
	prefixes,
	...over,
});
export const linkLsa = (adv: string, iface: number, linkLocal: string): LinkLsa => ({ adv: ip(adv), iface, linkLocal: ip6(linkLocal) });

// A router's link-local address on an interface, as the random areas give them.
export const linkLocalOf = (index: number, iface: number) => ip6(`fe80::${index + 1}:${iface}`);

export interface Area3 {
	db: Database3;
	root: bigint;
}

// Up to 6 routers with point-to-point links (parallel ones too, each with its own interface IDs)
// and up to 3 LANs, small costs so ties are common; router LSAs now and then split in two;
// prefixes on routers and LANs, some shared, some with the NU bit; and now and then damage: a
// link one way only, a missing LSA, a router left off a network LSA, a missing Link LSA, a
// router with the R or V6 bit clear.
export function randomArea3(next: (n: number) => number): Area3 {
	const count = 2 + next(5);
	const ids = Array.from({ length: count }, (_, i) => ip(`192.0.2.${i + 1}`));
	const links: Link3[][] = ids.map(() => []);
	const ifaces = ids.map(() => 0);
	const linkLsas: LinkLsa[] = [];
	const newIface = (r: number) => {
		const iface = ++ifaces[r];
		if (next(10) !== 0) linkLsas.push({ adv: ids[r], iface, linkLocal: linkLocalOf(r, iface) });
		return iface;
	};
	const wires = 1 + next(count * 2);
	for (let i = 0; i < wires; i++) {
		const a = next(count);
		let b = next(count);
		if (a === b) b = (b + 1) % count;
		const ia = newIface(a);
		const ib = newIface(b);
		links[a].push({ kind: 'p2p', iface: ia, neighbor: ids[b], neighborIface: ib, metric: 1 + next(4) });
		links[b].push({ kind: 'p2p', iface: ib, neighbor: ids[a], neighborIface: ia, metric: 1 + next(4) });
	}
	const networks: NetworkLsa3[] = [];
	const prefixes: IntraPrefixLsa[] = [];
	const lans = next(4);
	for (let k = 0; k < lans; k++) {
		const members = ids.map((_, i) => i).filter(() => next(2) === 0);
		if (members.length < 2) continue;
		const own = members.map((m) => newIface(m));
		const dr = next(members.length);
		members.forEach((m, j) => links[m].push({ kind: 'transit', iface: own[j], neighbor: ids[members[dr]], neighborIface: own[dr], metric: 1 + next(4) }));
		networks.push({ dr: ids[members[dr]], iface: own[dr], attached: members.map((m) => ids[m]) });
		prefixes.push({ adv: ids[members[dr]], lsid: own[dr], ref: { kind: 'network', dr: ids[members[dr]], iface: own[dr] }, prefixes: [prefix(`2001:db8:${k}::/64`, 0)] });
	}
	ids.forEach((id, i) => {
		const list = [prefix(`2001:db8:ff::${i + 1}/128`, 0, { la: true })];
		if (next(3) === 0) list.push(prefix(`2001:db8:100:${next(4)}::/64`, 1 + next(4)));
		if (next(6) === 0) list.push(prefix(`2001:db8:200::/64`, 1, { nu: true }));
		prefixes.push({ adv: id, lsid: 0, ref: { kind: 'router', id }, prefixes: list });
	});
	// Router LSAs, a router's links now and then split over two LSAs.
	let routers: RouterLsa3[] = ids.flatMap((id, i) => {
		if (links[i].length > 1 && next(3) === 0) {
			const cut = 1 + next(links[i].length - 1);
			return [
				{ id, lsid: 0, links: links[i].slice(0, cut) },
				{ id, lsid: 1, links: links[i].slice(cut) },
			];
		}
		return [{ id, lsid: 0, links: links[i] }];
	});
	// Damage, now and then.
	if (next(4) === 0) {
		const r = routers[next(routers.length)];
		const i = r.links.findIndex((l) => l.kind === 'p2p');
		if (i >= 0) r.links.splice(i, 1);
	}
	if (networks.length && next(5) === 0) networks.pop();
	if (networks.length && next(5) === 0) networks[0].attached.pop();
	if (next(6) === 0) {
		const gone = ids[1 + next(count - 1)];
		routers = routers.filter((r) => r.id !== gone);
	}
	if (next(6) === 0) {
		const r = routers.find((x) => x.id !== ids[0] && x.lsid === 0);
		if (r) {
			if (next(2)) r.r = false;
			else r.v6 = false;
		}
	}
	return { db: { routers, networks, prefixes, links: linkLsas }, root: ids[0] };
}
