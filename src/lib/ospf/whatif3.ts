// The what-if for OSPFv3: a change made to the database as the other routers would see it, and
// the names the page gives links, LANs and changes. What is compared and ranked is whatif.ts's.
//
// How a change reaches the database:
// - A link between two routers taken away: with `iface`, that one link (router a's link with that
//   interface ID and router b's link back whose neighbor interface ID it is), so one of parallel
//   links can go alone; without, every link between the two.
// - A router's link to a LAN taken away: its transit link goes, and the network LSA no longer
//   lists it.
// - A router taken away: its router LSAs and the prefix LSAs that refer to them go, every network
//   LSA stops listing it, and its neighbors' links to it go.
// - A cost changed: router `from`'s link (with `iface`, that one) toward the router or LAN.
//
// Readings, kept here so they can be revisited:
// - An OSPFv3 router's prefixes are not tied to its links in the database (they are in its
//   intra-area-prefix LSA, not in the router LSA's links as OSPFv2's stub networks are), so a
//   link taken away leaves the prefixes advertised; only a router taken away takes its own.
// - As in whatif.ts, a LAN whose DR's link goes keeps its network LSA's key and its prefixes: the
//   new DR reissues them, and the routes through the LAN are the same either way.
import { formatAddress } from '../ip';
import { idText, keyId, prefixText, routerKey } from './paths';
import { type Database3, OSPFV3, network3Key, routersOf, vertex3Name } from './spf3';
import { type Adapter, type Change, V2, type SweepRequest, type SweepResult, changeWords, sweepTableWith } from './whatif';
import type { Database } from './spf';
import type { Lsdb } from './table';

const networkOf = (key: string) => {
	const [dr, iface] = key.slice(2).split('/');
	return { dr: keyId(`r:${dr}`), iface: Number(iface) };
};

export function applyChanges3(db: Database3, changes: Change[]): Database3 {
	let routers = db.routers.map((r) => ({ ...r, links: [...r.links] }));
	let networks = db.networks.map((n) => ({ ...n, attached: [...n.attached] }));
	let prefixes = db.prefixes;
	for (const c of changes) {
		if (c.kind === 'router') {
			const id = keyId(c.id);
			routers = routers.filter((r) => r.id !== id).map((r) => ({ ...r, links: r.links.filter((l) => l.kind === 'transit' || l.neighbor !== id) }));
			networks = networks.map((n) => ({ ...n, attached: n.attached.filter((x) => x !== id) }));
			prefixes = prefixes.filter((p) => !(p.ref.kind === 'router' && p.ref.id === id));
		} else if (c.kind === 'link') {
			if (c.a.startsWith('r:') && c.b.startsWith('r:')) {
				const [x, y] = [keyId(c.a), keyId(c.b)];
				routers = routers.map((r) => {
					if (r.id === x) return { ...r, links: r.links.filter((l) => !(l.kind !== 'transit' && l.neighbor === y && (c.iface === undefined || l.iface === c.iface))) };
					if (r.id === y) return { ...r, links: r.links.filter((l) => !(l.kind !== 'transit' && l.neighbor === x && (c.iface === undefined || l.neighborIface === c.iface))) };
					return r;
				});
			} else {
				const [router, lan] = c.a.startsWith('r:') ? [keyId(c.a), networkOf(c.b)] : [keyId(c.b), networkOf(c.a)];
				routers = routers.map((r) =>
					r.id === router ? { ...r, links: r.links.filter((l) => !(l.kind === 'transit' && l.neighbor === lan.dr && l.neighborIface === lan.iface)) } : r,
				);
				networks = networks.map((n) => (n.dr === lan.dr && n.iface === lan.iface ? { ...n, attached: n.attached.filter((x) => x !== router) } : n));
			}
		} else {
			const from = keyId(c.from);
			const toRouter = c.to.startsWith('r:');
			const to = toRouter ? keyId(c.to) : 0n;
			const lan = toRouter ? null : networkOf(c.to);
			routers = routers.map((r) =>
				r.id !== from
					? r
					: {
							...r,
							links: r.links.map((l) =>
								(toRouter ? l.kind === 'p2p' && l.neighbor === to && (c.iface === undefined || l.iface === c.iface) : l.kind === 'transit' && l.neighbor === lan!.dr && l.neighborIface === lan!.iface)
									? { ...l, metric: c.metric }
									: l,
							),
						},
			);
		}
	}
	return { ...db, routers, networks, prefixes };
}

// Every link and router that could fail: each point-to-point link listed both ways (each of
// parallel links on its own), each router's link to a LAN that lists it, and each router but
// the one calculating.
export function failures3(db: Database3, root: bigint): Change[] {
	const routers = routersOf(db);
	const changes: Change[] = [];
	const seen = new Set<string>();
	for (const r of routers.values()) {
		for (const l of r.links) {
			if (l.kind === 'p2p') {
				const w = routers.get(l.neighbor);
				if (!w || !w.links.some((m) => m.kind === 'p2p' && m.neighbor === r.id)) continue;
				// Each link once, from the router with the smaller key.
				if (routerKey(r.id) > routerKey(w.id)) continue;
				changes.push({ kind: 'link', a: routerKey(r.id), b: routerKey(w.id), iface: l.iface });
			} else if (l.kind === 'transit') {
				const key = network3Key(l.neighbor, l.neighborIface);
				const n = db.networks.find((x) => x.dr === l.neighbor && x.iface === l.neighborIface);
				if (!n || !n.attached.includes(r.id) || seen.has(`${r.id} ${key}`)) continue;
				seen.add(`${r.id} ${key}`);
				changes.push({ kind: 'link', a: routerKey(r.id), b: key });
			}
		}
	}
	for (const r of routers.values()) if (r.id !== root) changes.push({ kind: 'router', id: routerKey(r.id) });
	return changes;
}

const lanPrefix3 = (db: Database3, key: string): string | null => {
	const { dr, iface } = networkOf(key);
	const p = db.prefixes.find((x) => x.ref.kind === 'network' && x.ref.dr === dr && x.ref.iface === iface && x.prefixes.some((y) => !y.nu));
	const first = p?.prefixes.find((y) => !y.nu);
	return first ? prefixText(first.network, first.length, 6) : null;
};

// More than one point-to-point link between two routers, so a change must name its interface.
const parallel = (db: Database3, a: string, b: string) => {
	const [x, y] = [keyId(a), keyId(b)];
	return (routersOf(db).get(x)?.links.filter((l) => l.kind === 'p2p' && l.neighbor === y).length ?? 0) > 1;
};

export function changeLabel3(c: Change, db: Database3): string {
	const name = (key: string) => (key.startsWith('r:') ? key.slice(2) : `the LAN ${lanPrefix3(db, key) ?? vertex3Name(key).replace(/^the network /, '')}`);
	const on = (a: string, b: string, iface?: number) => (iface !== undefined && b.startsWith('r:') && parallel(db, a, b) ? ` on ${a.slice(2)}’s interface ${iface}` : '');
	return changeWords(c, name, on);
}

export const V3: Adapter<Database3> = {
	version: 3,
	table: OSPFV3,
	routers: (db) => [...routersOf(db).values()],
	apply: applyChanges3,
	failures: failures3,
	label: changeLabel3,
	lanPrefix: lanPrefix3,
	vertexName: vertex3Name,
	links: (db) =>
		[...routersOf(db).values()].flatMap((r) =>
			r.links.flatMap((l) =>
				l.kind === 'p2p'
					? [{ from: routerKey(r.id), to: routerKey(l.neighbor), metric: l.metric, iface: l.iface, neighborIface: l.neighborIface }]
					: l.kind === 'transit'
						? [{ from: routerKey(r.id), to: network3Key(l.neighbor, l.neighborIface), metric: l.metric }]
						: [],
			),
		),
	members: (db) => db.networks.flatMap((n) => n.attached.map((id) => ({ network: network3Key(n.dr, n.iface), router: routerKey(id) }))),
	advertised: (db) => db.prefixes.flatMap((p) => p.prefixes.filter((x) => !x.nu).map((x) => prefixText(x.network, x.length, 6))),
};

// A forwarding address or next hop, in its family's form, for the view.
export const addressText = (value: bigint, family: 4 | 6) => (family === 6 ? formatAddress(value, 6) : idText(value));

// The worker's side: the sweep for either version.
export const handleSweep = ({ lsdb, area, root, version }: SweepRequest): SweepResult => ({
	kind: 'sweep',
	sweep: version === 3 ? sweepTableWith(V3, lsdb as Lsdb<Database3>, area, root) : sweepTableWith(V2, lsdb as Lsdb<Database>, area, root),
});
