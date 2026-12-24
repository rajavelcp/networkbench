// The calculating router's OSPF routing table, from the areas of the pasted database it is in:
// intra-area routes from each area's shortest-path tree (spf.ts), inter-area routes from summary
// LSAs, and routes outside the AS from AS external (type 5) and NSSA external (type 7) LSAs.
//
// Sources: RFC 2328, "OSPF Version 2": 16.2 (inter-area routes), 16.4 (AS external routes) and
// 16.4.1 (choosing between paths to an ASBR); RFC 3101, "The OSPF Not-So-Stubby Area (NSSA)
// Option", 2.5 (type 7 routes).
//
// What it does, step by step:
// - Intra-area routes: each area's tree, from spf.ts. A prefix in two areas' trees keeps the
//   cheaper; at the same cost their next hops are joined, as 16.1 joins equal stub routes.
// - Inter-area routes (16.2): from the summary LSAs of the area the router is in, or, when it is
//   in more than one area (an area border router), of the backbone alone. An LSA is used only
//   when it is not at MaxAge, its metric is not LSInfinity, the router did not originate it, and
//   its advertising router is reached in the area and says it is an area border router (the B
//   bit). Its cost is the distance to that router plus the LSA's metric; equal costs join next
//   hops. A prefix with an intra-area route takes no inter-area one. Type 4 summary LSAs give the
//   routes to ASBRs the same way, and only for an ASBR with no intra-area route.
// - The route to an ASBR: an intra-area route to a router whose LSA says it is an ASBR (the E
//   bit), or an inter-area one from a type 4 summary. When the ASBR is reached in more than one
//   area, 16.4.1 chooses by RFC1583Compatibility: with it, the cheapest; without it, the
//   cheapest through a non-backbone area first. That setting is not in the database (Cisco's
//   "compatible rfc1583"), so where the two choices differ the external routes through the ASBR
//   are not modelled, with the reason. Equal costs go to the largest area ID, as 16.4.1 says.
// - External routes (16.4): an LSA is used when it is not at MaxAge, its metric is not
//   LSInfinity, the router did not originate it, and its ASBR has a route. A non-zero forwarding
//   address must fall in an intra-area or inter-area route (the longest match); traffic then goes
//   that way, and the distance is that route's cost. A reading: when that route is one of the
//   router's own networks, the forwarding address itself is the next hop (its owner named when a
//   router LSA lists the address), not "connected". Type 1: the distance plus the metric. Type 2:
//   the metric, the distance breaking ties. Intra- and inter-area routes come first, then type 1,
//   then type 2; equal routes join next hops.
// - Type 7 (RFC 3101 2.5): as type 5, within its NSSA: the ASBR and a forwarding address are
//   looked up among the NSSA's intra-area routes only. Shown as N1 and N2.
// - Which areas hold the type 5 LSAs: a stub area or an NSSA holds none, and the database does
//   not say which areas are stub areas. The page passes the areas of the router the output was
//   taken on, less those with type 7 LSAs (`externalsIn`); a router in none of them gets no
//   external routes from type 5, with a limit.
//
// Not modelled, with the reason, never guessed:
// - A type 5 and a type 7 route to one prefix that are otherwise equal: RFC 3101's preference
//   between them is not modelled. A prefix with any external route that cannot be decided (an
//   ASBR path depending on RFC1583Compatibility) is not modelled as a whole, unless an intra-area
//   or inter-area route makes the external ones moot.
// - An area border router not in the backbone: which summaries it uses (RFC 3509, Cisco's
//   behavior) is not modelled; its inter-area and external routes are left out, with a limit.
// - Area ranges configured on the calculating router: a summary inside one of its active ranges
//   is ignored by the router (16.2), and ranges are configuration, not in the database. Said in a
//   note when the router is an area border router.
// - Virtual links (16.3): spf.ts already marks the result incomplete.
//
// The version (`Version`) gives the family of the prefixes, each area's tree, and the router that
// owns a forwarding address; the rules above are the same for OSPFv3 (RFC 5340 4.8.3 to 4.8.5,
// which keep RFC 2328's), so `routingTableOf` serves both and `routingTable` is OSPFv2's.
import { capital } from '../format';
import { formatAddress } from '../ip';
import { type Family, inPrefix, joinHops, prefixMask, prefixText as anyPrefixText } from './paths';
import { type Database, type ExternalLsa, MAX_AGE, type NextHop, type SpfResult, type SummaryLsa, idText, spf } from './spf';

// LSInfinity (RFC 2328 appendix B): a summary or external metric meaning "unreachable".
export const LS_INFINITY = 0xffffff;
export const BACKBONE = 0n;

// What the table reads from an area's database, in either version.
export interface AreaLsas {
	routers: { id: bigint; abr?: boolean; asbr?: boolean }[];
	summaries?: SummaryLsa[];
	asbrSummaries?: SummaryLsa[];
	nssa?: ExternalLsa[];
}

export interface TableArea<D extends AreaLsas = Database> {
	id: bigint;
	// As the output writes it ("0", "0.0.0.1").
	name?: string;
	db: D;
}

export interface Lsdb<D extends AreaLsas = Database> {
	areas: TableArea<D>[];
	// Type 5 LSAs, the same in every area that holds them.
	externals: ExternalLsa[];
	// The areas known to hold the type 5 LSAs; every area without type 7 LSAs when not given.
	externalsIn?: bigint[];
}

export type RouteType = 'intra' | 'inter' | 'E1' | 'E2' | 'N1' | 'N2';

// A way a prefix was offered, the losing ones included: by which router, of what type, at what
// cost.
export interface TableOffer {
	type: RouteType;
	// The advertising router (area border router or ASBR), null for an intra-area route.
	by: bigint | null;
	cost: number;
	// Type 2: the distance to the ASBR or forwarding address, which breaks ties.
	distance: number | null;
}

export interface TableRoute {
	family: Family;
	network: bigint;
	length: number;
	type: RouteType;
	// The area whose tree carries the route; null for a type 5 route.
	area: bigint | null;
	// Type 2: the external metric; otherwise the whole cost.
	cost: number;
	// Type 1 and 2: the distance to the ASBR or forwarding address.
	distance: number | null;
	nextHops: NextHop[];
	// The routers it is learned from: area border routers for an inter-area route, ASBRs for an
	// external one; empty for an intra-area route.
	via: bigint[];
	// A non-zero forwarding address the route goes to.
	forward: bigint | null;
	offers: TableOffer[];
}

// A summary or external LSA the table does not use, and why.
export interface Unused {
	prefix: string;
	kind: 'summary' | 'asbr-summary' | 'external' | 'nssa';
	by: bigint;
	area: bigint | null;
	reason: string;
}

// A prefix the table cannot decide without something the database does not hold.
export interface Undecided {
	prefix: string;
	reason: string;
}

export interface Table {
	root: bigint;
	error?: string;
	// Each area the router is in, by area ID, with its tree.
	trees: Map<bigint, SpfResult>;
	routes: TableRoute[];
	unused: Unused[];
	undecided: Undecided[];
	notes: string[];
	// Why the table may miss routes, with the trees' own limits.
	limits: string[];
}

// An OSPFv2 prefix as text.
export const prefixText = (network: bigint, length: number) => anyPrefixText(network, length, 4);
export const areaText = (id: bigint) => (id < 256n ? id.toString() : idText(id));

const isType1 = (t: RouteType) => t === 'E1' || t === 'N1';
// Negative: a is preferred; 0: equal (next hops join).
function prefer(a: { type: RouteType; cost: number; distance: number | null }, b: { type: RouteType; cost: number; distance: number | null }) {
	const rank = (t: RouteType) => (t === 'intra' ? 0 : t === 'inter' ? 1 : isType1(t) ? 2 : 3);
	if (rank(a.type) !== rank(b.type)) return rank(a.type) - rank(b.type);
	if (a.cost !== b.cost) return a.cost - b.cost;
	if (rank(a.type) === 3) return (a.distance ?? 0) - (b.distance ?? 0);
	return 0;
}

interface AsbrRoute {
	area: bigint;
	cost: number;
	nextHops: NextHop[];
	inter: boolean;
}

// What a version gives the table.
export interface Version<D extends AreaLsas> {
	family: Family;
	// The area's shortest-path tree and intra-area routes from the router.
	tree(db: D, root: bigint): SpfResult;
	// The router whose interface holds a forwarding address, from every pasted area, if known.
	owner(dbs: D[], address: bigint): bigint | null;
	// A router's bits in the area, read as the version reads them.
	router(db: D, id: bigint): { abr?: boolean; asbr?: boolean } | undefined;
	// OSPFv3 acts as if RFC1583Compatibility were disabled (RFC 5340 4.8.5), so where OSPFv2
	// cannot tell without the setting, it can.
	rfc1583Off: boolean;
}

export const OSPFV2: Version<Database> = {
	family: 4,
	tree: spf,
	owner: (dbs, address) =>
		dbs.flatMap((d) => d.routers).find((r) => r.links.some((l) => (l.kind === 'p2p' || l.kind === 'transit') && l.address === address))?.id ?? null,
	router: (db, id) => db.routers.find((r) => r.id === id),
	rfc1583Off: false,
};

export const routingTable = (lsdb: Lsdb, root: bigint): Table => routingTableOf(lsdb, root, OSPFV2);

// Another path of the same cost: its next hops, and the router that advertises it.
function joinPath(into: { nextHops: NextHop[]; via: bigint[] }, nextHops: NextHop[], by: bigint) {
	joinHops(into.nextHops, nextHops);
	if (!into.via.includes(by)) into.via.push(by);
}

export function routingTableOf<D extends AreaLsas>(lsdb: Lsdb<D>, root: bigint, version: Version<D>): Table {
	const { family } = version;
	const prefixText = (network: bigint, length: number) => anyPrefixText(network, length, family);
	const mask = (length: number) => prefixMask(length, family);
	const contains = (network: bigint, length: number, address: bigint) => inPrefix(address, network, length, family);
	const table: Table = { root, trees: new Map(), routes: [], unused: [], undecided: [], notes: [], limits: [] };
	const attached = lsdb.areas.filter((a) => version.router(a.db, root));
	if (!attached.length) return { ...table, error: `Router ${idText(root)} has no router LSA in the pasted database.` };
	const name = (id: bigint) => lsdb.areas.find((a) => a.id === id)?.name ?? areaText(id);
	for (const a of attached) {
		const t = version.tree(a.db, root);
		if (t.error) return { ...table, error: t.error };
		table.trees.set(a.id, t);
		table.limits.push(...t.limits);
	}
	const isAbr = attached.length > 1;
	const rootLsa = version.router(attached[0].db, root)!;
	if (rootLsa.abr && !isAbr)
		table.limits.push(`router ${idText(root)} is an area border router and only area ${name(attached[0].id)} of its areas was pasted, so routes it learns in its other areas are missing`);
	if (isAbr || rootLsa.abr)
		table.notes.push(`Router ${idText(root)} is an area border router: area ranges configured on it are not in the database, and it ignores a summary that falls in one of its own active ranges.`);

	// Intra-area routes, keyed by prefix.
	const byPrefix = new Map<string, TableRoute>();
	const offersOf = new Map<string, TableOffer[]>();
	const offer = (prefix: string, o: TableOffer) => offersOf.set(prefix, [...(offersOf.get(prefix) ?? []), o]);
	// Each area's own intra-area routes, for type 7 lookups.
	const intraIn = new Map<bigint, TableRoute[]>();
	for (const [area, t] of table.trees) {
		const own: TableRoute[] = [];
		for (const r of t.routes) {
			const prefix = prefixText(r.network, r.length);
			const route: TableRoute = { family, network: r.network & mask(r.length), length: r.length, type: 'intra', area, cost: r.cost, distance: null, nextHops: [...r.nextHops], via: [], forward: null, offers: [] };
			own.push(route);
			offer(prefix, { type: 'intra', by: null, cost: r.cost, distance: null });
			const have = byPrefix.get(prefix);
			if (!have || r.cost < have.cost) byPrefix.set(prefix, { ...route, nextHops: [...route.nextHops] });
			else if (r.cost === have.cost) joinHops(have.nextHops, r.nextHops);
		}
		intraIn.set(area, own);
	}

	const reachedIn = (area: bigint, id: bigint) => table.trees.get(area)?.tree.find((v) => v.key === `r:${idText(id)}`);
	const lsaOf = (area: bigint, id: bigint) => {
		const db = lsdb.areas.find((a) => a.id === area)?.db;
		return db ? version.router(db, id) : undefined;
	};

	// Inter-area routes (16.2), from the backbone alone when the router is an area border router.
	let summaryAreas = attached;
	if (isAbr) {
		summaryAreas = attached.filter((a) => a.id === BACKBONE);
		if (!summaryAreas.length) {
			table.limits.push(`router ${idText(root)} is in areas ${attached.map((a) => name(a.id)).join(' and ')} but not the backbone, and which summaries it then uses is not modelled`);
		}
	}
	for (const a of attached) {
		if (summaryAreas.includes(a)) continue;
		const reason = summaryAreas.length
			? `an area border router uses the backbone’s summaries only, not area ${name(a.id)}’s`
			: 'which summaries an area border router outside the backbone uses is not modelled';
		for (const s of a.db.summaries ?? []) if (s.adv !== root) table.unused.push({ prefix: prefixText(s.id, s.length), kind: 'summary', by: s.adv, area: a.id, reason });
		for (const s of (a.db.asbrSummaries ?? []).filter((x) => x.adv !== root)) table.unused.push({ prefix: `${idText(s.id)}/32`, kind: 'asbr-summary', by: s.adv, area: a.id, reason });
	}
	// Why a summary from `s.adv` cannot be used, or the distance and next hops to its router.
	const throughBorder = (s: SummaryLsa, area: bigint): string | { cost: number; nextHops: NextHop[] } => {
		if ((s.age ?? 0) >= MAX_AGE) return 'it is at MaxAge (being flushed)';
		if (s.nu) return 'its prefix has the NU bit (no unicast), so it is left out of the calculation';
		if (s.metric >= LS_INFINITY) return 'its metric is LSInfinity (unreachable)';
		const v = reachedIn(area, s.adv);
		if (!v) return `its advertising router ${idText(s.adv)} is not reached in area ${name(area)}`;
		if (!lsaOf(area, s.adv)?.abr) return `its advertising router ${idText(s.adv)} does not say it is an area border router (no B bit)`;
		return { cost: v.cost + s.metric, nextHops: v.nextHops };
	};
	const inter = new Map<string, TableRoute>();
	const asbrInter = new Map<bigint, AsbrRoute & { via: bigint[] }>();
	for (const a of summaryAreas) {
		for (const s of a.db.summaries ?? []) {
			if (s.adv === root) continue;
			const prefix = prefixText(s.id, s.length);
			const how = throughBorder(s, a.id);
			if (typeof how === 'string') {
				table.unused.push({ prefix, kind: 'summary', by: s.adv, area: a.id, reason: how });
				continue;
			}
			offer(prefix, { type: 'inter', by: s.adv, cost: how.cost, distance: null });
			if (byPrefix.has(prefix)) continue;
			const have = inter.get(prefix);
			if (!have || how.cost < have.cost)
				inter.set(prefix, { family, network: s.id & mask(s.length), length: s.length, type: 'inter', area: a.id, cost: how.cost, distance: null, nextHops: [...how.nextHops], via: [s.adv], forward: null, offers: [] });
			else if (how.cost === have.cost) joinPath(have, how.nextHops, s.adv);
		}
		for (const s of a.db.asbrSummaries ?? []) {
			if (s.adv === root || s.id === root) continue;
			const how = throughBorder(s, a.id);
			if (typeof how === 'string') {
				table.unused.push({ prefix: `${idText(s.id)}/32`, kind: 'asbr-summary', by: s.adv, area: a.id, reason: how });
				continue;
			}
			const have = asbrInter.get(s.id);
			if (!have || how.cost < have.cost) asbrInter.set(s.id, { area: a.id, cost: how.cost, nextHops: [...how.nextHops], inter: true, via: [s.adv] });
			else if (how.cost === have.cost) joinPath(have, how.nextHops, s.adv);
		}
	}
	for (const [prefix, r] of inter) byPrefix.set(prefix, r);

	// The route to an ASBR, or why there is none or it cannot be chosen.
	const asbrRoute = (id: bigint): AsbrRoute | string => {
		const intra: AsbrRoute[] = [];
		for (const a of attached) {
			const v = reachedIn(a.id, id);
			if (v && lsaOf(a.id, id)?.asbr) intra.push({ area: a.id, cost: v.cost, nextHops: v.nextHops, inter: false });
		}
		if (!intra.length) {
			const viaSummary = asbrInter.get(id);
			if (viaSummary) return viaSummary;
			if (attached.some((a) => reachedIn(a.id, id))) return `${idText(id)} does not say it is an ASBR (no E bit)`;
			return `its ASBR ${idText(id)} is not reached, in an area or through a type 4 summary`;
		}
		// 16.4.1: the cheapest, equal costs to the largest area ID; without RFC1583Compatibility,
		// paths through non-backbone areas first.
		const best = (list: AsbrRoute[]) => [...list].sort((x, y) => x.cost - y.cost || (y.area > x.area ? 1 : y.area < x.area ? -1 : 0))[0];
		const compatible = best(intra);
		const nonBackbone = intra.filter((r) => r.area !== BACKBONE);
		const strict = best(nonBackbone.length ? nonBackbone : intra);
		if (version.rfc1583Off) return strict;
		if (compatible !== strict)
			return `its ASBR ${idText(id)} is reached in areas ${name(compatible.area)} and ${name(strict.area)}, and which path the router takes depends on RFC1583Compatibility (Cisco’s “compatible rfc1583”), which is not in the database`;
		return compatible;
	};

	// The router whose interface holds an address, from the links of every pasted area.
	const ownerOf = (address: bigint) => version.owner(lsdb.areas.map((a) => a.db), address);
	// The longest intra- or inter-area match for a forwarding address, from `routes`.
	const lookup = (routes: Iterable<TableRoute>, address: bigint) => {
		let found: TableRoute | null = null;
		for (const r of routes) if ((r.type === 'intra' || r.type === 'inter') && contains(r.network, r.length, address) && (!found || r.length > found.length)) found = r;
		return found;
	};

	interface Candidate {
		type: RouteType;
		network: bigint;
		length: number;
		cost: number;
		distance: number;
		nextHops: NextHop[];
		by: bigint;
		area: bigint | null;
		asbrArea: bigint;
		forward: bigint | null;
		lsa: 5 | 7;
	}
	const externalType = (lsa: ExternalLsa, kind: 5 | 7): RouteType => (kind === 5 ? (lsa.type === 1 ? 'E1' : 'E2') : lsa.type === 1 ? 'N1' : 'N2');
	const externals = new Map<string, Candidate[]>();
	const undecided = new Map<string, string>();
	const consider = (lsa: ExternalLsa, kind: 5 | 7, area: bigint | null) => {
		const prefix = prefixText(lsa.network, lsa.length);
		const skip = (reason: string) => {
			table.unused.push({ prefix, kind: kind === 5 ? 'external' : 'nssa', by: lsa.adv, area, reason });
		};
		if (lsa.adv === root) return;
		if ((lsa.age ?? 0) >= MAX_AGE) return skip('it is at MaxAge (being flushed)');
		if (lsa.nu) return skip('its prefix has the NU bit (no unicast), so it is left out of the calculation');
		if (lsa.metric >= LS_INFINITY) return skip('its metric is LSInfinity (unreachable)');
		let to: { cost: number; nextHops: NextHop[]; area: bigint } | string;
		if (kind === 7) {
			const v = reachedIn(area!, lsa.adv);
			to = v && lsaOf(area!, lsa.adv)?.asbr
				? { cost: v.cost, nextHops: v.nextHops, area: area! }
				: v
					? `its advertising router ${idText(lsa.adv)} does not say it is an ASBR (no E bit)`
					: `its ASBR ${idText(lsa.adv)} is not reached in area ${name(area!)}`;
		} else to = asbrRoute(lsa.adv);
		const moot = byPrefix.has(prefix);
		if (typeof to === 'string') {
			if (moot) return skip(`an ${byPrefix.get(prefix)!.type === 'intra' ? 'intra-area' : 'inter-area'} route is preferred`);
			if (to.includes('RFC1583')) undecided.set(prefix, `${capital(to)}.`);
			return skip(to);
		}
		let distance = to.cost;
		let nextHops = to.nextHops;
		let forward: bigint | null = null;
		if (lsa.forward !== 0n) {
			const via = kind === 7 ? lookup(intraIn.get(area!) ?? [], lsa.forward) : lookup(byPrefix.values(), lsa.forward);
			if (!via) return skip(`its forwarding address ${formatAddress(lsa.forward, family)} is in no ${kind === 7 ? `intra-area route of area ${name(area!)}` : 'intra-area or inter-area route'}`);
			distance = via.cost;
			nextHops = via.nextHops.map((h) => (h.router === null ? { ...h, router: ownerOf(lsa.forward), address: lsa.forward } : h));
			forward = lsa.forward;
		}
		const type = externalType(lsa, kind);
		const cost = lsa.type === 1 ? distance + lsa.metric : lsa.metric;
		offer(prefix, { type, by: lsa.adv, cost, distance: lsa.type === 2 ? distance : null });
		if (moot) return;
		const c: Candidate = { type, network: lsa.network & mask(lsa.length), length: lsa.length, cost, distance, nextHops, by: lsa.adv, area: kind === 7 ? area : null, asbrArea: to.area, forward, lsa: kind };
		externals.set(prefix, [...(externals.get(prefix) ?? []), c]);
	};
	if (isAbr && !attached.some((a) => a.id === BACKBONE)) {
		for (const lsa of lsdb.externals) table.unused.push({ prefix: prefixText(lsa.network, lsa.length), kind: 'external', by: lsa.adv, area: null, reason: 'the routes of an area border router outside the backbone are not modelled' });
	} else {
		const holding = lsdb.externalsIn ?? lsdb.areas.filter((a) => !(a.db.nssa ?? []).length).map((a) => a.id);
		const withType5 = attached.filter((a) => holding.includes(a.id) && !(a.db.nssa ?? []).length);
		if (withType5.length) for (const lsa of lsdb.externals) consider(lsa, 5, null);
		else if (attached.every((a) => (a.db.nssa ?? []).length)) {
			for (const lsa of lsdb.externals) table.unused.push({ prefix: prefixText(lsa.network, lsa.length), kind: 'external', by: lsa.adv, area: null, reason: `area ${attached.map((a) => name(a.id)).join(' and ')} is an NSSA, which holds no type 5 LSAs` });
		} else if (lsdb.externals.length) {
			table.limits.push(`whether area ${attached.map((a) => name(a.id)).join(' or ')} holds the type 5 LSAs (a stub area or NSSA holds none) is not known, so no routes from them are shown`);
			for (const lsa of lsdb.externals) table.unused.push({ prefix: prefixText(lsa.network, lsa.length), kind: 'external', by: lsa.adv, area: null, reason: `it is not known whether area ${attached.map((a) => name(a.id)).join(' or ')} holds type 5 LSAs` });
		}
		for (const a of attached) for (const lsa of a.db.nssa ?? []) consider(lsa, 7, a.id);
	}

	for (const [prefix, reason] of undecided) table.undecided.push({ prefix, reason });
	for (const [prefix, list] of externals) {
		if (undecided.has(prefix)) continue;
		const sorted = [...list].sort(prefer);
		let best = sorted.filter((c) => prefer(c, sorted[0]) === 0);
		if (new Set(best.map((c) => c.lsa)).size > 1) {
			table.undecided.push({ prefix, reason: `Type 5 and type 7 routes to ${prefix} are equal, and RFC 3101’s choice between them is not modelled.` });
			continue;
		}
		// Without RFC1583Compatibility, 16.4 (6) prefers an ASBR reached through a non-backbone area
		// among otherwise equal paths: only an area border router can see both kinds.
		if (isAbr && new Set(best.map((c) => c.asbrArea === BACKBONE)).size > 1 && version.rfc1583Off) best = best.filter((c) => c.asbrArea !== BACKBONE);
		else if (isAbr && new Set(best.map((c) => c.asbrArea === BACKBONE)).size > 1) {
			table.undecided.push({ prefix, reason: `Equal routes to ${prefix} reach their ASBRs through the backbone and another area, and which the router keeps depends on RFC1583Compatibility (Cisco’s “compatible rfc1583”), which is not in the database.` });
			continue;
		}
		const [first] = best;
		const route: TableRoute = { family, network: first.network, length: first.length, type: first.type, area: first.area, cost: first.cost, distance: first.distance, nextHops: [], via: [], forward: best.length === 1 ? first.forward : null, offers: [] };
		for (const c of best) joinPath(route, c.nextHops, c.by);
		byPrefix.set(prefix, route);
	}

	const byType = (t: RouteType) => ['intra', 'inter', 'E1', 'E2', 'N1', 'N2'].indexOf(t);
	table.routes = [...byPrefix.entries()]
		.map(([prefix, r]) => ({ ...r, offers: (offersOf.get(prefix) ?? []).sort((x, y) => prefer(x, y)) }))
		.sort((x, y) => byType(x.type) - byType(y.type) || (x.network < y.network ? -1 : x.network > y.network ? 1 : x.length - y.length));
	return table;
}
