// Route propagation graph for IP WHOIS: turns the AS paths that RIPEstat's bgp-state call returns
// (one per RIS peer and prefix) into a layered graph read from the origin outwards. Column 0 is
// the origin, column 1 the ASes it hands routes to, and so on. A link's weight is the number of
// paths that cross it.
//
// Rules:
// - Prepending is collapsed: "1103 1103 3333" is the link 3333 -> 1103, and 1103 is counted as
//   prepending on that path.
// - A path is left out, and counted with its reason, when it holds anything but AS numbers
//   (an AS set, say), when an AS appears twice apart (a loop), or when it does not end at the
//   origin asked for.
// - An AS's column is its shortest distance from an origin, so a link can also run within a
//   column ("across") or back to an earlier one ("back"); the page decides how to show those.
// - Only the busiest ASes in each column are kept. An AS beyond column 1 is kept only when a kept
//   AS in the column before hands it routes. The rest of the column is summed up in `others`.

import { parseSubnet } from './ip';

export type Family = 4 | 6;

// One path as bgp-state gives it. `path` runs from the RIS peer to the origin.
export interface RoutePath {
	prefix: string;
	peer: string;
	path: unknown[];
}

export interface PropagationOptions {
	// Only paths ending at this AS count (an AS lookup); otherwise every origin is a root.
	origin?: number;
	// Columns after the origin to show.
	depth?: number;
	// ASes kept in each column after the origin.
	perColumn?: number;
}

export interface GraphNode {
	asn: number;
	column: number;
	paths: number; // paths that cross this AS
	peers: number; // RIS peers with such a path
	prepended: number; // of those paths, the ones on which this AS repeats itself
	// Of those paths, the ones this AS gave RIS itself, as the peer of a route collector. An AS
	// in column 1 seen only this way peers with the origin; it is not shown to carry its routes on.
	ownView: number;
}

export type EdgeKind = 'forward' | 'across' | 'back';

// A link from the AS nearer the origin (`from`) to the AS it hands the routes to (`to`).
export interface GraphEdge {
	from: number;
	to: number;
	paths: number;
	peers: number;
	kind: EdgeKind;
}

// The ASes of a column that were not kept.
export interface Others {
	column: number;
	ases: number;
	paths: number; // paths that cross at least one of them
}

export type SkipReason = 'not-asn' | 'loop' | 'other-origin' | 'empty';

export interface FamilyGraph {
	family: Family;
	prefixes: string[];
	paths: number; // paths used
	peers: number; // RIS peers whose paths were used
	origins: number[];
	nodes: GraphNode[]; // by column, then busiest first
	edges: GraphEdge[]; // between kept nodes, busiest first
	others: Others[];
	skipped: { reason: SkipReason; paths: number }[];
	notes: Note[];
}

// What the paths show, each a fact with its counts (see `notesFor`).
export type NoteKind = 'one-upstream' | 'prepend' | 'fewer-peers';
export interface Note {
	kind: NoteKind;
	text: string;
}

export interface Propagation {
	v4: FamilyGraph | null;
	v6: FamilyGraph | null;
}

export const DEFAULT_DEPTH = 2;
export const DEFAULT_PER_COLUMN = 10;
// Prefixes asked for per family when looking up an AS. A whole-AS query can be many megabytes
// (AS6939: 17 MB in November 2026); one prefix is about 50 KB.
export const PREFIXES_PER_FAMILY = 5;
// Prepending notes per family; the rest are summed up in one more note.
export const MAX_PREPEND_NOTES = 5;

const MAX_ASN = 4294967295;

const familyOf = (prefix: string): Family => (prefix.includes(':') ? 6 : 4);

// Reads one path into origin-first order with prepending collapsed, or the reason it cannot be used.
// `prepended` maps an AS to the extra times it appears.
function readPath(raw: unknown[]): { hops: number[]; prepended: Map<number, number> } | SkipReason {
	if (!raw.length) return 'empty';
	const hops: number[] = [];
	const prepended = new Map<number, number>();
	for (let i = raw.length - 1; i >= 0; i--) {
		const asn = raw[i];
		if (typeof asn !== 'number' || !Number.isInteger(asn) || asn < 1 || asn > MAX_ASN) return 'not-asn';
		if (hops[hops.length - 1] === asn) prepended.set(asn, (prepended.get(asn) ?? 0) + 1);
		else if (hops.includes(asn)) return 'loop';
		else hops.push(asn);
	}
	return { hops, prepended };
}

const busiest = <T extends { paths: number }>(key: (x: T) => number) => (a: T, b: T) => b.paths - a.paths || key(a) - key(b);

function buildFamily(family: Family, routes: RoutePath[], options: Required<Omit<PropagationOptions, 'origin'>> & { origin?: number }): FamilyGraph {
	const prefixes = [...new Set(routes.map((r) => r.prefix))].sort();
	const skipped = new Map<SkipReason, number>();
	const skip = (reason: SkipReason) => skipped.set(reason, (skipped.get(reason) ?? 0) + 1);

	const used: UsedPath[] = [];
	for (const route of routes) {
		const read = readPath(route.path);
		if (typeof read === 'string') skip(read);
		else if (options.origin !== undefined && read.hops[0] !== options.origin) skip('other-origin');
		else used.push({ ...read, peer: route.peer, prefix: route.prefix });
	}

	// Every AS and link seen, with the paths through them (paths are indexes into `used`).
	const nodeSeen = new Map<number, { paths: Set<number>; peers: Set<string>; prepended: number; ownView: number }>();
	const edgeSeen = new Map<string, { from: number; to: number; paths: Set<number>; peers: Set<string> }>();
	const next = new Map<number, Set<number>>();
	used.forEach(({ hops, prepended, peer }, index) => {
		hops.forEach((asn, i) => {
			const node = nodeSeen.get(asn) ?? { paths: new Set(), peers: new Set(), prepended: 0, ownView: 0 };
			node.paths.add(index);
			node.peers.add(peer);
			if (prepended.has(asn)) node.prepended++;
			if (i === hops.length - 1) node.ownView++;
			nodeSeen.set(asn, node);
			if (i === 0) return;
			const from = hops[i - 1];
			const key = `${from}>${asn}`;
			const edge = edgeSeen.get(key) ?? { from, to: asn, paths: new Set(), peers: new Set() };
			edge.paths.add(index);
			edge.peers.add(peer);
			edgeSeen.set(key, edge);
			next.set(from, (next.get(from) ?? new Set()).add(asn));
		});
	});

	// Columns: shortest distance from an origin, found breadth first.
	const origins = [...new Set(used.map((u) => u.hops[0]))].sort((a, b) => a - b);
	const column = new Map<number, number>(origins.map((asn) => [asn, 0]));
	let frontier = origins;
	for (let c = 1; frontier.length; c++) {
		const found: number[] = [];
		for (const asn of frontier) {
			for (const to of next.get(asn) ?? []) {
				if (!column.has(to)) {
					column.set(to, c);
					found.push(to);
				}
			}
		}
		frontier = found;
	}

	const nodeOf = (asn: number): GraphNode => {
		const seen = nodeSeen.get(asn)!;
		return { asn, column: column.get(asn)!, paths: seen.paths.size, peers: seen.peers.size, prepended: seen.prepended, ownView: seen.ownView };
	};
	const byAsn = busiest<GraphNode>((n) => n.asn);

	// Keep the busiest of each column, among those a kept AS in the column before hands routes to.
	const kept = new Set<number>(origins);
	const nodes: GraphNode[] = origins.map(nodeOf).sort(byAsn);
	const others: Others[] = [];
	for (let c = 1; c <= options.depth; c++) {
		const inColumn = [...column].filter(([, col]) => col === c).map(([asn]) => nodeOf(asn));
		if (!inColumn.length) break;
		const reachable = inColumn.filter((n) => [...kept].some((from) => column.get(from) === c - 1 && next.get(from)?.has(n.asn)));
		const keep = reachable.sort(byAsn).slice(0, options.perColumn);
		keep.forEach((n) => kept.add(n.asn));
		nodes.push(...keep);
		const rest = inColumn.filter((n) => !kept.has(n.asn));
		if (rest.length) {
			const paths = new Set<number>();
			rest.forEach((n) => nodeSeen.get(n.asn)!.paths.forEach((p) => paths.add(p)));
			others.push({ column: c, ases: rest.length, paths: paths.size });
		}
	}

	const edges: GraphEdge[] = [...edgeSeen.values()]
		.filter((e) => kept.has(e.from) && kept.has(e.to))
		.map((e) => {
			const from = column.get(e.from)!;
			const to = column.get(e.to)!;
			const kind: EdgeKind = to === from + 1 ? 'forward' : to === from ? 'across' : 'back';
			return { from: e.from, to: e.to, paths: e.paths.size, peers: e.peers.size, kind };
		})
		.sort((a, b) => b.paths - a.paths || a.from - b.from || a.to - b.to);

	const order: SkipReason[] = ['other-origin', 'not-asn', 'loop', 'empty'];
	return {
		family,
		prefixes,
		paths: used.length,
		peers: new Set(used.map((u) => u.peer)).size,
		origins,
		nodes,
		edges,
		others,
		skipped: order.filter((r) => skipped.has(r)).map((reason) => ({ reason, paths: skipped.get(reason)! })),
		notes: notesFor(used, prefixes),
	};
}

interface UsedPath {
	hops: number[]; // origin first, prepending collapsed
	prepended: Map<number, number>;
	peer: string;
	prefix: string;
}

const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
const mostCommon = (counts: Map<number, number>) => [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];

// Notes on what the paths show, from every path used (not only the links kept for drawing):
// - one-upstream: every path to a prefix that passes through another AS before reaching a RIS
//   peer goes through the same first AS. Paths a RIS peer has straight from the origin (or from
//   its own session, when the peer is the origin) are counted apart. Prefixes with more than one
//   origin are left out.
// - prepend: an origin repeats itself on the paths it hands to a neighbor; the AS that repeats
//   an AS number is taken to be that AS, as only it normally does.
// - fewer-peers: a prefix seen by fewer than half the RIS peers that see the best-seen prefix
//   asked for (AS lookups, where several prefixes are asked for).
export function notesFor(used: UsedPath[], prefixes: string[]): Note[] {
	const notes: Note[] = [];

	const byPrefix = new Map<string, UsedPath[]>(prefixes.map((p) => [p, []]));
	for (const u of used) byPrefix.get(u.prefix)?.push(u);

	for (const [prefix, paths] of byPrefix) {
		const origins = new Set(paths.map((u) => u.hops[0]));
		if (origins.size !== 1) continue;
		const through = paths.filter((u) => u.hops.length > 2);
		const first = new Set(through.map((u) => u.hops[1]));
		if (first.size !== 1 || new Set(through.map((u) => u.peer)).size < 2) continue;
		const direct = new Set(paths.filter((u) => u.hops.length <= 2).map((u) => u.peer)).size;
		const [origin] = origins;
		const [upstream] = first;
		const all = `all ${plural(through.length, 'path', 'paths')} to ${prefix} go through AS${upstream}.`;
		notes.push({
			kind: 'one-upstream',
			text: direct ? `Apart from ${plural(direct, 'RIS peer that connects', 'RIS peers that connect')} to AS${origin} directly, ${all}` : all.replace(/^a/, 'A'),
		});
	}

	// Prepending by an origin, per neighbor it hands routes to.
	const links = new Map<string, { origin: number; to: number; paths: number; prepended: number; extra: Map<number, number> }>();
	for (const u of used) {
		if (u.hops.length < 2) continue;
		const [origin, to] = u.hops;
		const key = `${origin}>${to}`;
		const link = links.get(key) ?? { origin, to, paths: 0, prepended: 0, extra: new Map() };
		link.paths++;
		const extra = u.prepended.get(origin);
		if (extra) {
			link.prepended++;
			link.extra.set(extra, (link.extra.get(extra) ?? 0) + 1);
		}
		links.set(key, link);
	}
	const prepending = [...links.values()].filter((l) => l.prepended).sort((a, b) => b.prepended - a.prepended || a.origin - b.origin || a.to - b.to);
	for (const l of prepending.slice(0, MAX_PREPEND_NOTES)) {
		const extra = mostCommon(l.extra);
		const how = l.extra.size > 1 ? `usually ${times(extra)}` : times(extra);
		const share = l.prepended === l.paths ? (l.paths === 1 ? 'on the one path' : `on all ${plural(l.paths, 'path', 'paths')}`) : `on ${l.prepended.toLocaleString('en')} of the ${plural(l.paths, 'path', 'paths')}`;
		notes.push({ kind: 'prepend', text: `AS${l.origin} prepends itself ${how} toward AS${l.to}, ${share} through that link.` });
	}
	const more = prepending.slice(MAX_PREPEND_NOTES);
	if (more.length) {
		const from = new Set(more.map((l) => l.origin));
		notes.push({ kind: 'prepend', text: `${from.size === 1 ? `AS${[...from][0]} also prepends itself` : 'The origins also prepend themselves'} toward ${plural(more.length, 'other AS', 'other ASes')}.` });
	}

	// Prefixes seen by fewer than half the RIS peers that see the best-seen one.
	const seen = [...byPrefix].map(([prefix, paths]) => ({ prefix, peers: new Set(paths.map((u) => u.peer)).size })).filter((s) => s.peers > 0);
	if (seen.length > 1) {
		const best = seen.reduce((a, b) => (b.peers > a.peers ? b : a));
		for (const s of seen.filter((x) => x.peers * 2 < best.peers).sort((a, b) => a.peers - b.peers || (a.prefix < b.prefix ? -1 : 1)))
			notes.push({ kind: 'fewer-peers', text: `${s.prefix} is seen by ${plural(s.peers, 'RIS peer', 'RIS peers')}, fewer than half of the ${best.peers.toLocaleString('en')} that see ${best.prefix}.` });
	}
	return notes;
}

export function buildPropagation(routes: RoutePath[], options: PropagationOptions = {}): Propagation {
	const settings = { depth: DEFAULT_DEPTH, perColumn: DEFAULT_PER_COLUMN, ...options };
	const of = (family: Family) => {
		const own = routes.filter((r) => familyOf(r.prefix) === family);
		return own.length ? buildFamily(family, own, settings) : null;
	};
	return { v4: of(4), v6: of(6) };
}

// The prefixes to ask bgp-state for when looking up an AS: per family, the largest first (the
// shortest prefix length), then by address. An AS with few prefixes gets all of them.
export function pickPrefixes(announced: string[], perFamily = PREFIXES_PER_FAMILY): string[] {
	const parsed = [...new Set(announced)]
		.map((text) => ({ text, subnet: parseSubnet(text) }))
		.filter((p): p is { text: string; subnet: NonNullable<ReturnType<typeof parseSubnet>> } => p.subnet !== null);
	const pick = (family: Family) =>
		parsed
			.filter((p) => p.subnet.family === family)
			.sort((a, b) => a.subnet.prefix - b.subnet.prefix || (a.subnet.network < b.subnet.network ? -1 : a.subnet.network > b.subnet.network ? 1 : 0))
			.slice(0, perFamily)
			.map((p) => p.text);
	return [...pick(4), ...pick(6)];
}

// --- Names

// Company forms dropped at the end of a name, repeatedly ("Ltd" then "Co").
const COMPANY_FORMS = /[\s,]+(?:llc|l\.l\.c\.|inc\.?|incorporated|ltd\.?|limited|gmbh|ag|b\.?v\.?|n\.?v\.?|s\.?a\.?|s\.a\.u\.|sau|s\.p\.a\.|spa|s\.?l\.?|s\.l\.u\.|ltda\.?|ab|as|a\/s|oy|plc|corp\.?|corporation|co\.?|pte\.?|pty\.?|srl|s\.r\.l\.|sas|kft|kk|sdn|bhd|sp\. z o\.o\.)$/i;
// Company forms that end the name wherever they appear, with whatever follows ("Reliance Jio
// Infocomm Pte Ltd Singapore"). Only forms that are never ordinary words.
const COMPANY_FORMS_WITHIN = /\s(?:llc|l\.l\.c\.|inc\.?|incorporated|ltd\.?|limited|gmbh|b\.v\.|s\.a\.|s\.p\.a\.|pte\.?|pty\.?|corp\.?|corporation|s\.r\.l\.|sdn bhd|sp\. z o\.o\.)(?=[\s,]|$)/i;
export const MAX_NAME = 28;

// A short name for a box in the graph, from RIPEstat's holder: "<AS name> - <organization>" or
// "<AS name> <organization>". It keeps the organization without its company form and anything
// after a comma, and falls back to the AS name when the rest is an address ("No.31,Jin-rong
// Street"). A name all in capitals gets its long words in title case, as capitals take more room;
// words up to four letters and hyphenated ones stay, as they are often acronyms or handles
// (TATA, NTT, IDDQD-AS). The full holder goes in
// the tooltip and the table.
export function shortName(holder: string): string {
	const text = holder.trim().replace(/\s+/g, ' ');
	const dash = text.indexOf(' - ');
	const handle = dash >= 0 ? text.slice(0, dash) : text.split(' ')[0];
	let name = dash >= 0 ? text.slice(dash + 3) : text.slice(handle.length + 1);
	if (!name || /^(?:no\.|\d)/i.test(name)) return cut(handle);
	name = name.replace(/,\s*[A-Z]{2}$/, '').split(',')[0].trim();
	const within = name.search(COMPANY_FORMS_WITHIN);
	if (within > 0) name = name.slice(0, within);
	for (let stripped = name.replace(COMPANY_FORMS, ''); stripped !== name && stripped; stripped = name.replace(COMPANY_FORMS, '')) name = stripped;
	if (!/[a-z]/.test(name)) name = name.replace(/(?<![\w-])([A-Z])([A-Z]{4,})(?![\w-])/g, (_, first: string, rest: string) => first + rest.toLowerCase());
	return cut(name || handle);
}

// Cut between words to fit a box; only a first word too long for it is cut inside.
function cut(text: string): string {
	if (text.length <= MAX_NAME) return text;
	const space = text.lastIndexOf(' ', MAX_NAME - 1);
	return `${text.slice(0, space > 0 ? space : MAX_NAME - 1).replace(/[\s,(-]+$/, '')}…`;
}

// --- Layout

export const BOX = { width: 190, height: 44, columnGap: 90, rowGap: 12 };

export interface PlacedBox {
	asn: number | null; // null: the box for the rest of a column
	column: number;
	x: number;
	y: number;
}

export interface PlacedLink {
	edge: GraphEdge;
	width: number; // stroke width, 1 to 6 by the paths that cross it
	d: string; // SVG path from the right side of one box to the left side of the next
}

export interface Layout {
	width: number;
	height: number;
	boxes: PlacedBox[];
	links: PlacedLink[];
}

// Places the graph in columns, origin on the left. Column 1 keeps the engine's order (busiest
// first); later columns sit next to the ASes that hand them routes (by the paths' weighted mean
// position), to keep lines from crossing. Each column's "others" box comes last. Only forward
// links are drawn; links within a column or back to an earlier one are left to the table.
export function layoutGraph(graph: FamilyGraph): Layout {
	const columns: (GraphNode | Others)[][] = [];
	for (const n of graph.nodes) (columns[n.column] ??= []).push(n);
	for (const o of graph.others) (columns[o.column] ??= []).push(o);

	const rowHeight = BOX.height + BOX.rowGap;
	const rows = Math.max(1, ...columns.map((c) => c.length));
	const height = rows * rowHeight - BOX.rowGap;
	const top = (count: number) => (height - (count * rowHeight - BOX.rowGap)) / 2;
	const centre = new Map<number, number>();
	const boxes: PlacedBox[] = [];

	columns.forEach((items, column) => {
		let nodes = items.filter((i): i is GraphNode => 'asn' in i);
		if (column > 1) {
			const mean = new Map(
				nodes.map((n) => {
					const parents = graph.edges.filter((e) => e.to === n.asn && e.kind === 'forward' && centre.has(e.from));
					const weight = parents.reduce((s, e) => s + e.paths, 0);
					return [n.asn, weight ? parents.reduce((s, e) => s + centre.get(e.from)! * e.paths, 0) / weight : Infinity];
				}),
			);
			nodes = nodes.map((n, i) => ({ n, i })).sort((a, b) => mean.get(a.n.asn)! - mean.get(b.n.asn)! || a.i - b.i).map(({ n }) => n);
		}
		const x = column * (BOX.width + BOX.columnGap);
		const start = top(items.length);
		nodes.forEach((n, row) => {
			const y = start + row * rowHeight;
			centre.set(n.asn, y + BOX.height / 2);
			boxes.push({ asn: n.asn, column, x, y });
		});
		if (items.length > nodes.length) boxes.push({ asn: null, column, x, y: start + nodes.length * rowHeight });
	});

	const busiest = Math.max(1, ...graph.edges.filter((e) => e.kind === 'forward').map((e) => e.paths));
	const columnOf = new Map(graph.nodes.map((n) => [n.asn, n.column]));
	const links = graph.edges
		.filter((e) => e.kind === 'forward')
		.map((edge) => {
			const x1 = columnOf.get(edge.from)! * (BOX.width + BOX.columnGap) + BOX.width;
			const x2 = x1 + BOX.columnGap;
			const y1 = centre.get(edge.from)!;
			const y2 = centre.get(edge.to)!;
			const mid = x1 + BOX.columnGap / 2;
			const r = (v: number) => Math.round(v * 10) / 10;
			return { edge, width: r(1 + (5 * edge.paths) / busiest), d: `M${r(x1)} ${r(y1)}C${r(mid)} ${r(y1)} ${r(mid)} ${r(y2)} ${r(x2)} ${r(y2)}` };
		})
		// Thin lines first, so the busy ones are drawn on top.
		.reverse();

	return { width: columns.length * (BOX.width + BOX.columnGap) - BOX.columnGap, height, boxes, links };
}
