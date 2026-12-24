// What the OSPFv2 and OSPFv3 trees (spf.ts and spf3.ts) have in common: the checks on the links of
// an area's routers and networks, and the notes about them.
import { capital } from '../format';
import { type Arc, idText, isNetworkKey, routerKey } from './paths';

// RFC 6987's MaxLinkMetric, which a stub router (Cisco max-metric router-lsa) puts on its links.
export const MAX_LINK_METRIC = 0xffff;

export type NoteKind =
	| 'one-way'
	| 'missing'
	| 'max-age'
	| 'virtual-link'
	| 'duplicate'
	| 'max-metric'
	| 'unreached'
	// OSPFv3: a router with the V6 or R bit clear.
	| 'not-transit';

export interface Note {
	kind: NoteKind;
	// The vertices it is about.
	about: string[];
	text: string;
}

type AreaLink = { kind: 'p2p' | 'virtual'; neighbor: bigint; metric: number } | { kind: 'transit' | 'stub'; metric: number };

interface AreaRouter<Link> {
	id: bigint;
	links: Link[];
}

export interface Area<Link> {
	routers: Map<bigint, AreaRouter<Link>>;
	// By the network's key.
	networks: Map<string, { attached: bigint[] }>;
	// The key of the network a transit link goes to.
	networkOf(link: Link): string;
	// A vertex in a sentence.
	nameOf(key: string): string;
	// Whether a router can be reached, for a version that has bits to say it cannot.
	usable(router: bigint): boolean;
	notes: Note[];
	limits: string[];
}

// Notes on a router whose links are not all used as they stand: virtual links, and a stub router.
export function noteLinks<Link extends AreaLink>({ id, links }: AreaRouter<Link>, { notes, limits }: Pick<Area<Link>, 'notes' | 'limits'>, everyLink: string) {
	const about = [routerKey(id)];
	const virtual = links.flatMap((l) => (l.kind === 'virtual' ? [idText(l.neighbor)] : []));
	if (virtual.length) {
		const reason = `router ${idText(id)} has a virtual link to ${virtual.join(', ')}`;
		notes.push({ kind: 'virtual-link', about, text: `${capital(reason)}. Virtual links are not modelled yet, so it is left out.` });
		limits.push(reason);
	}
	const used = links.filter((l) => l.kind === 'p2p' || l.kind === 'transit');
	if (used.length && used.every((l) => l.metric === MAX_LINK_METRIC))
		notes.push({
			kind: 'max-metric',
			about,
			text: `Router ${idText(id)} advertises ${everyLink} at 65535, as a stub router does (max-metric router-lsa, RFC 6987). Paths through it are used only when there is no other way.`,
		});
}

// The links the tree can follow from each vertex, by the two-way check: a link counts only when
// its far end lists one back. The ones that fail are noted, once each. An arc's `link` is on the
// router's side: the "from" router's link, or for a network to router arc, the router's transit
// link.
export function areaArcs<Link extends AreaLink>({ routers, networks, networkOf, nameOf, usable, notes, limits }: Area<Link>) {
	const routerAt = new Map([...routers.values()].map((r) => [routerKey(r.id), r]));
	const noted = new Set<string>();
	const note = (kind: NoteKind, about: string[], text: string) => {
		const k = `${kind} ${about.join(' ')}`;
		if (noted.has(k)) return;
		noted.add(k);
		notes.push({ kind, about, text });
	};

	const toRouter = (from: AreaRouter<Link>, link: Link, neighbor: bigint): Arc<Link>[] => {
		const [key, to] = [routerKey(from.id), routerKey(neighbor)];
		const [name, far] = [`Router ${idText(from.id)}`, idText(neighbor)];
		const router = routers.get(neighbor);
		if (!router) {
			note('missing', [key, to], `${name} has a point-to-point link to ${far}, which has no router LSA, so the link is not used.`);
			return [];
		}
		if (!router.links.some((l) => l.kind === 'p2p' && l.neighbor === from.id)) {
			note('one-way', [key, to], `${name} lists a point-to-point link to ${far}, which lists none back, so the link is not used.`);
			return [];
		}
		return usable(router.id) ? [{ to, cost: link.metric, link }] : [];
	};

	const toNetwork = (from: AreaRouter<Link>, link: Link): Arc<Link>[] => {
		const [key, to] = [routerKey(from.id), networkOf(link)];
		const name = `Router ${idText(from.id)}`;
		const network = networks.get(to);
		if (!network) {
			// A network left out for another reason is in the limits already.
			if (!limits.some((l) => l.startsWith(nameOf(to))))
				note('missing', [key, to], `${name} has a transit link to ${nameOf(to)}, which has no network LSA, so the link is not used.`);
			return [];
		}
		if (!network.attached.includes(from.id)) {
			note('one-way', [key, to], `${name} lists a transit link to ${nameOf(to)}, whose network LSA does not list it, so the link is not used.`);
			return [];
		}
		return [{ to, cost: link.metric, link }];
	};

	const fromNetwork = (key: string, id: bigint): Arc<Link>[] => {
		const to = routerKey(id);
		const router = routers.get(id);
		if (!router) {
			note('missing', [key, to], `${capital(nameOf(key))} lists router ${idText(id)}, which has no router LSA.`);
			return [];
		}
		const back = router.links.find((l) => l.kind === 'transit' && networkOf(l) === key);
		if (!back) {
			note('one-way', [key, to], `${capital(nameOf(key))} lists router ${idText(id)}, which has no transit link to it, so it is not reached through the network.`);
			return [];
		}
		return usable(id) ? [{ to, cost: 0, link: back }] : [];
	};

	return (key: string): Arc<Link>[] => {
		if (isNetworkKey(key)) return networks.get(key)?.attached.flatMap((id) => fromNetwork(key, id)) ?? [];
		const router = routerAt.get(key);
		return router?.links.flatMap((link) => (link.kind === 'p2p' ? toRouter(router, link, link.neighbor) : link.kind === 'transit' ? toNetwork(router, link) : [])) ?? [];
	};
}

// The routers and networks the tree does not reach.
export const unreachedIn = <Link>({ routers, networks }: Area<Link>, tree: { key: string }[]) => {
	const inTree = new Set(tree.map((s) => s.key));
	return [...[...routers.keys()].map(routerKey), ...networks.keys()].filter((key) => !inTree.has(key));
};

export function noteUnreached<Link>(keys: string[], { nameOf, notes, limits }: Area<Link>, root: bigint) {
	for (const key of keys)
		notes.push({
			kind: 'unreached',
			about: [key],
			text: limits.length
				? `${capital(nameOf(key))} is not reached; it may be reached through what is not modelled.`
				: `${capital(nameOf(key))} is in the database but not reachable from ${idText(root)}.`,
		});
}
