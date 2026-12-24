// AS neighbours for IP WHOIS: reads RIPEstat's asn-neighbours answer into one row per AS, ranked
// by the routes RIS saw with each adjacency, per address family.
//
// What RIPEstat's documentation says (asn-neighbours, read 2026-11-21):
// - type "left" or "right" is the neighbour's position in the AS path with respect to the queried
//   AS. Left is the side nearer the RIS peer (upstream side), right the side nearer the origin.
// - type "uncertain" is a left neighbour seen only as a direct peer of a RIS route collector:
//   RIS's own peering with it could make it look like a neighbour.
//   The data shows more than that (checked 2026-11-21 against RIPEstat's list of RIS peers): an
//   AS that is itself a RIS peer has its own downstreams marked uncertain too (AS6939: 7,895,
//   most also "right", such as AS3, which is no RIS peer). So the page reads "uncertain" as an
//   adjacency at the start of a path, where either AS is the RIS peer.
// - v4_peers and v6_peers are the IPv4 and IPv6 routes with this neighbour relationship seen by
//   RIS peers (a route seen by three peers counts three times).
//
// The same AS can be listed several times, once per type (AS13335 in November 2026: 2,545 rows,
// 1,539 ASes). Its rows are merged, and their routes added up. For some large ASes RIPEstat
// leaves the route counts out (AS6939 in November 2026, with 19,587 rows): such an AS has
// `routes: null` and is listed after the counted ones, by AS number, never given a guessed rank.
// Nothing here says whether two ASes peer or buy transit; the data shows only adjacency.

export type Family = 4 | 6;
export type Position = 'upstream' | 'downstream' | 'uncertain';

export interface Neighbour {
	asn: number;
	positions: Position[]; // in the order upstream, downstream, uncertain
	routes: Record<Family, number> | null; // null when RIPEstat gave no counts for one of its rows
	// The same routes split by position (null with `routes`). An AS seen mostly on one side and a
	// little on the other (AS174 to AS9009: 405,228 IPv4 routes upstream, 2,888 downstream) must
	// not look as if both weighed the same.
	byPosition: Partial<Record<Position, Record<Family, number>>> | null;
}

export interface PositionShare {
	position: Position;
	routes: number;
	share: string; // "99%", "<1%", ">99%"; empty when it is the only position
}

export interface NeighbourTable {
	neighbours: Neighbour[]; // busiest first (IPv4 and IPv6 together), then by AS number
	ranked: boolean; // whether any AS has route counts
	counts: Record<Family, number>; // ASes with routes in each family
	skipped: number; // rows that were not understood
}

export interface NeighbourFilter {
	family?: Family; // only ASes with routes in this family, ranked by them
	position?: Position;
	// The start of an AS number, with or without "AS". Holder names are not searched: the page
	// loads them only for the rows on screen, so a name search would miss most of the list.
	query?: string;
}

const MAX_ASN = 4294967295;
const POSITIONS: Position[] = ['upstream', 'downstream', 'uncertain'];
const TYPE_POSITION: Record<string, Position> = { left: 'upstream', right: 'downstream', uncertain: 'uncertain' };

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
const total = (n: Neighbour) => (n.routes ? n.routes[4] + n.routes[6] : -1);

// Busiest first by `score`; ASes without counts last; ties by AS number.
const byRoutes = (score: (n: Neighbour) => number) => (a: Neighbour, b: Neighbour) => score(b) - score(a) || a.asn - b.asn;

export function readNeighbours(data: unknown): NeighbourTable {
	const rows = (data as { neighbours?: unknown } | null)?.neighbours;
	const merged = new Map<number, { positions: Set<Position>; routes: Partial<Record<Position, Record<Family, number>>> | null }>();
	let skipped = 0;
	for (const row of Array.isArray(rows) ? rows : []) {
		const { asn, type, v4_peers, v6_peers } = (row ?? {}) as Record<string, unknown>;
		const position = typeof type === 'string' ? TYPE_POSITION[type] : undefined;
		if (typeof asn !== 'number' || !Number.isInteger(asn) || asn < 1 || asn > MAX_ASN || !position) {
			skipped++;
			continue;
		}
		let entry = merged.get(asn);
		if (!entry) merged.set(asn, (entry = { positions: new Set(), routes: {} }));
		entry.positions.add(position);
		// One row without counts leaves the AS without a total: adding up the rest would undercount.
		if (entry.routes && isCount(v4_peers) && isCount(v6_peers)) {
			const before = entry.routes[position] ?? { 4: 0, 6: 0 };
			entry.routes[position] = { 4: before[4] + v4_peers, 6: before[6] + v6_peers };
		} else entry.routes = null;
	}
	const neighbours: Neighbour[] = [...merged].map(([asn, { positions, routes }]) => {
		const sum = (family: Family) => Object.values(routes ?? {}).reduce((total, r) => total + r[family], 0);
		return { asn, positions: POSITIONS.filter((p) => positions.has(p)), routes: routes && { 4: sum(4), 6: sum(6) }, byPosition: routes };
	});
	neighbours.sort(byRoutes(total));
	return {
		neighbours,
		ranked: neighbours.some((n) => n.routes),
		counts: { 4: neighbours.filter((n) => n.routes && n.routes[4] > 0).length, 6: neighbours.filter((n) => n.routes && n.routes[6] > 0).length },
		skipped,
	};
}

// The rows to show. With a family, only ASes with routes in it, ranked by those routes; an
// unranked table has no family to go by, so the family is then ignored.
export function filterNeighbours(table: NeighbourTable, { family, position, query }: NeighbourFilter = {}): Neighbour[] {
	let list = table.neighbours;
	if (family && table.ranked) list = list.filter((n) => n.routes && n.routes[family] > 0).sort(byRoutes((n) => n.routes![family]));
	// In a family's list, a position counts only if routes of that family were seen there.
	if (position) list = list.filter((n) => (family && table.ranked ? (n.byPosition?.[position]?.[family] ?? 0) > 0 : n.positions.includes(position)));
	const q = (query ?? '').trim().toLowerCase();
	if (q) {
		const number = /^(as)?\s*(\d+)$/.exec(q)?.[2];
		list = number ? list.filter((n) => String(n.asn).startsWith(number)) : [];
	}
	return list;
}

// An AS's positions in one family, most routes first, each with its share of the AS's routes.
// Positions without routes of that family are left out. Without counts, the positions alone.
export function positionShares(n: Neighbour, family?: Family): PositionShare[] {
	if (!n.byPosition || !n.routes || !family) return n.positions.map((position) => ({ position, routes: 0, share: '' }));
	const total = n.routes[family];
	const list = n.positions
		.map((position) => ({ position, routes: n.byPosition![position]?.[family] ?? 0 }))
		.filter((p) => p.routes > 0)
		.sort((a, b) => b.routes - a.routes || POSITIONS.indexOf(a.position) - POSITIONS.indexOf(b.position));
	if (list.length < 2) return list.map((p) => ({ ...p, share: '' }));
	return list.map((p) => {
		const percent = (100 * p.routes) / total;
		const share = percent < 1 ? '<1%' : percent > 99 && percent < 100 ? '>99%' : `${Math.round(percent)}%`;
		return { ...p, share };
	});
}
