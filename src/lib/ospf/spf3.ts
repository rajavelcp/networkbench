// The OSPFv3 shortest-path calculation for one area (RFC 5340 4.8.1 and 4.8.2), read into the
// calculation both versions share (paths.ts) from the area's router, network, intra-area-prefix
// and link LSAs. IPv6 only: the IPv4 address family of RFC 5838 is not read.
//
// Source: RFC 5340, "OSPF for IPv6": 4.8.1 (the tree, as RFC 2328 16.1 with the changes it
// lists), 4.8.2 (next hops), A.2 (the V6 and R bits), A.4.1.1 (prefix options), A.4.3 to A.4.10
// (the LSAs). RFC 6987 for a stub router's 0xFFFF links, as in spf.ts.
//
// What the calculation does, step by step:
// - A router's router LSAs (it may send several, told apart by Link State ID) are read as one,
//   their links concatenated; its bits (B, E, V, Nt) and options from the one with the smallest
//   Link State ID (4.8.1 step 2, A.4.3).
// - A network vertex is keyed by its DR's router ID and the DR's interface ID on the link (the
//   network LSA's Link State ID); a router's transit link names both as its neighbor router ID
//   and neighbor interface ID.
// - A link to a router is used only when that router's LSAs list a link back of the same kind
//   (16.1 step 2b) and have the V6 and R bits set (4.8.1: otherwise "the transit link W is
//   ignored"). A network's attached router is reached only when it has a transit link to the
//   network and the same bits.
// - Prefixes come from intra-area-prefix LSAs after the tree (router LSAs carry no stub links):
//   each LSA's prefixes cost the referenced vertex's distance plus the prefix's metric. Prefixes
//   with the NU bit are left out ("SHOULD NOT be included in the routing calculation"); prefixes
//   with the LA bit (the router's own address, often a /128) are ordinary prefixes.
// - Next hops (4.8.2): the neighbor's link-local address from its Link LSA on the link: the one
//   it sends with Link State ID its interface ID there (the neighbor interface ID of a
//   point-to-point link; its own interface ID on a LAN). A network the calculating router is on
//   is reached over the link alone, with no address. `out` is the calculating router's own
//   interface ID.
//
// Readings of the RFC, kept here so they can be revisited:
// - The link back from a router is any link of the same kind to the calculating side (RFC 2328's
//   rule); its interface IDs are not required to match, as 4.8.1 does not ask for it. Parallel
//   point-to-point links stay apart all the same, each its own arc with its own metric and
//   next hop.
// - An intra-area-prefix LSA is used when its advertising router is the referenced advertising
//   router (A.4.10 describes no other form); one that references another router's LSA is left
//   out with a note.
// - Link LSAs have link-local flooding scope (A.4.9): only routers on a link hold them. A next
//   hop whose Link LSA is not in the database has no address (null), which the page explains;
//   it never makes a destination unreachable.
//
// Not modelled, with a note and a limit, as in spf.ts: virtual links, two LSAs with the same
// Link State ID from one router.
import { capital } from '../format';
import { type Area, type Note, areaArcs, noteLinks, noteUnreached, unreachedIn } from './area';
import {
	type NextHop,
	type Offer,
	type Reached,
	type Route,
	idText,
	routeSet,
	routerKey,
	shortestTree,
} from './paths';
import { type ExternalLsa, MAX_AGE, type SpfResult, type SummaryLsa } from './spf';
import { type Lsdb, type Table, type Version, routingTableOf } from './table';

// One link of a router LSA. iface: this router's interface ID; neighborIface and neighbor: the
// neighbor's (on a LAN, the DR's) interface ID and router ID.
export interface Link3 {
	kind: 'p2p' | 'transit' | 'virtual';
	iface: number;
	neighborIface: number;
	neighbor: bigint;
	metric: number;
}

export interface RouterLsa3 {
	// The advertising router's router ID.
	id: bigint;
	// The Link State ID: one router may send several router LSAs.
	lsid: number;
	age?: number;
	abr?: boolean;
	asbr?: boolean;
	// Options: false when the output says the bit is clear.
	v6?: boolean;
	r?: boolean;
	links: Link3[];
}

export interface NetworkLsa3 {
	// The DR's router ID (the advertising router) and its interface ID on the link (the Link
	// State ID).
	dr: bigint;
	iface: number;
	age?: number;
	attached: bigint[];
}

export interface Prefix3 {
	network: bigint;
	length: number;
	metric: number;
	nu?: boolean;
	la?: boolean;
	// An NSSA prefix's P bit (propagate).
	p?: boolean;
}

export interface IntraPrefixLsa {
	adv: bigint;
	lsid: number;
	age?: number;
	// The vertex its prefixes belong to: a router (by its router ID) or a network (by its DR's
	// router ID and interface ID).
	ref: { kind: 'router'; id: bigint } | { kind: 'network'; dr: bigint; iface: number };
	prefixes: Prefix3[];
}

export interface LinkLsa {
	adv: bigint;
	// The advertising router's interface ID on the link.
	iface: number;
	age?: number;
	linkLocal: bigint;
}

export interface Database3 {
	routers: RouterLsa3[];
	networks: NetworkLsa3[];
	prefixes: IntraPrefixLsa[];
	links: LinkLsa[];
	// Inter-area-prefix (as type 3), inter-area-router (as type 4, id the destination router ID)
	// and NSSA LSAs, for table.ts.
	summaries?: SummaryLsa[];
	asbrSummaries?: SummaryLsa[];
	nssa?: ExternalLsa[];
}

export const network3Key = (dr: bigint, iface: number) => `n:${idText(dr)}/${iface}`;
export const vertex3Name = (key: string) => {
	if (key.startsWith('r:')) return `router ${key.slice(2)}`;
	const [dr, iface] = key.slice(2).split('/');
	return `the network of DR ${dr}, interface ${iface}`;
};

// A router's LSAs read as one: links joined, bits and options from the smallest Link State ID.
export interface Router3 {
	id: bigint;
	abr: boolean;
	asbr: boolean;
	v6: boolean;
	r: boolean;
	links: Link3[];
}

// The routers of an area, each LSA at MaxAge left out, with notes and limits for what is left
// out. Exported for table.ts and the what-if.
export function routersOf(db: Database3, notes: Note[] = [], limits: string[] = []): Map<bigint, Router3> {
	const byRouter = new Map<bigint, RouterLsa3[]>();
	for (const lsa of db.routers) {
		if ((lsa.age ?? 0) >= MAX_AGE) {
			notes.push({ kind: 'max-age', about: [routerKey(lsa.id)], text: `Router ${idText(lsa.id)}’s router LSA ${lsa.lsid} is at MaxAge (being flushed), so it is left out.` });
			continue;
		}
		byRouter.set(lsa.id, [...(byRouter.get(lsa.id) ?? []), lsa]);
	}
	const routers = new Map<bigint, Router3>();
	for (const [id, list] of byRouter) {
		const ids = list.map((l) => l.lsid);
		const twice = ids.filter((x, i) => ids.indexOf(x) !== i);
		if (twice.length) {
			const reason = `router ${idText(id)} has two router LSAs with Link State ID ${twice[0]}`;
			notes.push({ kind: 'duplicate', about: [routerKey(id)], text: `${capital(reason)}. Which one it uses is not modelled, so neither is used.` });
			limits.push(reason);
			list.splice(0, list.length, ...list.filter((l) => !twice.includes(l.lsid)));
			if (!list.length) continue;
		}
		const sorted = [...list].sort((a, b) => a.lsid - b.lsid);
		const first = sorted[0];
		routers.set(id, { id, abr: !!first.abr, asbr: !!first.asbr, v6: first.v6 !== false, r: first.r !== false, links: sorted.flatMap((l) => l.links) });
	}
	return routers;
}

// A router with either bit clear is not reached (RFC 5340 4.8.1), unless it is the root.
const usable = (r: Router3) => r.v6 && r.r;

export function spf3(db: Database3, rootId: bigint): SpfResult {
	const root = routerKey(rootId);
	const notes: Note[] = [];
	const limits: string[] = [];
	const result = (error?: string): SpfResult => ({ root, error, tree: [], routes: [], unreached: [], notes, limits });

	const routers = routersOf(db, notes, limits);
	const networks = new Map<string, NetworkLsa3>();
	const seenNetworks = new Map<string, number>();
	for (const n of db.networks) {
		const key = network3Key(n.dr, n.iface);
		if ((n.age ?? 0) >= MAX_AGE) {
			notes.push({ kind: 'max-age', about: [key], text: `The LSA of ${vertex3Name(key)} is at MaxAge (being flushed), so it is left out.` });
			continue;
		}
		seenNetworks.set(key, (seenNetworks.get(key) ?? 0) + 1);
		networks.set(key, n);
	}
	for (const [key, count] of seenNetworks) {
		if (count < 2) continue;
		networks.delete(key);
		const reason = `${vertex3Name(key)} has ${count} LSAs`;
		notes.push({ kind: 'duplicate', about: [key], text: `${capital(reason)}. Which one is used is not modelled, so neither is used.` });
		limits.push(reason);
	}

	const rootRouter = routers.get(rootId);
	if (!rootRouter) return result(`The database holds no router LSA for ${idText(rootId)}.`);

	const area: Area<Link3> = {
		routers,
		networks,
		networkOf: (link) => network3Key(link.neighbor, link.neighborIface),
		nameOf: vertex3Name,
		usable: (id) => id === rootId || usable(routers.get(id)!),
		notes,
		limits,
	};
	for (const r of routers.values()) {
		noteLinks(r, area, 'every link');
		if (r.id !== rootId && !usable(r))
			notes.push({
				kind: 'not-transit',
				about: [routerKey(r.id)],
				text: `Router ${idText(r.id)} has the ${[!r.v6 ? 'V6' : '', !r.r ? 'R' : ''].filter(Boolean).join(' and ')} bit clear, so links to it are ignored (RFC 5340 4.8.1) and it is not reached.`,
			});
	}
	const routerAt = new Map([...routers.values()].map((r) => [routerKey(r.id), r]));

	// The link-local address a router sends in its Link LSA on the interface with this ID.
	const linkLocal = (router: bigint, iface: number): bigint | null =>
		db.links.find((l) => l.adv === router && l.iface === iface && (l.age ?? 0) < MAX_AGE)?.linkLocal ?? null;
	const hop = (router: bigint | null, address: bigint | null, out: number | null): NextHop => ({
		router,
		address,
		out: out === null ? null : BigInt(out),
		family: 6,
	});

	const tree = shortestTree<Link3>({
		root,
		arcs: areaArcs(area),
		fromRoot: (edge) => {
			if (edge.to.startsWith('n:')) return [hop(null, null, edge.link.iface)];
			const w = routerAt.get(edge.to)!;
			return [hop(w.id, linkLocal(w.id, edge.link.neighborIface), edge.link.iface)];
		},
		fromRootLan: (lan, edge) => {
			const n = networks.get(lan)!;
			const own = rootRouter.links.find((l) => l.kind === 'transit' && l.neighbor === n.dr && l.neighborIface === n.iface);
			const w = routerAt.get(edge.to)!;
			return [hop(w.id, linkLocal(w.id, edge.link.iface), own?.iface ?? null)];
		},
	});

	// Prefixes, from the intra-area-prefix LSAs of the vertices in the tree.
	const reached = new Map(tree.map((t) => [t.key, t]));
	const routes = routeSet();
	const prefixLsas = db.prefixes.filter((p) => (p.age ?? 0) < MAX_AGE);
	const orderOf = (p: IntraPrefixLsa) => (p.ref.kind === 'network' ? 0 : 1);
	for (const lsa of [...prefixLsas].sort((a, b) => orderOf(a) - orderOf(b))) {
		const refAdv = lsa.ref.kind === 'router' ? lsa.ref.id : lsa.ref.dr;
		const key = lsa.ref.kind === 'router' ? routerKey(lsa.ref.id) : network3Key(lsa.ref.dr, lsa.ref.iface);
		if (refAdv !== lsa.adv) {
			if (!notes.some((n) => n.kind === 'missing' && n.about.length === 1 && n.about[0] === key))
				notes.push({ kind: 'missing', about: [key], text: `Router ${idText(lsa.adv)}’s intra-area-prefix LSA ${lsa.lsid} refers to ${vertex3Name(key)}, which another router advertises, so its prefixes are not used.` });
			continue;
		}
		const at = reached.get(key);
		if (!at) continue;
		for (const p of lsa.prefixes) {
			if (p.nu) continue;
			const connected = key === root;
			routes.offer(6, p.network, p.length, lsa.ref.kind === 'network' ? 'transit' : 'stub', key, at.cost + p.metric, connected ? [hop(null, null, null)] : at.nextHops);
		}
	}
	for (const lsa of db.prefixes)
		if ((lsa.age ?? 0) >= MAX_AGE)
			notes.push({ kind: 'max-age', about: [routerKey(lsa.adv)], text: `Router ${idText(lsa.adv)}’s intra-area-prefix LSA ${lsa.lsid} is at MaxAge (being flushed), so its prefixes are left out.` });

	const unreached = unreachedIn(area, tree);
	// A router with a bit clear has its own note, on why.
	noteUnreached(unreached.filter((key) => !notes.some((n) => n.kind === 'not-transit' && n.about[0] === key)), area, rootId);

	return { root, tree, routes: routes.routes(), unreached, notes, limits };
}

// The routers of each area, read once per database (the sweep asks many times).
const routerCache = new WeakMap<Database3, Map<bigint, Router3>>();
const routersCached = (db: Database3) => {
	let r = routerCache.get(db);
	if (!r) routerCache.set(db, (r = routersOf(db)));
	return r;
};

// OSPFv3 for table.ts: IPv6 prefixes, this file's tree, a forwarding address owned by the router
// that advertises it with the LA bit, and RFC1583Compatibility off (RFC 5340 4.8.5).
export const OSPFV3: Version<Database3> = {
	family: 6,
	tree: spf3,
	owner: (dbs, address) =>
		dbs.flatMap((d) => d.prefixes).find((p) => p.ref.kind === 'router' && p.prefixes.some((x) => x.la && x.network === address))?.adv ?? null,
	router: (db, id) => routersCached(db).get(id),
	rfc1583Off: true,
};

export const routingTable3 = (lsdb: Lsdb<Database3>, root: bigint): Table => routingTableOf(lsdb, root, OSPFV3);

export type { NextHop, Offer, Reached, Route };
