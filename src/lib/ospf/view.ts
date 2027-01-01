// What the OSPF path and failure explainer shows, built from the parsed database and the engine's
// result: the headline, the routes with their next hops and the paths that lost, the routers, the
// notes, the drawing's layout and the paths to a chosen route. The page only draws it; the tests
// in tests/ospf-view.test.ts pin it.
//
// Both versions are drawn the same way: what is OSPFv2's or OSPFv3's own comes from the version's
// `Adapter` (whatif.ts, whatif3.ts). `explain` is OSPFv2's; `explainWith` takes the adapter.
import { formatAddress } from '../ip';
import { listed, plural } from '../format';
import type { ParseNote } from './database-text';
import { type Family, hopAddress, hopOut, prefixMask, prefixText as anyPrefixText } from './paths';
import { type Database, type NextHop, type Offer, type Reached, type SpfResult, type ExternalLsa, idText, routerKey } from './spf';
import { type AreaLsas, type Lsdb, type RouteType, type Table, type TableOffer, type TableRoute, areaText, routingTableOf } from './table';
import { type Adapter, type Change, type Compared, type ImpactKind, type Sweep, V2, changeKey, compareTablesWith, withArea } from './whatif';

// What the view reads from either version's parser.
export interface ParsedLike<D extends AreaLsas> {
	routerId: bigint | null;
	areas: { name: string; id: bigint; db: D }[];
	externals: ExternalLsa[];
	notes: ParseNote[];
	limits: string[];
	problems: string[];
}

export interface ViewOptions {
	// The area's number, as a decimal string; the first area when not given.
	area?: string;
	// The router to calculate from, as a router ID; the router the output was taken on when not
	// given.
	root?: string;
	// maximum-paths, when the visitor gives it; null: not given, so nothing is said about how
	// many equal-cost paths are installed.
	maximumPaths?: number | null;
	// The route whose paths are drawn and written out, as its prefix.
	selected?: string | null;
	// Links or routers taken away and costs changed, in the order they were made.
	changes?: Change[];
}

export interface Choice {
	value: string;
	label: string;
}

export interface Message {
	text: string;
	tone?: 'ok' | 'warn' | 'bad';
}

export interface HopRow {
	// The neighbor's address, "connected", or "not known".
	nextHop: string;
	// The neighbor's router ID, empty when connected.
	router: string;
	// The calculating router's own interface address, empty for its own stub networks.
	out: string;
}

export interface RouteRow {
	prefix: string;
	// Cisco's code for the route's type: "O", "O IA", "O E1", "O E2", "O N1", "O N2".
	code: string;
	// A type 2 route's metric; otherwise the whole cost.
	cost: number;
	// How the cost is made up, for an external route: "type 2; 15 to the ASBR".
	costNote: string | null;
	hops: HopRow[];
	// The routers (or the network) it is reached from at its cost; for a route from another area or
	// outside the AS, the routers that advertise it.
	from: string[];
	kind: 'transit' | 'stub' | 'inter' | 'external';
	// The ways it was reached that lost, in words, cheapest first.
	lost: string[];
	// Said when there are more equal-cost paths than maximum-paths.
	limited: string | null;
}

export interface RouterRow {
	id: string;
	cost: number | null;
	hops: HopRow[];
	flags: string[];
	lost: string[];
}

export interface ImpactRow {
	prefix: string;
	kind: ImpactKind;
	// The change in a few words: "cost more", "fewer paths".
	what: string;
	before: string;
	after: string;
}

export interface WhatIfView {
	// The changes made, in words, with the key that names each to the page.
	changes: { key: string; label: string }[];
	// What can be taken away (a link or a router), each value a Change as JSON.
	fail: Choice[];
	// The link ends whose cost can be changed, each value { from, to } as JSON.
	costs: Choice[];
	summary: string | null;
	impacts: ImpactRow[];
}

export interface GraphNode {
	key: string;
	kind: 'router' | 'network';
	label: string;
	// The cost from the root, "root", or "not reached".
	sub: string;
	x: number;
	y: number;
	root: boolean;
	reached: boolean;
	// On a path to the chosen route.
	onPath: boolean;
	// Taken away in the what-if.
	removed: boolean;
}

export interface Point {
	x: number;
	y: number;
}

export interface GraphEdge {
	from: string;
	to: string;
	// Cubic curves end to end: a start, then two control points and an end for each. Between
	// neighboring columns it runs from the right of one box to the left of the next; within a
	// column it bulges to the right; past a column it runs in a lane of its own above the boxes,
	// and up or down to a box between the columns, so it crosses none.
	curve: Point[];
	// Each end's cost toward the other (null where that end has no link, or a network's 0).
	costs: [number | null, number | null];
	// Where each cost is drawn: on the curve, near the end it belongs to.
	labels: [Point | null, Point | null];
	// A link of the shortest-path tree.
	tree: boolean;
	// On a path to the chosen route.
	onPath: boolean;
	// Listed by one end only, so not used.
	oneWay: boolean;
	// Taken away in the what-if.
	removed: boolean;
	// Each end's cost, whether the what-if changed it.
	changed: [boolean, boolean];
}

export interface GraphLayout {
	width: number;
	height: number;
	// Every box's width: NODE.width, or wider for a long name.
	nodeWidth: number;
	nodes: GraphNode[];
	edges: GraphEdge[];
}

export interface OspfView {
	problems: string[];
	areas: Choice[];
	area: string | null;
	routers: Choice[];
	root: string | null;
	headline: Message | null;
	messages: Message[];
	routes: RouteRow[];
	routerRows: RouterRow[];
	// Lines and things the parser did not read.
	notReadNotes: string[];
	graph: GraphLayout | null;
	// The chosen route and its paths, one sentence each.
	selected: string | null;
	paths: string[];
	// More paths than are written out.
	morePaths: number;
	// Summary and external LSAs the table does not use, each with why.
	unused: string[];
	whatIf: WhatIfView | null;
}

// width is the narrowest box; char is one character of the 12px mono name, pad its room each side.
export const NODE = { width: 120, height: 42, columnGap: 84, rowGap: 22, margin: 10, char: 7.2, pad: 8 } as const;
// The height of a lane above the boxes, for links that skip a column: room for a 12px cost.
export const LANE = 16;
// The room between the lowest lane's band and the boxes.
const LANE_CLEAR = 8;
// The step between the lines that run up or down between two columns, beside the boxes.
const TRACK = 8;
// Past this many links on one side of a box, their curves would merge at it and no cost could be
// told from the next, so they leave as one line that branches at each neighbor's row.
export const FAN = 8;
// The most links a neighbor may have on that side for it, such as a leaf's to its spines: every
// other one's costs then stand clear of the next's.
const BRANCHES = 5;
// How much farther apart two columns move the first time a cost between them finds no free place
// (each time after that a little more), and how many times at most.
const SPREAD = 28;
const SPREADS = 20;
// Paths written out for a chosen route; equal-cost paths can multiply.
export const MAX_PATHS = 8;

function hopRow(h: NextHop): HopRow {
	const out = hopOut(h) ?? '';
	// A forwarding address on the router's own network whose owner is not known.
	if (h.router === null && h.address !== null) return { nextHop: hopAddress(h)!, router: '', out };
	if (h.router === null) return { nextHop: 'connected', router: '', out };
	return { nextHop: hopAddress(h) ?? 'not known', router: idText(h.router), out };
}

export const explain = (parsed: ParsedLike<Database>, options: ViewOptions = {}): OspfView => explainWith(V2, parsed, options);

export function explainWith<D extends AreaLsas>(adapter: Adapter<D>, parsed: ParsedLike<D>, options: ViewOptions = {}): OspfView {
	const family = adapter.table.family;
	const prefixOf = (network: bigint, length: number) => anyPrefixText(network, length, family);
	const prefixText = prefixOf;
	const empty: OspfView = {
		problems: parsed.problems,
		areas: [],
		area: null,
		routers: [],
		root: null,
		headline: null,
		messages: [],
		routes: [],
		routerRows: [],
		notReadNotes: parsed.notes.map((n) => (n.line === null ? n.text : `Line ${n.line}: ${n.text.replace(/^Line \d+ was not read: /, 'not read: ')}`)),
		graph: null,
		selected: null,
		paths: [],
		morePaths: 0,
		unused: [],
		whatIf: null,
	};
	if (parsed.problems.length || !parsed.areas.length) return empty;

	const areas = parsed.areas.map((a) => ({ value: a.id.toString(), label: `Area ${a.name}` }));
	const area = parsed.areas.find((a) => a.id.toString() === options.area) ?? parsed.areas[0];
	const db = area.db;
	const own = parsed.routerId;
	const lsas = adapter.routers(db);
	const routers = lsas.map((r) => {
		const tags = [r.id === own ? 'this router' : '', r.abr ? 'ABR' : '', r.asbr ? 'ASBR' : ''].filter(Boolean);
		return { value: idText(r.id), label: tags.length ? `${idText(r.id)} (${tags.join(', ')})` : idText(r.id) };
	});
	const rootText =
		routers.find((r) => r.value === options.root)?.value ??
		(own !== null && lsas.some((r) => r.id === own) ? idText(own) : routers[0]?.value);
	if (!rootText) return { ...empty, areas, area: area.id.toString(), problems: [`Area ${area.name} has no router LSAs.`] };
	const rootId = lsas.find((r) => idText(r.id) === rootText)!.id;
	const lsdb = lsdbOf(parsed);
	const before = adapter.table.tree(db, rootId);
	if (before.error) return { ...empty, areas, area: area.id.toString(), routers, root: rootText, problems: [before.error] };
	// The calculating router itself cannot be taken away.
	const changes = (options.changes ?? []).filter((c) => !(c.kind === 'router' && c.id === routerKey(rootId)));
	const afterDb = changes.length ? adapter.apply(db, changes) : db;
	const afterLsdb = changes.length ? withArea(lsdb, area.id, afterDb) : lsdb;
	const beforeTable = routingTableOf(lsdb, rootId, adapter.table);
	const table = changes.length ? routingTableOf(afterLsdb, rootId, adapter.table) : beforeTable;
	if (table.error) return { ...empty, areas, area: area.id.toString(), routers, root: rootText, problems: [table.error] };
	const result = table.trees.get(area.id)!;

	const reached = new Map(result.tree.map((t) => [t.key, t]));
	const name = (key: string) => {
		if (key.startsWith('r:')) return key.slice(2);
		const p = adapter.lanPrefix(db, key);
		return p ? `the network ${p}` : adapter.vertexName(key);
	};
	const lostWords = (offers: Offer[], best: number, verb: string) =>
		offers
			.filter((o) => o.cost > best)
			.map((o) => `${verb} ${name(o.from)}, at ${o.cost}: ${o.cost - best} more.`);

	const mp = options.maximumPaths ?? null;
	const limitedWords = (hops: NextHop[]) => {
		const routed = hops.filter((h) => h.router !== null || h.address !== null).length;
		return mp !== null && routed > mp
			? `${plural(routed, 'equal-cost path')}, and maximum-paths is ${mp}: the router installs ${mp}, and Cisco does not document which.`
			: null;
	};
	const byPrefix = new Map(table.routes.map((r) => [prefixText(r.network, r.length), r]));
	const routes: RouteRow[] = [];
	// The drawn area's own routes first, in the order the tree reached them.
	for (const r of result.routes) {
		const prefix = prefixOf(r.network, r.length);
		const t = byPrefix.get(prefix);
		if (!t || t.type !== 'intra' || routes.some((x) => x.prefix === prefix)) continue;
		const vertex = r.kind === 'transit' ? reached.get(r.from[0]) : undefined;
		const lost = vertex
			? lostWords(vertex.offers, vertex.cost, 'Also reached through')
			: lostWords(r.offers, r.cost, 'Also advertised by');
		routes.push({
			prefix,
			code: 'O',
			cost: t.cost,
			costNote: null,
			hops: t.nextHops.map(hopRow),
			from: r.from.map(name),
			kind: r.kind,
			lost: [...lost, ...otherOffers(t)],
			limited: limitedWords(t.nextHops),
		});
	}
	for (const t of table.routes) {
		const prefix = prefixText(t.network, t.length);
		if (routes.some((x) => x.prefix === prefix)) continue;
		routes.push({
			prefix,
			code: CODES[t.type],
			cost: t.cost,
			costNote: costNote(t),
			hops: t.nextHops.map(hopRow),
			from: t.via.map(idText),
			kind: t.type === 'intra' ? 'stub' : t.type === 'inter' ? 'inter' : 'external',
			lost: [...(t.type === 'intra' && t.area !== null && t.area !== area.id ? [`In area ${areaName(lsdb, t.area)}.`] : []), ...otherOffers(t)],
			limited: limitedWords(t.nextHops),
		});
	}

	const afterRouters = adapter.routers(afterDb);
	const routerRows: RouterRow[] = lsas.map((r) => {
		const t = reached.get(routerKey(r.id));
		const away = !afterRouters.some((x) => x.id === r.id);
		return {
			id: idText(r.id),
			cost: t ? t.cost : null,
			hops: t ? t.nextHops.map(hopRow) : [],
			flags: [r.id === rootId ? 'calculating' : '', r.abr ? 'ABR' : '', r.asbr ? 'ASBR' : '', away ? 'taken away' : ''].filter(Boolean),
			lost: t ? lostWords(t.offers, t.cost, 'Also reached through') : [],
		};
	});

	const ecmp = routes.filter((r) => r.hops.filter((h) => h.nextHop !== 'connected').length > 1).length;
	const here = `in area ${area.name}`;
	const counts = new Map<string, number>();
	for (const t of table.routes) {
		const k = t.type === 'intra' ? `in area ${areaName(lsdb, t.area!)}` : t.type === 'inter' ? 'inter-area' : 'external';
		counts.set(k, (counts.get(k) ?? 0) + 1);
	}
	const parts = [...counts].sort(([a], [b]) => Number(b === here) - Number(a === here)).map(([k, n]) => `${n} ${k}`);
	const headline: Message = {
		text: `From ${rootText}${rootId === own ? ', the router the output was taken on' : ''}: ${plural(routes.length, 'route')}${counts.size < 2 && !table.routes.some((t) => t.type !== 'intra') ? ` ${here}` : ` (${listed(parts)})`}${ecmp ? `, ${ecmp} with equal-cost paths` : ''}.`,
	};
	const messages: Message[] = [];
	const limits = [...new Set([...parsed.limits, ...table.limits])];
	if (limits.length) messages.push({ tone: 'warn', text: `The result may miss paths, as ${limits.join('; ')}.` });
	for (const n of result.notes) messages.push({ text: n.text, tone: n.kind === 'max-metric' || n.kind === 'max-age' ? undefined : 'warn' });
	for (const u of table.undecided) messages.push({ tone: 'warn', text: `Not modelled: ${u.reason}` });
	for (const n of table.notes) messages.push({ text: n });
	// OSPFv3 next hops are link-local addresses from Link LSAs, which only routers on a link hold.
	const unknown = adapter.version === 3 ? routes.filter((r) => r.hops.some((h) => h.nextHop === 'not known')).length : 0;
	if (unknown)
		messages.push({
			text: `${plural(unknown, 'route')} ${unknown === 1 ? 'has' : 'have'} a next hop without an address: an OSPFv3 next hop is the neighbor’s link-local address, from its Link LSA, which only the routers on that link hold. ${rootId === own ? 'Paste “show ipv6 ospf database link” too.' : `The database was taken on ${own === null ? 'another router' : idText(own)}, so it holds that router’s links’ Link LSAs, not ${rootText}’s.`}`,
		});

	const selected = options.selected && routes.some((r) => r.prefix === options.selected) ? options.selected : null;
	const chosen = selected ? byPrefix.get(selected)! : null;
	const { paths, more, onPath } = chosen ? pathsFor(chosen, selected!, result, table, afterDb, name, family) : { paths: [], more: 0, onPath: new Set<string>() };

	return {
		...empty,
		areas,
		area: area.id.toString(),
		routers,
		root: rootText,
		headline,
		messages,
		routes,
		routerRows,
		graph: layout(adapter, db, before, result, onPath, afterDb),
		selected,
		paths,
		morePaths: more,
		unused: table.unused.map((u) => {
			const what = { summary: 'Summary', 'asbr-summary': 'ASBR summary for', external: 'External route', nssa: 'NSSA external route' }[u.kind];
			const target = u.kind === 'asbr-summary' ? u.prefix.replace(/\/32$/, '') : u.prefix;
			return `${what} ${target} from ${idText(u.by)}${u.area !== null && parsed.areas.length > 1 ? ` in area ${areaName(lsdb, u.area)}` : ''}: not used, as ${u.reason}.`;
		}),
		whatIf: whatIfView(adapter, db, afterDb, beforeTable, table, afterLsdb, rootId, changes),
	};
}

// The parsed database as the routing table reads it. Type 5 LSAs are taken to be in the areas of
// the router the output was taken on, less its NSSAs (see table.ts).
export function lsdbOf<D extends AreaLsas>(parsed: ParsedLike<D>): Lsdb<D> {
	const own = parsed.routerId;
	return {
		areas: parsed.areas.map((a) => ({ id: a.id, name: a.name, db: a.db })),
		externals: parsed.externals,
		externalsIn: own === null ? undefined : parsed.areas.filter((a) => a.db.routers.some((r) => r.id === own) && !(a.db.nssa ?? []).length).map((a) => a.id),
	};
}

const CODES: Record<RouteType, string> = { intra: 'O', inter: 'O IA', E1: 'O E1', E2: 'O E2', N1: 'O N1', N2: 'O N2' };
const TYPE_WORDS: Record<RouteType, string> = {
	intra: 'an intra-area route',
	inter: 'an inter-area route',
	E1: 'a type 1 external route',
	E2: 'a type 2 external route',
	N1: 'a type 1 NSSA route',
	N2: 'a type 2 NSSA route',
};
const areaName = <D extends AreaLsas>(lsdb: Lsdb<D>, id: bigint) => lsdb.areas.find((a) => a.id === id)?.name ?? areaText(id);
const isType2 = (t: RouteType) => t === 'E2' || t === 'N2';

// How an external route's cost is made up: "type 2; 15 to the ASBR", "15 to the ASBR, then 20".
function costNote(t: TableRoute): string | null {
	if (t.type === 'intra' || t.type === 'inter' || t.distance === null) return null;
	const to = t.forward !== null ? `the forwarding address ${addressOf(t.forward, t.family)}` : 'the ASBR';
	return isType2(t.type) ? `type 2; ${t.distance} to ${to}` : `${t.distance} to ${to}, then ${t.cost - t.distance}`;
}

// The ways a route was offered by summaries and external LSAs that lost, in words: to another
// type, or to a cheaper route of its type.
function otherOffers(t: TableRoute): string[] {
	const rank = (type: RouteType) => (type === 'intra' ? 0 : type === 'inter' ? 1 : isType2(type) ? 3 : 2);
	const same = (o: TableOffer) => rank(o.type) === rank(t.type) && o.cost === t.cost && (!isType2(o.type) || o.distance === t.distance);
	return t.offers
		.filter((o) => o.type !== 'intra' && !same(o))
		.map((o) => {
			const by = o.by === null ? '' : idText(o.by);
			const source = o.type === 'inter' ? `in ${by}’s summary` : `from ASBR ${by}`;
			if (rank(o.type) !== rank(t.type)) {
				const at = isType2(o.type) ? `metric ${o.cost}` : `at ${o.cost}`;
				return `Also ${source} as ${TYPE_WORDS[o.type].replace(/^an? /, '')}, ${at}: ${TYPE_WORDS[t.type]} is preferred.`;
			}
			if (o.cost !== t.cost) return `Also ${source}, ${isType2(o.type) ? 'metric ' : 'at '}${o.cost}: ${o.cost - t.cost} more.`;
			return `Also ${source}, metric ${o.cost} and ${o.distance} to it: ${o.distance! - t.distance!} farther.`;
		});
}

// The paths to a chosen route drawn in the area: an intra-area route's own; for a route from
// another area or outside the AS, the paths to the routers in the area it is learned through
// (the area border router, the ASBR, or the forwarding address's network), each kept only when
// its cost adds up to the route's, then the last step in words.
function pathsFor(t: TableRoute, prefix: string, result: SpfResult, table: Table, db: AreaLsas, name: (key: string) => string, family: Family) {
	const prefixText = (network: bigint, length: number) => anyPrefixText(network, length, family);
	const mask = (length: number) => prefixMask(length, family);
	const reached = new Map(result.tree.map((v) => [v.key, v]));
	const none = (text: string) => ({ paths: [text], more: 0, onPath: new Set<string>() });
	const own = (p: string) => result.routes.find((x) => prefixText(x.network, x.length) === p);
	if (t.type === 'intra') {
		const r = own(prefix);
		if (!r || r.cost !== t.cost) return none(`${prefix} is reached in area ${areaText(t.area!)}, which is not the one drawn.`);
		return pathsTo(r.from, (end, c) => (end.startsWith('n:') && t.cost === c ? null : `${t.cost - c} to ${prefix}`), `${t.cost} in all`, result, name);
	}
	// The routers in the drawn area through which `route` (intra or inter) is reached at its cost.
	const endsOf = (route: TableRoute): string[] => {
		if (route.type === 'intra') {
			const r = own(prefixText(route.network, route.length));
			return r && r.cost === route.cost ? r.from : [];
		}
		return route.via.map(routerKey).filter((k) => {
			const v = reached.get(k);
			const s = db.summaries?.find((x) => routerKey(x.adv) === k && x.id === route.network && x.length === route.length);
			return v && s && v.cost + s.metric === route.cost;
		});
	};
	let ends: string[];
	let target: string;
	if (t.type === 'inter') {
		ends = endsOf(t);
		target = prefix;
	} else if (t.forward !== null) {
		const fa = table.routes
			.filter((x) => (x.type === 'intra' || x.type === 'inter') && (t.forward! & mask(x.length)) === x.network)
			.sort((a, b) => b.length - a.length)[0];
		ends = fa && fa.cost === t.distance ? endsOf(fa) : [];
		target = `the forwarding address ${addressOf(t.forward, family)}`;
	} else {
		ends = [];
		for (const asbr of t.via) {
			const v = reached.get(routerKey(asbr));
			if (v && v.cost === t.distance) ends.push(routerKey(asbr));
			for (const s of db.asbrSummaries ?? []) {
				const b = reached.get(routerKey(s.adv));
				if (s.id === asbr && b && b.cost + s.metric === t.distance && !ends.includes(b.key)) ends.push(b.key);
			}
		}
		target = t.via.length === 1 ? `the ASBR ${idText(t.via[0])}` : 'the ASBR';
	}
	if (!ends.length) return none(`The paths to ${prefix} leave the area drawn: they go through another area.`);
	const last = (_end: string, c: number) => {
		if (t.type === 'inter') return `${t.cost - c} to ${prefix} in its summary`;
		const first = t.distance! > c ? `${t.distance! - c} to ${target}, then ` : '';
		if (isType2(t.type)) return `${first}out of the AS to ${prefix} at type 2 metric ${t.cost}`;
		return `${first}${t.cost - t.distance!} out of the AS to ${prefix}`;
	};
	const total = isType2(t.type) ? `${t.distance} to ${t.forward !== null ? 'the forwarding address' : 'the ASBR'}` : `${t.cost} in all`;
	return pathsTo(ends, last, total, result, name);
}

const IMPACT_ORDER: ImpactKind[] = ['unreachable', 'cost-up', 'fewer', 'moved', 'more', 'cost-down', 'gone'];
const IMPACT_WORDS: Record<ImpactKind, string> = {
	unreachable: 'unreachable',
	'cost-up': 'cost more',
	fewer: 'with fewer equal-cost paths',
	moved: 'through other next hops',
	more: 'with more equal-cost paths',
	'cost-down': 'cost less',
	gone: 'no longer advertised',
};
const IMPACT_SHORT: Record<ImpactKind, string> = {
	unreachable: 'unreachable',
	'cost-up': 'cost more',
	fewer: 'fewer paths',
	moved: 'other next hops',
	more: 'more paths',
	'cost-down': 'cost less',
	gone: 'not advertised',
};

// "12 via 192.0.2.2 and 192.0.2.3", "1, connected", "IA 17 via 192.0.2.2", "E2 metric 20, 15 to
// the ASBR, via 192.0.2.2".
const viaText = (r: Compared) => {
	// Each next hop's router once, with how many links lead to it when more than one (parallel
	// links): "192.0.2.11 (2 links)".
	const names = r.nextHops.map((h) => (h.router !== null ? idText(h.router) : hopAddress(h) ?? 'connected'));
	const via = [...new Set(names)].map((n) => {
		const count = names.filter((x) => x === n).length;
		return count > 1 && n !== 'connected' ? `${n} (${count} links)` : n;
	});
	const cost = r.type === 'intra' ? `${r.cost}` : isType2(r.type) ? `${r.type} metric ${r.cost}, ${r.distance} to the ASBR,` : `${CODES[r.type].slice(2)} ${r.cost}`;
	return via.length === 1 && via[0] === 'connected' ? `${cost.replace(/,$/, '')}, connected` : `${cost} via ${listed(via)}`;
};

// A change as it reads after "With": "the link between 192.0.2.1 and 192.0.2.2 down".
const withWords = <D extends AreaLsas>(adapter: Adapter<D>, c: Change, db: D) =>
	c.kind === 'cost' ? adapter.label(c, db).replace(/, set to (\d+)$/, ' at $1') : `${adapter.label(c, db)} down`;

function whatIfView<D extends AreaLsas>(adapter: Adapter<D>, db: D, afterDb: D, before: Table, after: Table, afterLsdb: Lsdb<D>, rootId: bigint, changes: Change[]): WhatIfView {
	const applied = new Set(changes.map(changeKey));
	const fail = adapter
		.failures(db, rootId)
		.filter((c) => !applied.has(changeKey(c)))
		.map((c) => ({ value: JSON.stringify(c), label: adapter.label(c, db) }));
	const name = (key: string) => {
		if (key.startsWith('r:')) return key.slice(2);
		return `the LAN ${adapter.lanPrefix(db, key) ?? adapter.vertexName(key).replace(/^the network (with |of )?/, '')}`;
	};
	// Each link end still there, once, with its cost now; each of parallel OSPFv3 links on its own.
	const ends = adapter.links(afterDb);
	const costs: Choice[] = [];
	const seen = new Set<string>();
	for (const { from, to, metric, iface } of ends) {
		const several = iface !== undefined && ends.filter((e) => e.from === from && e.to === to).length > 1;
		const k = `${from} ${to}${several ? ` ${iface}` : ''}`;
		if (seen.has(k)) continue;
		seen.add(k);
		costs.push({
			value: JSON.stringify(several ? { from, to, iface } : { from, to }),
			label: `${name(from)} toward ${name(to)}${several ? ` on interface ${iface}` : ''} (now ${metric})`,
		});
	}
	if (!changes.length) return { changes: [], fail, costs, summary: null, impacts: [] };

	// Where the engine may miss paths, what it does not reach is "not reached", not unreachable.
	const incomplete = after.limits.length > 0;
	const lost = incomplete ? 'not reached' : 'unreachable';
	const impacts = compareTablesWith(adapter, before, after, afterLsdb)
		.sort((a, b) => IMPACT_ORDER.indexOf(a.kind) - IMPACT_ORDER.indexOf(b.kind))
		.map((i) => ({
			prefix: i.prefix,
			kind: i.kind,
			what: i.kind === 'unreachable' ? lost : IMPACT_SHORT[i.kind],
			before: viaText(i.before),
			after: i.after ? viaText(i.after) : i.kind === 'gone' ? 'no longer advertised' : lost,
		}));
	const words = IMPACT_ORDER.map((k) => [k, impacts.filter((i) => i.kind === k).length] as const)
		.filter(([, n]) => n)
		.map(([k, n]) => `${n} ${k === 'unreachable' ? lost : IMPACT_WORDS[k]}`);
	const what = listed(changes.map((c) => withWords(adapter, c, db)));
	return {
		changes: changes.map((c) => ({ key: changeKey(c), label: adapter.label(c, db) })),
		fail,
		costs,
		summary: impacts.length
			? `With ${what}, ${plural(impacts.length, 'route')} ${impacts.length === 1 ? 'changes' : 'change'}: ${listed(words)}.`
			: `With ${what}, no route changes.`,
		impacts,
	};
}

export interface SweepRow {
	label: string;
	// The Change as JSON, for the page to apply.
	value: string;
	unreachable: number;
	costUp: number;
	fewer: number;
}

// The sweep's rows in words, and a sentence on what it found.
export const sweepView = (s: Sweep, db: Database) => sweepViewWith(V2, s, db);
export function sweepViewWith<D extends AreaLsas>(adapter: Adapter<D>, s: Sweep, db: D): { rows: SweepRow[]; summary: string } {
	const rows = s.rows.map((r) => ({ label: adapter.label(r.change, db), value: JSON.stringify(r.change), unreachable: r.unreachable, costUp: r.costUp, fewer: r.fewer }));
	const cut = rows.filter((r) => r.unreachable).length;
	const total = rows.length + s.unchanged;
	const lost = s.incomplete ? 'not reached' : 'unreachable';
	const lead = cut
		? `${cut} of ${plural(total, 'single failure')} ${cut === 1 ? 'leaves' : 'leave'} routes ${lost}.`
		: `None of ${plural(total, 'single failure')} leaves a route ${lost}.`;
	const quiet = s.unchanged ? ` ${s.unchanged} ${s.unchanged === 1 ? 'changes' : 'change'} no route but what the failure itself took away.` : '';
	return { rows, summary: lead + quiet };
}

// Every path in the shortest-path tree from the root to the vertices a route is reached from,
// as sentences, and the vertices and links on them ("a b" for a link).
function pathsTo(ends: string[], last: (end: string, cost: number) => string | null, total: string, result: SpfResult, name: (key: string) => string) {
	const reached = new Map(result.tree.map((t) => [t.key, t]));
	const onPath = new Set<string>();
	const all: string[][] = [];
	const walk = (key: string, after: string[]) => {
		const t = reached.get(key)!;
		onPath.add(key);
		if (key === result.root) {
			all.push([key, ...after]);
			return;
		}
		for (const p of t.parents) {
			onPath.add(`${p} ${key}`);
			walk(p, [key, ...after]);
		}
	};
	for (const e of ends) walk(e, []);
	// "From 192.0.2.1: 10 to 192.0.2.2, then 1 to the network 203.0.113.0/26, then 0 to
	// 192.0.2.4, then 1 to 203.0.113.128/25; 12 in all." A transit network's own route ends at the
	// network.
	const sentence = (path: string[]) => {
		const steps = path.slice(1).map((key, i) => `${reached.get(key)!.cost - reached.get(path[i])!.cost} to ${name(key)}`);
		const end = path.at(-1)!;
		const step = last(end, reached.get(end)!.cost);
		if (step) steps.push(step);
		return `From ${path[0].slice(2)}: ${steps.join(', then ')}; ${total}.`;
	};
	return { paths: all.slice(0, MAX_PATHS).map(sentence), more: Math.max(0, all.length - MAX_PATHS), onPath };
}

// The radius of a bend in a line that turns.
const BEND = 8;

// A line through points, each turn rounded, as cubic curves end to end.
function bend(points: Point[]): Point[] {
	const line = points.filter((p, i) => i === 0 || p.x !== points[i - 1].x || p.y !== points[i - 1].y);
	const toward = (from: Point, to: Point, distance: number): Point => {
		const length = Math.hypot(to.x - from.x, to.y - from.y);
		return { x: from.x + ((to.x - from.x) * distance) / length, y: from.y + ((to.y - from.y) * distance) / length };
	};
	const out = [line[0]];
	const straight = (to: Point) => out.push(out.at(-1)!, to, to);
	for (let i = 1; i < line.length - 1; i++) {
		const [before, corner, after] = [line[i - 1], line[i], line[i + 1]];
		const r = Math.min(BEND, Math.hypot(corner.x - before.x, corner.y - before.y) / 2, Math.hypot(after.x - corner.x, after.y - corner.y) / 2);
		straight(toward(corner, before, r));
		out.push(toward(corner, before, r * 0.45), toward(corner, after, r * 0.45), toward(corner, after, r));
	}
	straight(line.at(-1)!);
	return out;
}

// The columns whose inner links are brackets, and how much farther each stands from the next.
interface Room {
	brackets: Set<number>;
	spread: Map<number, number>;
	tries: number;
}

// Columns by the number of links from the root in the tree, rows ordered by their parents' rows;
// what the tree does not reach goes in a last column. The boxes stay where the area as pasted puts
// them (`placed`), so nothing moves when the what-if takes something away; what is drawn on them,
// the tree, the costs and what is reached, is the area after it (`result`, `afterDb`). When a cost
// finds no free place, the area is laid out again with more room there (`room`): the links within
// that column as brackets (`brackets`), then, if need be, the columns farther apart (`spread`).
function layout<D extends AreaLsas>(adapter: Adapter<D>, db: D, placed: SpfResult, result: SpfResult, onPath: Set<string>, afterDb: D, room: Room = { brackets: new Set(), spread: new Map(), tries: 0 }): GraphLayout {
	const reached = new Map<string, Reached>(result.tree.map((t) => [t.key, t]));
	const first = new Map<string, Reached>(placed.tree.map((t) => [t.key, t]));
	const depth = new Map<string, number>();
	for (const t of placed.tree) depth.set(t.key, t.parents.length ? Math.min(...t.parents.map((p) => depth.get(p)! + 1)) : 0);
	const afterRouters = adapter.routers(afterDb);
	const away = adapter.routers(db).filter((r) => !afterRouters.some((x) => x.id === r.id)).map((r) => routerKey(r.id));
	const last = Math.max(0, ...depth.values()) + 1;
	for (const k of placed.unreached) depth.set(k, last);

	const columns: string[][] = [];
	for (const [k, d] of depth) (columns[d] ??= []).push(k);
	const row = new Map<string, number>();
	const y = (r: number) => NODE.margin + r * (NODE.height + NODE.rowGap);
	const tallest = Math.max(...columns.map((c) => c?.length ?? 0));
	columns.forEach((keys, c) => {
		if (!keys) return;
		const mean = (k: string) => {
			const parents = first.get(k)?.parents.filter((p) => row.has(p)) ?? [];
			return parents.length ? parents.reduce((s, p) => s + row.get(p)!, 0) / parents.length : Infinity;
		};
		const ordered = c === 0 ? keys : keys.map((k, i) => ({ k, i })).sort((a, b) => mean(a.k) - mean(b.k) || a.i - b.i).map(({ k }) => k);
		const offset = (tallest - ordered.length) / 2;
		ordered.forEach((k, i) => row.set(k, offset + i));
	});

	// A LAN's box: its prefix, or for an OSPFv3 LAN without one its DR.
	const label = (k: string) => {
		if (k.startsWith('r:')) return k.slice(2);
		return adapter.lanPrefix(db, k) ?? (adapter.version === 3 ? `DR ${k.slice(2, k.indexOf('/'))}` : k.slice(2));
	};
	// Boxes widen together for a long name, such as an IPv6 prefix, so it stays inside its box.
	const w = Math.max(NODE.width, ...[...depth.keys()].map((k) => Math.ceil(label(k).length * NODE.char + NODE.pad * 2)));
	// The columns move apart for long costs, such as a stub router's 65535, so the two on a link stay
	// clear of each other: at 0.3 and 0.7 along it they are 0.316 of the gap apart.
	const digits = Math.max(1, ...[db, afterDb].flatMap((d) => adapter.links(d).map((l) => String(l.metric).length)));
	const gap = Math.max(NODE.columnGap, Math.ceil((digits * NODE.char + 4) / 0.316));
	const nodes: GraphNode[] = [...depth.keys()].map((k) => ({
		key: k,
		kind: k.startsWith('r:') ? 'router' : 'network',
		label: label(k),
		sub: k === result.root ? 'root' : reached.has(k) ? `cost ${reached.get(k)!.cost}` : away.includes(k) ? 'taken away' : 'not reached',
		// Set below, once the links say how far apart the columns stand.
		x: 0,
		y: y(row.get(k)!),
		root: k === result.root,
		reached: reached.has(k),
		onPath: onPath.has(k),
		removed: away.includes(k),
	}));

	// The links, one per pair of vertices, from both ends' LSAs: as they were, so a link taken
	// away is still drawn, and as they are now, for the costs and whether a link is used. An
	// OSPFv3 point-to-point link is one per pair of interfaces, so parallel links are drawn
	// apart, each end matched to the other by interface ID.
	type Pair = { key: string; a: string; b: string; slot: number | null; costs: [number | null, number | null]; back: [boolean, boolean] };
	const known = new Set(depth.keys());
	const pairsOf = (d: D) => {
		const pairs = new Map<string, Pair>();
		const pair = (a: string, b: string, slot: number | null = null) => {
			const [p, q] = a < b ? [a, b] : [b, a];
			const k = slot === null ? `${p} ${q}` : `${p} ${q} ${slot}`;
			if (!pairs.has(k)) pairs.set(k, { key: k, a: p, b: q, slot, costs: [null, null], back: [false, false] });
			return { link: pairs.get(k)!, side: a === p ? 0 : 1 };
		};
		for (const { from, to, metric, iface, neighborIface } of adapter.links(d)) {
			if (!known.has(from) || !known.has(to)) continue;
			// The slot is the interface ID at the end that sorts first.
			const slot = iface === undefined || neighborIface === undefined ? null : from < to ? iface : neighborIface;
			const { link, side } = pair(from, to, slot);
			link.costs[side] = Math.min(link.costs[side] ?? Infinity, metric);
			link.back[side] = true;
		}
		for (const { network, router } of adapter.members(d)) {
			if (!known.has(network) || !known.has(router)) continue;
			const { link, side } = pair(network, router);
			link.back[side] = true;
		}
		return pairs;
	};
	const pairs = pairsOf(db);
	const now = afterDb === db ? pairs : pairsOf(afterDb);
	const nodeOf = new Map(nodes.map((n) => [n.key, n]));
	const at = ([p0, c1, c2, p3]: Point[], t: number): Point => {
		const u = 1 - t;
		const f = (k: 'x' | 'y') => u * u * u * p0[k] + 3 * u * u * t * c1[k] + 3 * u * t * t * c2[k] + t * t * t * p3[k];
		return { x: Math.round(f('x')), y: Math.round(f('y')) };
	};
	let bulge = 0;
	const links = [...pairs.values()].map(({ key, a, b, slot, costs, back }) => {
		const [left, right, swap] = depth.get(a)! <= depth.get(b)! ? [a, b, false] : [b, a, true];
		return { key, a, b, slot, left, right, swap, costs, back, from: depth.get(left)!, to: depth.get(right)! };
	});
	// Of parallel links, only those at the lowest cost from the parent's end carry the tree.
	const cheapest = new Map<string, number>();
	for (const p of now.values()) {
		if (p.slot === null) continue;
		for (const side of [0, 1] as const) {
			const c = p.costs[side];
			const k = side === 0 ? `${p.a} ${p.b}` : `${p.b} ${p.a}`;
			if (c !== null && p.back[0] && p.back[1]) cheapest.set(k, Math.min(cheapest.get(k) ?? Infinity, c));
		}
	}

	// Each link past a column takes the lowest lane (1) above every shorter one it runs over, so
	// one arch stands inside another; of equally long ones, those to lower rows run lower.
	const rows = (l: (typeof links)[number]) => row.get(l.left)! + row.get(l.right)!;
	const lanes = new Map<number, number>();
	const long = links.map((l, i) => ({ l, i })).filter(({ l }) => l.to - l.from > 1);
	long.sort((p, q) => p.l.to - p.l.from - (q.l.to - q.l.from) || rows(q.l) - rows(p.l) || p.i - q.i);
	for (const { l, i } of long) {
		const under = [...lanes].filter(([j]) => links[j].from < l.to && l.from < links[j].to).map(([, lane]) => lane);
		lanes.set(i, Math.max(0, ...under) + 1);
	}
	const laneCount = Math.max(0, ...lanes.values());
	const band = laneCount ? laneCount * LANE + LANE_CLEAR : 0;
	const laneY = (i: number) => NODE.margin + LANE * (laneCount - lanes.get(i)!) + 6;
	for (const n of nodes) n.y += band;

	// A box at the top of its column is left upward; any other by its side, then up between the
	// columns, as the boxes above it are in the way.
	const top = columns.map((keys) => Math.min(...(keys ?? []).map((k) => row.get(k)!)));
	const isTop = (key: string) => row.get(key) === top[depth.get(key)!];

	// The links on each side of each box.
	type Side = 'left' | 'right';
	const beside = new Map<string, number[]>();
	const add = (key: string, side: Side, link: number) => beside.set(`${key} ${side}`, [...(beside.get(`${key} ${side}`) ?? []), link]);
	links.forEach((l, i) => {
		const past = l.to - l.from > 1;
		if (!past || !isTop(l.left)) add(l.left, 'right', i);
		if (!past || !isTop(l.right)) add(l.right, l.from === l.to ? 'right' : 'left', i);
	});
	// The hub's end of each link drawn as a branch of one line. A neighbor with more than
	// `BRANCHES` links on that side has no room for costs beside it, so there every link keeps its
	// curve. With more than two, the costs of every other one stand farther along (`apart`), and
	// the columns move apart for them.
	const hubEnd = new Map<number, 0 | 1>();
	const apart = new Set<number>();
	for (const [k, list] of beside) {
		const side: Side = k.endsWith(' right') ? 'right' : 'left';
		const next = list.filter((i) => links[i].to - links[i].from === 1 && !hubEnd.has(i));
		const other = (i: number) => (side === 'right' ? `${links[i].right} left` : `${links[i].left} right`);
		if (next.length > FAN && next.every((i) => beside.get(other(i))!.length <= BRANCHES))
			for (const i of next) {
				hubEnd.set(i, side === 'right' ? 0 : 1);
				if (beside.get(other(i))!.length > 2) apart.add(links[i].from);
			}
	}

	// Where each link meets its box: a box spreads the lines on one side along its height, those
	// to the lanes first, then by where they go, so neither they nor their costs meet.
	const portY = new Map<string, number>();
	const portNth = new Map<string, number>();
	for (const [k, list] of beside) {
		const key = k.slice(0, k.lastIndexOf(' '));
		const node = nodeOf.get(key)!;
		const towardOf = (i: number) => (lanes.has(i) ? -lanes.get(i)! : nodeOf.get(links[i].left === key ? links[i].right : links[i].left)!.y);
		const isHub = (i: number) => hubEnd.has(i) && (hubEnd.get(i) === 0 ? links[i].left : links[i].right) === key;
		const hub = list.filter(isHub);
		const ports = list.filter((i) => !isHub(i)).map((i) => ({ of: [i], toward: towardOf(i) }));
		if (hub.length) ports.push({ of: hub, toward: hub.reduce((sum, i) => sum + towardOf(i), 0) / hub.length });
		ports.sort((p, q) => p.toward - q.toward || p.of[0] - q.of[0]);
		ports.forEach((p, n) =>
			p.of.forEach((i) => {
				portY.set(`${i} ${key}`, Math.round(node.y + (NODE.height * (n + 1)) / (ports.length + 1)));
				portNth.set(`${i} ${key}`, n);
			}),
		);
	}
	// The links within a column of `room.brackets`: each leaves its boxes straight, with its cost
	// beside each box on the link's own line, and runs up or down on the innermost track free
	// there, the shortest first. Costs on lines close together stand in turn farther along.
	const costWidth = Math.ceil(digits * NODE.char) + 4;
	const brackets = new Map<number, number>();
	const places = new Map<number, number>();
	const zone = new Map<number, number>();
	for (const c of room.brackets) {
		const inner = links.map((l, i) => ({ l, i })).filter(({ l }) => l.from === c && l.to === c);
		const ends = inner.map(({ l, i }) => ({ i, y: [portY.get(`${i} ${l.left}`)!, portY.get(`${i} ${l.right}`)!].sort((p, q) => p - q) }));
		ends.sort((p, q) => p.y[1] - p.y[0] - (q.y[1] - q.y[0]) || p.i - q.i);
		const filled: number[][][] = [];
		for (const { i, y } of ends) {
			let n = filled.findIndex((t) => t.every((o) => y[1] + 4 < o[0] || o[1] + 4 < y[0]));
			if (n < 0) n = filled.push([]) - 1;
			filled[n].push(y);
			brackets.set(i, n);
		}
		const most = Math.max(...inner.flatMap(({ l }) => [l.left, l.right]).map((key) => beside.get(`${key} right`)!.length));
		places.set(c, Math.ceil(13 / (NODE.height / (most + 1))));
		zone.set(c, TRACK + places.get(c)! * costWidth + filled.length * TRACK);
	}

	// The lines that run up or down beside the boxes, each on a track of its own: from the boxes
	// outward, the links to the lanes, highest first, then one for each hub. The columns move
	// apart to leave the room between them to the costs.
	const tracks = new Map<string, number>();
	const used = new Map<string, number>();
	const track = (key: string, side: Side, line: string) => {
		const k = `${key} ${side} ${line}`;
		const beside = `${depth.get(key)} ${side}`;
		if (tracks.has(k)) return;
		used.set(beside, (used.get(beside) ?? 0) + 1);
		tracks.set(k, used.get(beside)!);
	};
	for (const [i] of [...lanes].sort(([i, p], [j, q]) => q - p || i - j)) {
		if (!isTop(links[i].left)) track(links[i].left, 'right', `${i}`);
		if (!isTop(links[i].right)) track(links[i].right, 'left', `${i}`);
	}
	for (const [i, end] of hubEnd) track(end === 0 ? links[i].left : links[i].right, end === 0 ? 'right' : 'left', 'hub');
	const columnsUsed = Math.max(...depth.values()) + 1;
	const columnX: number[] = [NODE.margin];
	for (let c = 1; c < columnsUsed; c++) columnX.push(columnX[c - 1] + w + gap * (apart.has(c - 1) ? 2 : 1) + (room.spread.get(c - 1) ?? 0) + (zone.get(c - 1) ?? 0) + TRACK * ((used.get(`${c - 1} right`) ?? 0) + (used.get(`${c} left`) ?? 0)));
	for (const n of nodes) n.x = columnX[depth.get(n.key)!];
	const trackX = (key: string, side: Side, line: string) => {
		const n = tracks.get(`${key} ${side} ${line}`)! * TRACK;
		return side === 'right' ? nodeOf.get(key)!.x + w + n : nodeOf.get(key)!.x - n;
	};

	// On top of a box, the links that end there come before those that start there, the higher
	// lanes outside.
	const portX = new Map<string, number>();
	for (const n of nodes.filter((n) => isTop(n.key))) {
		const above = [...lanes].filter(([i]) => links[i].left === n.key || links[i].right === n.key);
		const place = ([i, lane]: [number, number]) => (links[i].right === n.key ? lane - laneCount - 1 : laneCount + 1 - lane);
		above.sort((p, q) => place(p) - place(q) || p[0] - q[0]);
		above.forEach(([i], k) => portX.set(`${i} ${n.key}`, Math.round(n.x + (w * (k + 1)) / (above.length + 1))));
	}
	const edges: GraphEdge[] = links.map(({ key, a, b, slot, left, right, swap, costs: was, back: wasBack, from, to }, i) => {
		const current = now.get(key);
		const removed = !current || !(current.back[0] || current.back[1]);
		const costs = removed ? was : current.costs;
		const back = removed ? wasBack : current.back;
		const l = nodeOf.get(left)!;
		const r = nodeOf.get(right)!;
		// Every other parallel link carries its costs nearer its ends, so they do not meet.
		const nth = slot === null ? 0 : links.slice(0, i).filter((o) => o.slot !== null && o.a === a && o.b === b).length;
		const ends = nth % 2 ? [0.12, 0.88] : [0.3, 0.7];
		const leftY = portY.get(`${i} ${left}`)!;
		const rightY = portY.get(`${i} ${right}`)!;
		let curve: Point[];
		let spots: [Point, Point];
		if (lanes.has(i)) {
			const y = laneY(i);
			const start = portX.get(`${i} ${left}`) ?? trackX(left, 'right', `${i}`);
			const end = portX.get(`${i} ${right}`) ?? trackX(right, 'left', `${i}`);
			curve = bend([
				...(portX.has(`${i} ${left}`) ? [{ x: start, y: l.y }] : [{ x: l.x + w, y: leftY }, { x: start, y: leftY }]),
				{ x: start, y },
				{ x: end, y },
				...(portX.has(`${i} ${right}`) ? [{ x: end, y: r.y }] : [{ x: end, y: rightY }, { x: r.x, y: rightY }]),
			]);
			// Just past the bend at each end.
			const past = (c: number | null) => BEND + 4 + Math.ceil((String(c ?? '').length * NODE.char) / 2);
			spots = [{ x: start + past(swap ? costs[1] : costs[0]), y }, { x: end - past(swap ? costs[0] : costs[1]), y }];
		} else if (brackets.has(i)) {
			const start = l.x + w + TRACK * (used.get(`${from} right`) ?? 0) + TRACK / 2;
			const x = start + places.get(from)! * costWidth + TRACK * (brackets.get(i)! + 1);
			if (from === columnsUsed - 1) bulge = zone.get(from)!;
			curve = bend([{ x: l.x + w, y: leftY }, { x, y: leftY }, { x, y: rightY }, { x: l.x + w, y: rightY }]);
			const spot = (key: string, y: number) => ({ x: Math.round(start + ((portNth.get(`${i} ${key}`)! % places.get(from)!) + 0.5) * costWidth), y });
			spots = [spot(left, leftY), spot(right, rightY)];
		} else if (from === to) {
			const x = l.x + w;
			const out = (NODE.columnGap + (room.spread.get(from) ?? 0)) / 2;
			if (from === columnsUsed - 1) bulge = out;
			curve = [{ x, y: leftY }, { x: x + out, y: leftY }, { x: x + out, y: rightY }, { x, y: rightY }];
			spots = [at(curve, ends[0]), at(curve, ends[1])];
		} else if (hubEnd.has(i)) {
			const x = hubEnd.get(i) === 0 ? trackX(left, 'right', 'hub') : trackX(right, 'left', 'hub');
			curve = bend([{ x: l.x + w, y: leftY }, { x, y: leftY }, { x, y: rightY }, { x: r.x, y: rightY }]);
			// Both costs on the neighbor's own row, between the tracks on either side.
			const y = hubEnd.get(i) === 0 ? rightY : leftY;
			const free = [l.x + w + TRACK * (used.get(`${from} right`) ?? 0) + (zone.get(from) ?? 0), r.x - TRACK * (used.get(`${to} left`) ?? 0)];
			const nthRow = portNth.get(`${i} ${hubEnd.get(i) === 0 ? right : left}`)!;
			const [near, far] = !apart.has(from) ? [0.3, 0.7] : nthRow % 2 ? [0.37, 0.87] : [0.13, 0.63];
			spots = [{ x: Math.round(free[0] + (free[1] - free[0]) * near), y }, { x: Math.round(free[0] + (free[1] - free[0]) * far), y }];
		} else {
			const half = (r.x - l.x - w) / 2;
			curve = [{ x: l.x + w, y: leftY }, { x: l.x + w + half, y: leftY }, { x: r.x - half, y: rightY }, { x: r.x, y: rightY }];
			spots = [at(curve, ends[0]), at(curve, ends[1])];
		}
		const ordered: [number | null, number | null] = swap ? [costs[1], costs[0]] : costs;
		const before: [number | null, number | null] = swap ? [was[1], was[0]] : was;
		const lowest = (from: string, to: string, side: 0 | 1) => slot === null || (costs[side] !== null && costs[side] === cheapest.get(`${from} ${to}`) && back[0] && back[1]);
		const tree = !removed && ((reached.get(b)?.parents.includes(a) && lowest(a, b, 0)) || (reached.get(a)?.parents.includes(b) && lowest(b, a, 1)) || false);
		return {
			from: left,
			to: right,
			curve,
			costs: ordered,
			labels: [ordered[0] === null ? null : spots[0], ordered[1] === null ? null : spots[1]],
			tree,
			onPath: onPath.has(`${a} ${b}`) || onPath.has(`${b} ${a}`),
			oneWay: !removed && !(back[0] && back[1]),
			removed,
			changed: [ordered[0] !== before[0], ordered[1] !== before[1]],
		};
	});

	// A cost on a curve that would touch another moves along its own half of the curve to the
	// nearest free place; those on straight lines have theirs already. Links within a column go
	// first, as their short curves have the fewest places. Where there is none, the area is laid out
	// again with more room.
	type Cost = Point & { half: number };
	const costAt = (p: Point, cost: number | null): Cost => ({ ...p, half: (String(cost).length * NODE.char) / 2 });
	const touches = (p: Cost, q: Cost) => Math.abs(p.x - q.x) < p.half + q.half + 2 && Math.abs(p.y - q.y) < 12;
	const curved = (i: number) => !lanes.has(i) && !hubEnd.has(i) && !brackets.has(i);
	const taken = edges.flatMap((e, i) => (curved(i) ? [] : e.labels.flatMap((p, k) => (p ? [costAt(p, e.costs[k])] : []))));
	const within = (i: number) => links[i].from === links[i].to;
	const order = edges.map((_, i) => i).filter(curved).sort((i, j) => Number(within(j)) - Number(within(i)) || i - j);
	const stuck = new Set<number>();
	for (const i of order) {
		const e = edges[i];
		const from = nodeOf.get(e.from)!.x + w;
		const to = within(i) ? Infinity : nodeOf.get(e.to)!.x;
		for (const k of [0, 1] as const) {
			const spot = e.labels[k];
			if (!spot) continue;
			const along = Array.from({ length: 41 }, (_, n) => at(e.curve, k === 0 ? 0.08 + n * 0.01 : 0.92 - n * 0.01))
				.sort((p, q) => Math.hypot(p.x - spot.x, p.y - spot.y) - Math.hypot(q.x - spot.x, q.y - spot.y))
				.map((p) => costAt(p, e.costs[k]))
				.filter((p) => p.x - p.half > from && p.x + p.half < to);
			const free = [costAt(spot, e.costs[k]), ...along].find((p) => !taken.some((q) => touches(p, q)));
			if (free) e.labels[k] = { x: free.x, y: free.y };
			else stuck.add(links[i].from);
			taken.push(free ?? costAt(spot, e.costs[k]));
		}
	}
	if (stuck.size && room.tries < SPREADS) {
		const more: Room = { brackets: new Set(room.brackets), spread: new Map(room.spread), tries: room.tries + 1 };
		for (const c of stuck) {
			if (!room.brackets.has(c) && links.some((l) => l.from === c && l.to === c)) more.brackets.add(c);
			else more.spread.set(c, Math.round((room.spread.get(c) ?? 0) * 1.25) + SPREAD);
		}
		return layout(adapter, db, placed, result, onPath, afterDb, more);
	}
	return {
		width: columnX[columnsUsed - 1] + w + NODE.margin + bulge,
		height: band + NODE.margin * 2 + tallest * NODE.height + (tallest - 1) * NODE.rowGap,
		nodeWidth: w,
		nodes,
		edges,
	};
}

// A forwarding address in its family's form.
const addressOf = (value: bigint, family: Family) => (family === 6 ? formatAddress(value, 6) : idText(value));

// The answer as text, for a change ticket: the headline, what was taken away or changed and what
// moved, then a line for each route.
export function findingsText(v: OspfView): string {
	if (v.problems.length) return v.problems.join('\n');
	const hop = (h: HopRow) => (h.router ? `${h.nextHop} (${h.router})` : h.nextHop);
	const what = v.whatIf?.changes.length ? v.whatIf : null;
	return [
		...(v.headline ? [v.headline.text] : []),
		...v.messages.map((m) => m.text),
		...(what ? [...what.changes.map((c) => `Change: ${c.label}`), ...(what.summary ? [what.summary] : []), ...what.impacts.map((i) => `${i.prefix}: ${i.what}, from ${i.before} to ${i.after}`)] : []),
		what ? 'Routes after the changes:' : 'Routes:',
		...v.routes.map((r) => `${r.code} ${r.prefix}, cost ${r.cost}, ${r.hops.map(hop).join(' and ')}`),
	].join('\n');
}
