// What-if for the OSPF path and failure explainer: a database with links or routers taken away or
// a cost changed, as the other routers would see it, what that changes for each route, and every
// single failure tried in turn and ranked.
//
// How a change reaches the database, so the calculation sees what the routers would:
// - A link between two routers taken away: both ends' point-to-point links to each other go, and
//   with them each end's stub network for the link's subnet (a router stops advertising the
//   subnet of an interface that is down). Parallel links between the two go together.
// - A router's link to a LAN taken away: its transit link goes, and the network LSA no longer
//   lists it.
// - A router taken away: its router LSA goes, every network LSA stops listing it, and its
//   neighbors' point-to-point links to it go with their stub networks for those links.
// - A cost changed: the router's links toward the neighbor or LAN take the new cost, and for a
//   point-to-point link so does its stub network for the link's subnet, as Cisco advertises the
//   interface's cost for both. Only that end changes: each end of a link has its own cost.
//
// A reading, kept here so it can be revisited: when the DR's own link to a LAN goes, another
// router becomes DR and the network LSA is reissued under the new DR's address. The routes
// through the LAN are the same either way, so the LSA keeps its ID here.
//
// The version's own reading of a change, its database and its names come from an `Adapter`: `V2`
// here for OSPFv2, `V3` in whatif3.ts for OSPFv3. What is compared, swept and ranked is the
// same for both.
import { type Family, inPrefix, keyId, prefixText } from './paths';
import { type Database, type NextHop, type RouterLink, type RouterLsa, type SpfResult, hopKey, networkKey, routerKey, vertexName } from './spf';
import { type AreaLsas, type Lsdb, OSPFV2, type RouteType, type Table, type Version, routingTableOf } from './table';

export type Change =
	// a and b are vertex keys ("r:192.0.2.1", "n:203.0.113.4"): a link between two routers, or a
	// router's link to a LAN. iface (OSPFv3): router a's interface ID, for one of parallel links.
	| { kind: 'link'; a: string; b: string; iface?: number }
	| { kind: 'router'; id: string }
	// Router `from`'s cost for its links toward `to` (a router or a LAN); iface as for a link.
	| { kind: 'cost'; from: string; to: string; metric: number; iface?: number };

// What the what-if, the view and the sweep need from a version.
export interface Adapter<D extends AreaLsas> {
	version: 2 | 3;
	table: Version<D>;
	// Each router once, in the database's order, with its bits.
	routers(db: D): { id: bigint; abr?: boolean; asbr?: boolean }[];
	apply(db: D, changes: Change[]): D;
	failures(db: D, root: bigint): Change[];
	label(c: Change, db: D): string;
	// A LAN's prefix, when the database gives one; null otherwise.
	lanPrefix(db: D, key: string): string | null;
	// A vertex in a note's words, from its key alone.
	vertexName(key: string): string;
	// Each link end a router lists toward a router or a LAN, with its cost.
	links(db: D): { from: string; to: string; metric: number; iface?: number; neighborIface?: number }[];
	// Each router a network LSA lists.
	members(db: D): { network: string; router: string }[];
	// The prefixes the area's routers and LANs advertise.
	advertised(db: D): string[];
}

export type ImpactKind = 'unreachable' | 'gone' | 'cost-up' | 'cost-down' | 'fewer' | 'more' | 'moved';

// A route as compared: its type and, for type 2, the distance to the ASBR or forwarding address,
// which also make it better or worse.
export interface Compared {
	cost: number;
	nextHops: NextHop[];
	type: RouteType;
	distance: number | null;
}

export interface Impact {
	prefix: string;
	kind: ImpactKind;
	before: Compared;
	// null: no longer reached.
	after: Compared | null;
}

const prefixOf = (network: bigint, length: number, family: Family = 4) => prefixText(network, length, family);
const covers = (l: RouterLink, address: bigint) => l.kind === 'stub' && l.length < 32 && inPrefix(address, l.network, l.length, 4);

// A router without its point-to-point links to `neighbor`, and the stub networks of those links.
function withoutLinksTo(r: RouterLsa, neighbor: bigint): RouterLsa {
	const gone = r.links.filter((l) => (l.kind === 'p2p' || l.kind === 'virtual') && l.neighbor === neighbor);
	if (!gone.length) return r;
	const addresses = gone.map((l) => (l as { address: bigint }).address);
	return { ...r, links: r.links.filter((l) => !gone.includes(l) && !addresses.some((a) => covers(l, a))) };
}

export function applyChanges(db: Database, changes: Change[]): Database {
	let routers = db.routers.map((r) => ({ ...r, links: [...r.links] }));
	let networks = db.networks.map((n) => ({ ...n, attached: [...n.attached] }));
	for (const c of changes) {
		if (c.kind === 'router') {
			const id = keyId(c.id);
			routers = routers.filter((r) => r.id !== id).map((r) => withoutLinksTo(r, id));
			networks = networks.map((n) => ({ ...n, attached: n.attached.filter((x) => x !== id) }));
		} else if (c.kind === 'link') {
			const [a, b] = [c.a, c.b];
			if (a.startsWith('r:') && b.startsWith('r:')) {
				const [x, y] = [keyId(a), keyId(b)];
				routers = routers.map((r) => (r.id === x ? withoutLinksTo(r, y) : r.id === y ? withoutLinksTo(r, x) : r));
			} else {
				const [router, network] = a.startsWith('r:') ? [keyId(a), keyId(b)] : [keyId(b), keyId(a)];
				routers = routers.map((r) => (r.id === router ? { ...r, links: r.links.filter((l) => !(l.kind === 'transit' && l.dr === network)) } : r));
				networks = networks.map((n) => (n.id === network ? { ...n, attached: n.attached.filter((x) => x !== router) } : n));
			}
		} else {
			const from = keyId(c.from);
			const to = keyId(c.to);
			const toRouter = c.to.startsWith('r:');
			routers = routers.map((r) => {
				if (r.id !== from) return r;
				const changed = r.links.filter((l) => (toRouter ? l.kind === 'p2p' && l.neighbor === to : l.kind === 'transit' && l.dr === to));
				const addresses = changed.map((l) => (l as { address: bigint }).address);
				return {
					...r,
					links: r.links.map((l) =>
						changed.includes(l) || (toRouter && addresses.some((a) => covers(l, a))) ? { ...l, metric: c.metric } : l,
					),
				};
			});
		}
	}
	return { ...db, routers, networks };
}

// Every prefix the areas advertise: the routers' and LANs' own, summaries and external routes.
function advertised<D extends AreaLsas>(adapter: Adapter<D>, lsdb: Lsdb<D>): Set<string> {
	const f = adapter.table.family;
	const all = new Set<string>();
	for (const { db } of lsdb.areas) {
		for (const p of adapter.advertised(db)) all.add(p);
		for (const x of db.summaries ?? []) all.add(prefixOf(x.id, x.length, f));
		for (const x of db.nssa ?? []) all.add(prefixOf(x.network, x.length, f));
	}
	for (const x of lsdb.externals) all.add(prefixOf(x.network, x.length, f));
	return all;
}

const rank = (r: Compared) => [r.type === 'intra' ? 0 : r.type === 'inter' ? 1 : r.type.endsWith('1') ? 2 : 3, r.cost, r.type.endsWith('2') ? (r.distance ?? 0) : 0];
// Negative: a is better.
function better(a: Compared, b: Compared) {
	const [x, y] = [rank(a), rank(b)];
	return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

// What changed for each route reached before: gone (no longer advertised at all), unreachable,
// costing more or less (a worse or better type counts so, as does a type 2 route's distance),
// fewer or more equal-cost next hops, or other next hops at the same cost. Routes that did not
// change, and those either side cannot decide, are left out.
function diff(before: Map<string, Compared>, after: Map<string, Compared>, still: Set<string>, undecided: Set<string>): Impact[] {
	const impacts: Impact[] = [];
	for (const [prefix, b] of before) {
		if (undecided.has(prefix)) continue;
		const a = after.get(prefix);
		if (!a) {
			impacts.push({ prefix, kind: still.has(prefix) ? 'unreachable' : 'gone', before: b, after: null });
			continue;
		}
		const order = better(a, b);
		if (order !== 0 || a.type !== b.type) {
			impacts.push({ prefix, kind: order > 0 ? 'cost-up' : 'cost-down', before: b, after: a });
			continue;
		}
		const was = new Set(b.nextHops.map(hopKey));
		const is = new Set(a.nextHops.map(hopKey));
		if (was.size === is.size && [...was].every((h) => is.has(h))) continue;
		const kind: ImpactKind = [...is].every((h) => was.has(h)) ? 'fewer' : [...was].every((h) => is.has(h)) ? 'more' : 'moved';
		impacts.push({ prefix, kind, before: b, after: a });
	}
	return impacts;
}

const intra = (r: { cost: number; nextHops: NextHop[] }): Compared => ({ cost: r.cost, nextHops: r.nextHops, type: 'intra', distance: null });

// One area's intra-area routes before and after.
export function compare(before: SpfResult, after: SpfResult, afterDb: Database): Impact[] {
	const map = (r: SpfResult) => new Map(r.routes.map((x) => [prefixOf(x.network, x.length, x.family), intra(x)]));
	return diff(map(before), map(after), advertised(V2, { areas: [{ id: 0n, db: afterDb }], externals: [] }), new Set());
}

// The whole routing table before and after.
export function compareTablesWith<D extends AreaLsas>(adapter: Adapter<D>, before: Table, after: Table, afterLsdb: Lsdb<D>): Impact[] {
	const map = (t: Table) => new Map(t.routes.map((x) => [prefixOf(x.network, x.length, x.family), { cost: x.cost, nextHops: x.nextHops, type: x.type, distance: x.distance }]));
	const undecided = new Set([...before.undecided, ...after.undecided].map((u) => u.prefix));
	return diff(map(before), map(after), advertised(adapter, afterLsdb), undecided);
}
export const compareTables = (before: Table, after: Table, afterLsdb: Lsdb): Impact[] => compareTablesWith(V2, before, after, afterLsdb);

// The database with one area's LSAs replaced.
export const withArea = <D extends AreaLsas>(lsdb: Lsdb<D>, area: bigint, db: D): Lsdb<D> => ({ ...lsdb, areas: lsdb.areas.map((a) => (a.id === area ? { ...a, db } : a)) });

// Every link and router that could fail: each pair of routers joined both ways, each router's
// link to a LAN that lists it, and each router but the one calculating.
export function failures(db: Database, root: bigint): Change[] {
	const ids = new Set(db.routers.map((r) => r.id));
	const pairs = new Set<string>();
	const changes: Change[] = [];
	for (const r of db.routers) {
		for (const l of r.links) {
			if (l.kind === 'p2p' && ids.has(l.neighbor)) {
				const other = db.routers.find((x) => x.id === l.neighbor)!;
				if (!other.links.some((m) => m.kind === 'p2p' && m.neighbor === r.id)) continue;
				const [a, b] = [routerKey(r.id), routerKey(l.neighbor)].sort();
				if (pairs.has(`${a} ${b}`)) continue;
				pairs.add(`${a} ${b}`);
				changes.push({ kind: 'link', a, b });
			} else if (l.kind === 'transit') {
				const n = db.networks.find((x) => x.id === l.dr);
				const k = `${routerKey(r.id)} ${networkKey(l.dr)}`;
				if (!n || !n.attached.includes(r.id) || pairs.has(k)) continue;
				pairs.add(k);
				changes.push({ kind: 'link', a: routerKey(r.id), b: networkKey(l.dr) });
			}
		}
	}
	for (const r of db.routers) if (r.id !== root) changes.push({ kind: 'router', id: routerKey(r.id) });
	return changes;
}

export interface FailureRow {
	change: Change;
	unreachable: number;
	costUp: number;
	// Same cost, fewer equal-cost next hops.
	fewer: number;
	// Routes that are no longer advertised at all: the failed router's own, the failed link's
	// subnet. Expected, so not ranked.
	gone: number;
}

export interface Sweep {
	rows: FailureRow[];
	// Failures that change no route.
	unchanged: number;
	// Whether the result may miss paths (the engine's limits), so "unreachable" is "not reached".
	incomplete: boolean;
}

// Each single failure in one area in turn, ranked by the routes it makes unreachable, then those
// that cost more, then those left with fewer equal-cost paths, over the router's whole table.
export function sweepTableWith<D extends AreaLsas>(adapter: Adapter<D>, lsdb: Lsdb<D>, area: bigint, root: bigint): Sweep {
	const before = routingTableOf(lsdb, root, adapter.table);
	const db = lsdb.areas.find((a) => a.id === area)!.db;
	const rows: FailureRow[] = [];
	let unchanged = 0;
	for (const change of adapter.failures(db, root)) {
		const after = withArea(lsdb, area, adapter.apply(db, [change]));
		const impacts = compareTablesWith(adapter, before, routingTableOf(after, root, adapter.table), after);
		const count = (...kinds: ImpactKind[]) => impacts.filter((i) => kinds.includes(i.kind)).length;
		const row = { change, unreachable: count('unreachable'), costUp: count('cost-up'), fewer: count('fewer', 'moved'), gone: count('gone') };
		if (row.unreachable + row.costUp + row.fewer === 0) unchanged++;
		else rows.push(row);
	}
	rows.sort((a, b) => b.unreachable - a.unreachable || b.costUp - a.costUp || b.fewer - a.fewer);
	return { rows, unchanged, incomplete: before.limits.length > 0 };
}
export const sweepTable = (lsdb: Lsdb, area: bigint, root: bigint): Sweep => sweepTableWith(V2, lsdb, area, root);

// One area alone.
export const sweep = (db: Database, root: bigint): Sweep => sweepTable({ areas: [{ id: 0n, db }], externals: [] }, 0n, root);

// A change in words, with a vertex's name and, where a link needs one, the interface it is on.
export function changeWords(c: Change, name: (key: string) => string, on: (from: string, to: string, iface?: number) => string = () => ''): string {
	if (c.kind === 'router') return `router ${c.id.slice(2)}`;
	if (c.kind === 'cost') return `${name(c.from)}’s cost toward ${name(c.to)}${on(c.from, c.to, c.iface)}, set to ${c.metric}`;
	if (c.a.startsWith('r:') && c.b.startsWith('r:')) return `the link between ${name(c.a)} and ${name(c.b)}${on(c.a, c.b, c.iface)}`;
	const [router, lan] = c.a.startsWith('r:') ? [c.a, c.b] : [c.b, c.a];
	return `${name(router)}’s link to ${name(lan)}`;
}

// For OSPFv2: "the link between 192.0.2.1 and 192.0.2.2".
export function changeLabel(c: Change, db: Database): string {
	const name = (key: string) => {
		if (key.startsWith('r:')) return key.slice(2);
		const n = db.networks.find((x) => networkKey(x.id) === key);
		return `the LAN ${n ? prefixOf(n.id, n.length) : key.slice(2)}`;
	};
	return changeWords(c, name);
}

const onIface = (c: Change) => (c.kind !== 'router' && c.iface !== undefined ? ` ${c.iface}` : '');
export const changeKey = (c: Change) => (c.kind === 'router' ? `router ${c.id}` : c.kind === 'link' ? `link ${c.a} ${c.b}${onIface(c)}` : `cost ${c.from} ${c.to}${onIface(c)}`);

// OSPFv2: this file's reading of a change, its names, and the router and network LSAs' links.
export const V2: Adapter<Database> = {
	version: 2,
	table: OSPFV2,
	routers: (db) => db.routers,
	apply: applyChanges,
	failures,
	label: changeLabel,
	lanPrefix: (db, key) => {
		const n = db.networks.find((x) => networkKey(x.id) === key);
		return n ? prefixOf(n.id, n.length) : null;
	},
	vertexName,
	links: (db) =>
		db.routers.flatMap((r) =>
			r.links.flatMap((l) =>
				l.kind === 'p2p' ? [{ from: routerKey(r.id), to: routerKey(l.neighbor), metric: l.metric }] : l.kind === 'transit' ? [{ from: routerKey(r.id), to: networkKey(l.dr), metric: l.metric }] : [],
			),
		),
	members: (db) => db.networks.flatMap((n) => n.attached.map((id) => ({ network: networkKey(n.id), router: routerKey(id) }))),
	advertised: (db) => [
		...db.routers.flatMap((r) => r.links.flatMap((l) => (l.kind === 'stub' ? [prefixOf(l.network, l.length)] : []))),
		...db.networks.map((n) => prefixOf(n.id, n.length)),
	],
};

// The worker's side: the sweep for a database and a root, or an error. version 3: OSPFv3, whose
// adapter the worker passes in (whatif3.ts).
export interface SweepRequest {
	lsdb: Lsdb<AreaLsas>;
	area: bigint;
	root: bigint;
	version?: 2 | 3;
}
export type SweepResult = { kind: 'sweep'; sweep: Sweep } | { kind: 'error'; message: string };
