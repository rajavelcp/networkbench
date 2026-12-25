// Which interface of one paste connects to which of the other. The visitor chooses; this offers a
// first choice when the pastes say so themselves: a subnet both ends share, descriptions that name
// the other device or its port, or a single interface on each side. Otherwise it offers none.

import { interfaceName } from '../config/references';
import { type Device, type Interface, addressesOf, bundleOf, find, subinterfacesOf } from './read';

// The interfaces a cable can be in, port-channels first.
export function ports(d: Device): Interface[] {
	const all = [...d.interfaces.values()];
	return [...all.filter((i) => i.kind === 'channel'), ...all.filter((i) => i.kind === 'physical')];
}

const descriptionOf = (i: Interface) => find(i.lines, /^description (.+)$/i)?.m[1].toLowerCase() ?? '';

function sharedSubnet(da: Device, a: Interface, db: Device, b: Interface): number {
	const every = (d: Device, i: Interface) => [i, ...subinterfacesOf(d, i)].flatMap((o) => [...addressesOf(d, o, 4), ...addressesOf(d, o, 6)]);
	let best = 0;
	for (const x of every(da, a)) {
		for (const y of every(db, b)) {
			if (x.subnet.family !== y.subnet.family || x.subnet.prefix !== y.subnet.prefix || x.subnet.network !== y.subnet.network) continue;
			// A link-local or loopback-sized block says nothing; a two-address one is this link.
			if (x.subnet.prefix < x.subnet.bits) best = Math.max(best, x.subnet.bits - x.subnet.prefix <= 2 ? 6 : 4);
		}
	}
	return best;
}

// Whether a description names a device, or one of its interfaces ("to CORE1 Gi1/0/24").
function names(text: string, d: Device, i: Interface): number {
	if (!text) return 0;
	const words = text.split(/[\s,;:()[\]|_<>]+/).filter(Boolean);
	const host = d.hostname.toLowerCase();
	// "to-CORE1-uplink" names CORE1, and "CORE10" and "CORE1-2" are other devices.
	const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const device = !!host && new RegExp(`(?<![a-z\\d])${escaped}(?![a-z\\d]|-\\d)`).test(words.join('_'));
	const spaced = words.map((w, n) => (/^[a-z-]+$/.test(w) && /^\d/.test(words[n + 1] ?? '') ? `${w}${words[n + 1]}` : w));
	const port = spaced.some((w) => /\d/.test(w) && interfaceName(w) === i.id);
	return device ? (port ? 5 : 2) : port ? 1 : 0;
}

export function guessPair(da: Device, db: Device): { a: string; b: string; why: string } | null {
	// Management ports share a subnet with every other device's.
	const offered = (d: Device) => ports(d).filter((i) => !i.id.startsWith('mgmt') && !/^(management|mgmt-?(vrf|intf))$/i.test(i.vrf));
	const [pa, pb] = [offered(da), offered(db)];
	if (!pa.length || !pb.length) return null;
	const bundle = (d: Device, i: Interface) => {
		const id = `port-channel${bundleOf(i)?.group}`;
		return d.interfaces.has(id) ? id : i.id;
	};
	const scored = pa.flatMap((a) =>
		pb.map((b) => {
			const [subnet, said] = [sharedSubnet(da, a, db, b), names(descriptionOf(a), db, b) + names(descriptionOf(b), da, a)];
			return { a, b, score: subnet + said, why: subnet >= said ? 'they share a subnet' : 'their descriptions name each other' };
		}),
	);
	const top = Math.max(...scored.map((s) => s.score));
	if (top >= 4) {
		const best = scored.filter((s) => s.score === top);
		const key = (s: (typeof best)[number]) => `${bundle(da, s.a)} ${bundle(db, s.b)}`;
		// Several members of one port-channel are one link.
		if (new Set(best.map(key)).size === 1) {
			const whole = best.length > 1 && da.interfaces.get(bundle(da, best[0].a))?.kind === 'channel' && db.interfaces.get(bundle(db, best[0].b))?.kind === 'channel';
			return whole ? { a: bundle(da, best[0].a), b: bundle(db, best[0].b), why: best[0].why } : { a: best[0].a.id, b: best[0].b.id, why: best[0].why };
		}
		return null;
	}
	const single = (d: Device, list: Interface[]) => {
		const wholes = new Set(list.map((i) => bundle(d, i)));
		return wholes.size === 1 ? (list.length === 2 && list[1].kind === 'physical' ? list[1] : list[0]) : null;
	};
	const [a, b] = [single(da, pa), single(db, pb)];
	return a && b ? { a: a.id, b: b.id, why: 'each paste has one' } : null;
}
