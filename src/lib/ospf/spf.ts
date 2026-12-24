// The OSPFv2 shortest-path calculation for one area, as RFC 2328 section 16.1 describes it, from
// the router and network LSAs of the area's link-state database.
//
// Source: RFC 2328, "OSPF Version 2": 16.1 (the shortest-path tree, then the stub networks) and
// 16.1.1 (next hops); RFC 6987 for a stub router's 0xFFFF links, which are an ordinary (high)
// cost here, as that RFC means them to be.
//
// What the calculation does, step by step:
// - A link is used only when the vertex at its far end lists a link back (16.1 step 2b): a
//   router's point-to-point link to another router, when that router has a point-to-point link
//   back; a router's transit link to a network, when the network's LSA lists the router; a
//   network's attached router, when the router has a transit link to the network.
// - A network LSA joins its attached routers at cost 0; a router's link costs its metric.
// - Of candidate vertices at the same distance, networks are taken before routers (16.1 step 3),
//   so every equal-cost path through a network is found.
// - Stub networks are added after the tree, from each router in it (16.1 step 2 of the second
//   stage); a prefix reached at the same cost from several routers joins their next hops.
// - LSAs at MaxAge (3600 seconds) take no part (16.1: "LSAs ... with LS age equal to MaxAge are
//   not used").
//
// Readings of the RFC, kept here so they can be revisited:
// - 16.1.1's second case ("the parent vertex is a network that directly connects the
//   calculating router to the destination router") is read as: the calculating router is one of
//   the network's parents in the tree, so it reaches the network directly at its shortest
//   distance. The router's next hop is then its own address on the network alone, even when the
//   network is also reached at the same cost through another router.
// - A point-to-point link's next-hop address is the neighbor's address on the same subnet, found
//   from the stub networks both ends advertise for it. With no such subnet (an unnumbered link),
//   only a single link each way can be paired; otherwise the address is not known (null).
//
// Not modelled yet, with a note in the result and the result marked incomplete (`limits`), so
// a vertex not reached is never said to be unreachable: virtual links (their next hops come from
// the transit area, 16.3) and two LSAs with the same ID (a network LSA after a DR change, before
// the old one is flushed). Routes from other areas and outside the AS are table.ts's, from this
// tree.
//
// The calculation itself is paths.ts's, which OSPFv3 shares; this file reads OSPFv2's LSAs into
// it: which links pass the two-way check, the next hops of 16.1.1, and the prefixes (network
// masks and stub links, IPv4).
import { capital } from '../format';
import { type Area, MAX_LINK_METRIC, type Note, type NoteKind, areaArcs, noteLinks, noteUnreached, unreachedIn } from './area';
import { type NextHop, type Offer, type Reached, type Route, hopKey, idText, inPrefix, routeSet, routerKey, shortestTree } from './paths';

export type { NextHop, Offer, Reached, Route };
export type { Note, NoteKind };
export { MAX_LINK_METRIC, hopKey, idText, routerKey };

export const MAX_AGE = 3600;

export type RouterLink =
	// Link ID: the neighbor's router ID. Link data: this router's interface address, or for an
	// unnumbered link its interface index.
	| { kind: 'p2p'; neighbor: bigint; address: bigint; metric: number }
	// Link ID: the DR's interface address, which is the network LSA's ID. Link data: this
	// router's interface address on the network.
	| { kind: 'transit'; dr: bigint; address: bigint; metric: number }
	// Link ID and data: the network and its mask, here as a prefix length.
	| { kind: 'stub'; network: bigint; length: number; metric: number }
	| { kind: 'virtual'; neighbor: bigint; address: bigint; metric: number };

export interface RouterLsa {
	// The router ID (Link State ID and advertising router).
	id: bigint;
	age?: number;
	abr?: boolean;
	asbr?: boolean;
	links: RouterLink[];
}

export interface NetworkLsa {
	// The DR's interface address (the Link State ID).
	id: bigint;
	// The DR's router ID (the advertising router).
	dr: bigint;
	age?: number;
	length: number;
	attached: bigint[];
}

// A summary LSA (type 3 for a network, type 4 for an AS boundary router): what an area border
// router advertises into the area for a destination outside it. id: the network (masked) or the
// ASBR's router ID; length 32 for an ASBR.
export interface SummaryLsa {
	id: bigint;
	length: number;
	adv: bigint;
	metric: number;
	age?: number;
	// OSPFv3: the prefix's NU bit (no unicast), which leaves it out (RFC 5340 4.8.3).
	nu?: boolean;
}

// An AS external LSA (type 5, for the whole AS) or an NSSA external LSA (type 7, for its area).
// forward: the forwarding address, 0 for the ASBR itself. translate: a type 7 LSA's P-bit.
export interface ExternalLsa {
	network: bigint;
	length: number;
	adv: bigint;
	type: 1 | 2;
	metric: number;
	forward: bigint;
	tag: bigint;
	age?: number;
	translate?: boolean;
	// OSPFv3: the prefix's NU bit, as in SummaryLsa.
	nu?: boolean;
}

export interface Database {
	routers: RouterLsa[];
	networks: NetworkLsa[];
	// The area's type 3 and type 4 summary LSAs and type 7 NSSA external LSAs, used by table.ts;
	// the shortest-path tree does not read them.
	summaries?: SummaryLsa[];
	asbrSummaries?: SummaryLsa[];
	nssa?: ExternalLsa[];
}

export interface SpfResult {
	root: string;
	error?: string;
	// Vertices in the tree, in the order they were added.
	tree: Reached[];
	routes: Route[];
	// Routers and networks in the database the tree does not reach.
	unreached: string[];
	notes: Note[];
	// Why the result may miss paths; empty when it is complete for the area.
	limits: string[];
}

export const networkKey = (id: bigint) => `n:${idText(id)}`;

// A vertex's name in a note: "router 192.0.2.1", "the network of DR 10.1.1.1".
export const vertexName = (key: string) =>
	key.startsWith('r:') ? `router ${key.slice(2)}` : `the network with DR address ${key.slice(2)}`;

export function spf(db: Database, rootId: bigint): SpfResult {
	const root = routerKey(rootId);
	const notes: Note[] = [];
	const limits: string[] = [];
	const result = (error?: string): SpfResult => ({ root, error, tree: [], routes: [], unreached: [], notes, limits });

	// The usable LSAs of a kind, one per ID.
	const usableLsas = <T extends { id: bigint; age?: number }>(list: T[], keyOf: (id: bigint) => string): T[] => {
		const byId = new Map<bigint, T[]>();
		for (const lsa of list) {
			const key = keyOf(lsa.id);
			if ((lsa.age ?? 0) >= MAX_AGE) notes.push({ kind: 'max-age', about: [key], text: `The LSA of ${vertexName(key)} is at MaxAge (being flushed), so it is left out.` });
			else byId.set(lsa.id, [...(byId.get(lsa.id) ?? []), lsa]);
		}
		return [...byId].flatMap(([id, group]) => {
			if (group.length === 1) return group;
			const reason = `${vertexName(keyOf(id))} has ${group.length} LSAs with the same ID`;
			notes.push({
				kind: 'duplicate',
				about: [keyOf(id)],
				text: `${capital(reason)} (as after a DR change, before the old one is flushed). Which one the router uses is not modelled, so neither is used.`,
			});
			limits.push(reason);
			return [];
		});
	};
	const routers = new Map(usableLsas(db.routers, routerKey).map((r) => [r.id, r]));
	const networks = new Map(usableLsas(db.networks, networkKey).map((n) => [networkKey(n.id), n]));

	const rootLsa = routers.get(rootId);
	if (!rootLsa) return result(`The database holds no router LSA for ${idText(rootId)}.`);

	const area: Area<RouterLink> = {
		routers,
		networks,
		networkOf: (link) => networkKey((link as RouterLink & { kind: 'transit' }).dr),
		nameOf: vertexName,
		usable: () => true,
		notes,
		limits,
	};
	for (const r of routers.values()) noteLinks(r, area, 'every link to other routers');
	const routerAt = new Map([...routers.values()].map((r) => [routerKey(r.id), r]));

	// The root's stub subnets and each router's, to pair point-to-point links by subnet.
	const pairAddress = (rootLink: RouterLink & { kind: 'p2p' }, w: RouterLsa, rootLsa: RouterLsa): bigint | null => {
		const back = w.links.filter((l): l is RouterLink & { kind: 'p2p' } => l.kind === 'p2p' && l.neighbor === rootLsa.id);
		const subnets = [...rootLsa.links, ...w.links].filter(
			(l): l is RouterLink & { kind: 'stub' } => l.kind === 'stub' && l.length < 32 && inPrefix(rootLink.address, l.network, l.length, 4),
		);
		if (subnets.length) {
			const s = subnets[0];
			const match = back.filter((l) => inPrefix(l.address, s.network, s.length, 4) && l.address !== rootLink.address);
			return match.length === 1 ? match[0].address : null;
		}
		const forward = rootLsa.links.filter((l) => l.kind === 'p2p' && l.neighbor === w.id);
		return forward.length === 1 && back.length === 1 ? back[0].address : null;
	};

	const tree = shortestTree<RouterLink>({
		root,
		arcs: areaArcs(area),
		fromRoot: (edge) => {
			const link = edge.link as RouterLink & { kind: 'p2p' | 'transit' };
			if (networks.has(edge.to)) return [{ router: null, address: null, out: link.address }];
			const w = routerAt.get(edge.to)!;
			return [{ router: w.id, address: pairAddress(link as RouterLink & { kind: 'p2p' }, w, rootLsa), out: link.address }];
		},
		fromRootLan: (lan, edge) => {
			const n = networks.get(lan)!;
			const own = rootLsa.links.find((l) => l.kind === 'transit' && l.dr === n.id) as (RouterLink & { kind: 'transit' }) | undefined;
			return [{ router: routerAt.get(edge.to)!.id, address: (edge.link as RouterLink & { kind: 'transit' }).address, out: own?.address ?? null }];
		},
	});

	// Routes: each transit network in the tree, then each router's stub networks.
	const routes = routeSet();
	for (const s of tree) {
		const n = networks.get(s.key);
		if (n) routes.offer(4, n.id, n.length, 'transit', s.key, s.cost, s.nextHops);
	}
	for (const s of tree) {
		const r = routerAt.get(s.key);
		if (!r) continue;
		const own = s.key === root;
		for (const link of r.links) {
			if (link.kind !== 'stub') continue;
			routes.offer(4, link.network, link.length, 'stub', s.key, s.cost + link.metric, own ? [{ router: null, address: null, out: null }] : s.nextHops);
		}
	}

	const unreached = unreachedIn(area, tree);
	noteUnreached(unreached, area, rootId);

	return {
		root,
		tree,
		routes: routes.routes(),
		unreached,
		notes,
		limits,
	};
}
