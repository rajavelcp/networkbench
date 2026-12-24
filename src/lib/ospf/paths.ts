// The shortest-path calculation both OSPF versions share: the tree of routers and networks
// (RFC 2328 16.1, which RFC 5340 4.8 keeps for OSPFv3), then the prefixes reached through it.
//
// What a version gives it (`Topology`): the vertices' keys, each vertex's links that pass the
// two-way check, and the next hops of a vertex reached straight from the calculating router. Keys
// are opaque here, apart from telling routers from networks: OSPFv2 keys a network by its DR's
// address, OSPFv3 by the DR's router ID and interface ID. Where the prefixes come from is the
// version's too (OSPFv2: network masks and stub links; OSPFv3: intra-area-prefix LSAs), offered
// through `routeSet`, so a prefix of either family is one route with joined next hops.
//
// The calculation:
// - Of candidate vertices at the same distance, networks are taken before routers (16.1 step 3),
//   so every equal-cost path through a network is found.
// - Equal-cost parents join their next hops (16.1.1). A vertex reached from the calculating
//   router, or from a network the calculating router is a parent of, takes the next hops the
//   version names; any other inherits its parent's.
// - Every way a vertex or prefix was offered is kept, the losing ones included.
import { formatAddress } from '../ip';

export type Family = 4 | 6;

const bits = (family: Family) => (family === 4 ? 32 : 128);
export const prefixMask = (length: number, family: Family) => {
	const width = BigInt(bits(family));
	return length === 0 ? 0n : ((1n << width) - 1n) ^ ((1n << (width - BigInt(length))) - 1n);
};
export const inPrefix = (address: bigint, network: bigint, length: number, family: Family) =>
	(address & prefixMask(length, family)) === (network & prefixMask(length, family));
export const prefixText = (network: bigint, length: number, family: Family) => `${formatAddress(network & prefixMask(length, family), family)}/${length}`;

// Router IDs and OSPFv2 addresses, dotted.
export const idText = (id: bigint) => formatAddress(id, 4);
export const routerKey = (id: bigint) => `r:${idText(id)}`;
// The router ID or address in a vertex's key, or the DR's in an OSPFv3 network's.
export function keyId(key: string): bigint {
	const [a, b, c, d] = key.slice(2).split('.').map(BigInt);
	return (a << 24n) | (b << 16n) | (c << 8n) | d;
}
export const isNetworkKey = (key: string) => key.startsWith('n:');

// What the calculating router does with a packet for a destination. router null: the
// destination is directly connected. address: the neighbor's interface address, null when it
// cannot be told. out: the calculating router's own interface address for the link (or interface
// index), null for a stub network of its own. family 6 (OSPFv3): address is the neighbor's
// link-local address and out the calculating router's interface ID; absent for OSPFv2.
export interface NextHop {
	router: bigint | null;
	address: bigint | null;
	out: bigint | null;
	family?: 6;
}

// A way the calculation reached a vertex or a prefix: from which vertex, at what total cost.
export interface Offer {
	from: string;
	cost: number;
}

export interface Reached {
	key: string;
	cost: number;
	nextHops: NextHop[];
	// The vertices it is reached from at its cost (several for equal-cost paths).
	parents: string[];
	// Every way it was offered, the losing ones included, cheapest first.
	offers: Offer[];
}

export interface Route {
	family: Family;
	network: bigint;
	length: number;
	cost: number;
	nextHops: NextHop[];
	// transit: a network vertex of the tree; stub: a prefix of a router.
	kind: 'transit' | 'stub';
	// The vertices it is reached from at its cost.
	from: string[];
	offers: Offer[];
}

export const hopAddress = (h: NextHop) => (h.address === null ? null : h.family === 6 ? formatAddress(h.address, 6) : idText(h.address));
export const hopOut = (h: NextHop) => (h.out === null ? null : h.family === 6 ? `interface ${h.out}` : idText(h.out));
export const hopKey = (h: NextHop) => `${h.router === null ? '-' : idText(h.router)}|${hopAddress(h) ?? '-'}|${hopOut(h) ?? '-'}`;

export function joinHops(into: NextHop[], add: NextHop[]) {
	const seen = new Set(into.map(hopKey));
	for (const h of add) {
		const k = hopKey(h);
		if (!seen.has(k)) {
			seen.add(k);
			into.push(h);
		}
	}
}

const byHop = (a: NextHop, b: NextHop) => (hopKey(a) < hopKey(b) ? -1 : hopKey(a) > hopKey(b) ? 1 : 0);
const sortOffers = (offers: Offer[]) => [...offers].sort((a, b) => a.cost - b.cost || (a.from < b.from ? -1 : 1));

// A link that passed the two-way check, from the vertex whose links were asked for. link: the
// version's own record of it, handed back to `fromRoot` and `fromRootLan`.
export interface Arc<L> {
	to: string;
	cost: number;
	link: L;
}

export interface Topology<L> {
	root: string;
	// Asked once per vertex, when it joins the tree, so notes about its links come in tree order.
	arcs(key: string): Arc<L>[];
	// The next hops of a vertex reached straight from the calculating router over `arc`.
	fromRoot(arc: Arc<L>): NextHop[];
	// The next hops of a router reached over `arc` from network `lan`, which the calculating
	// router is a parent of (16.1.1: the network directly connects them).
	fromRootLan(lan: string, arc: Arc<L>): NextHop[];
}

// The shortest-path tree, in the order vertices were added, the root first. Vertices reached but
// never added cannot occur: every offered vertex is added once the cheaper ones are.
export function shortestTree<L>(t: Topology<L>): Reached[] {
	interface State {
		key: string;
		cost: number;
		parents: string[];
		nextHops: NextHop[];
		offers: Offer[];
		done: boolean;
	}
	const states = new Map<string, State>();
	states.set(t.root, { key: t.root, cost: 0, parents: [], nextHops: [], offers: [], done: false });
	const tree: State[] = [];

	const hopsVia = (v: State, arc: Arc<L>): NextHop[] => {
		if (v.key === t.root) return t.fromRoot(arc);
		if (isNetworkKey(v.key) && v.parents.includes(t.root)) return t.fromRootLan(v.key, arc);
		return v.nextHops;
	};

	for (;;) {
		let next: State | undefined;
		for (const s of states.values()) {
			if (s.done) continue;
			if (!next || s.cost < next.cost || (s.cost === next.cost && isNetworkKey(s.key) && !isNetworkKey(next.key))) next = s;
		}
		if (!next) break;
		next.done = true;
		tree.push(next);
		for (const arc of t.arcs(next.key)) {
			if (arc.to === t.root) continue;
			const cost = next.cost + arc.cost;
			let w = states.get(arc.to);
			if (!w) {
				w = { key: arc.to, cost: Infinity, parents: [], nextHops: [], offers: [], done: false };
				states.set(arc.to, w);
			}
			w.offers.push({ from: next.key, cost });
			if (w.done || cost > w.cost) continue;
			const hops = hopsVia(next, arc);
			if (cost < w.cost) {
				w.cost = cost;
				w.parents = [next.key];
				w.nextHops = [...hops];
			} else {
				if (!w.parents.includes(next.key)) w.parents.push(next.key);
				joinHops(w.nextHops, hops);
			}
		}
	}

	return tree.map((s) => ({ key: s.key, cost: s.cost, nextHops: [...s.nextHops].sort(byHop), parents: s.parents, offers: sortOffers(s.offers) }));
}

// The prefixes reached through the tree: the cheapest offer of each, equal offers joined.
export function routeSet() {
	const routes = new Map<string, Route>();
	return {
		offer(family: Family, network: bigint, length: number, kind: Route['kind'], from: string, cost: number, hops: NextHop[]) {
			const masked = network & prefixMask(length, family);
			const k = prefixText(masked, length, family);
			let r = routes.get(k);
			if (!r) {
				r = { family, network: masked, length, cost: Infinity, nextHops: [], kind, from: [], offers: [] };
				routes.set(k, r);
			}
			r.offers.push({ from, cost });
			if (cost > r.cost) return;
			if (cost < r.cost) {
				r.cost = cost;
				r.nextHops = [];
				r.from = [];
				r.kind = kind;
			}
			if (!r.from.includes(from)) r.from.push(from);
			joinHops(r.nextHops, hops);
		},
		// IPv4 before IPv6, then by network and length.
		routes(): Route[] {
			return [...routes.values()]
				.map((r) => ({ ...r, nextHops: [...r.nextHops].sort(byHop), offers: sortOffers(r.offers) }))
				.sort((a, b) => a.family - b.family || (a.network < b.network ? -1 : a.network > b.network ? 1 : a.length - b.length));
		},
	};
}
