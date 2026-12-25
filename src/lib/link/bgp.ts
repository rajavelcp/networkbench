// The BGP part of the link config checker: the sessions between the two devices, found from the
// neighbor lines of one that name an address of the other. Follows Cisco's "Troubleshoot Border
// Gateway Protocol Basic Issues" (AS numbers, source address, TTL, password, address families)
// and the IOS XE guide on neighbor session options (TTL security).

import { type Family, formatAddress, parseAddress, parseSubnet } from '../ip';
import { listed } from '../format';
import { interfaceName } from '../config/references';
import { type ConfigLine, walk } from '../config/tree';
import { type Device, type Interface, addressesOf } from './read';
import { type Cell, type Section, Rows } from './result';
import { sameSecret } from './secret';

// A line of a neighbor, without "neighbor 192.0.2.1", which NX-OS puts in a block of its own.
interface PeerLine {
	text: string;
	line: number;
	family: string;
}

interface Peer {
	address: string;
	family: Family;
	// A range of addresses: "bgp listen range" or an NX-OS neighbor with a prefix.
	range: string | null;
	vrf: string;
	line: number;
	lines: PeerLine[];
	// Peer groups and templates the paste does not hold.
	missing: string[];
}

interface Bgp {
	as: string;
	// The router IDs that a line sets, by VRF.
	routerIds: Map<string, { id: string; line: number }>;
	identifier: string | null;
	members: string[];
	defaultIpv4: boolean;
	localAs: Map<string, string>;
	peers: Peer[];
	// The whole process is shut down (NX-OS).
	down: boolean;
	// Neighbors named by an interface, or by a link-local address on one.
	direct: { name: string; port: string; line: number }[];
}

const text = (node: ConfigLine) => node.words.join(' ');

// "65000.1" as the number it is.
const asNumber = (as: string) => {
	const m = /^(\d+)\.(\d+)$/.exec(as);
	return m ? String(Number(m[1]) * 65536 + Number(m[2])) : as;
};

const familyName = (words: string) => words.toLowerCase().replace(/ vrf \S+$/, '').replace(/ unicast$/, '').trim() || 'ipv4';

// "Ethernet1/1", or the interface of "FE80::2%Vlan10".
const directPort = (name: string) => {
	const at = name.includes('%') ? name.slice(name.indexOf('%') + 1) : name;
	return /^(ethernet|port-channel|vlan|[a-z]*(gige|ethernet))\d/i.test(at) ? interfaceName(at) : null;
};

const canonical = (address: string) => {
	const a = parseAddress(address);
	return a ? { address: formatAddress(a.value, a.family), family: a.family } : null;
};

function newPeer(name: string, vrf: string, line: number): Peer | null {
	const range = name.includes('/') ? parseSubnet(name) : null;
	const at = canonical(range ? name.split('/')[0] : name);
	return at && { ...at, range: range ? name : null, vrf, line, lines: [], missing: [] };
}

// The lines of a neighbor that hold once each has been typed: "no" takes one back, and a second
// remote-as or password replaces the first.
const ONCE = /^(remote-as|update-source|password|ebgp-multihop|ttl-security|local-as|peer-group|transport connection-mode) \S/i;
function add(lines: PeerLine[], next: PeerLine) {
	const command = next.text.toLowerCase();
	const undone = command.startsWith('no ') ? command.slice(3) : null;
	const once = ONCE.exec(command)?.[1];
	for (let n = lines.length - 1; n >= 0; n--) {
		const earlier = lines[n].text.toLowerCase();
		if (lines[n].family !== next.family) continue;
		if (undone === null ? earlier === `no ${command}` || (once && earlier.startsWith(`${once} `)) : earlier === undone || earlier.startsWith(`${undone} `)) lines.splice(n, 1);
	}
	lines.push(next);
}

function readIos(router: ConfigLine, out: Bgp) {
	// The lines of each neighbor or group, by VRF and name.
	const named = new Map<string, { vrf: string; name: string; line: number; lines: PeerLine[] }>();
	const templates = new Map<string, ConfigLine>();
	const ranges: { range: string; group: string; vrf: string; line: number }[] = [];
	const read = (nodes: ConfigLine[], vrf: string, family: string) => {
		for (const node of nodes) {
			const t = text(node);
			const af = /^address-family (.+)$/i.exec(t);
			if (af) {
				read(node.children, / vrf (\S+)$/i.exec(af[1])?.[1] ?? 'default', familyName(af[1]));
				continue;
			}
			const template = /^template peer-session (\S+)$/i.exec(t);
			if (template) templates.set(template[1], node);
			const listen = /^bgp listen range (\S+) peer-group (\S+)$/i.exec(t);
			if (listen) ranges.push({ range: listen[1], group: listen[2], vrf, line: node.line });
			const m = /^(no )?neighbor (\S+)(?: (.+))?$/i.exec(t);
			if (!m) continue;
			const name = canonical(m[2])?.address ?? m[2];
			const key = `${vrf} ${name}`;
			// "no neighbor X", and "no neighbor X remote-as", remove the neighbor.
			if (m[1] && /^(remote-as\b.*)?$/i.test(m[3] ?? '')) named.delete(key);
			if (!m[3] || (m[1] && /^remote-as\b/i.test(m[3]))) continue;
			if (!named.has(key)) named.set(key, { vrf, name, line: node.line, lines: [] });
			add(named.get(key)!.lines, { text: `${m[1] ? 'no ' : ''}${m[3]}`, line: node.line, family });
		}
	};
	read(router.children, 'default', '');

	const inherit = (peer: Peer, group: string, vrf: string) => {
		const from = named.get(`${vrf} ${group}`) ?? named.get(`default ${group}`);
		if (from) peer.lines.push(...from.lines);
		else peer.missing.push(group);
	};
	// A session template, and the ones it inherits from.
	const follow = (peer: Peer, name: string, seen: Set<string>) => {
		if (seen.has(name)) return;
		seen.add(name);
		const from = templates.get(name);
		if (!from) return void peer.missing.push(name);
		peer.lines.push(...from.children.map((c) => ({ text: text(c), line: c.line, family: '' })));
		for (const c of from.children) {
			const more = /^inherit peer-session (\S+)$/i.exec(text(c));
			if (more) follow(peer, more[1], seen);
		}
	};
	for (const { vrf, name, line, lines } of named.values()) {
		const port = directPort(name);
		if (port && !lines.some((l) => /^peer-group$/i.test(l.text))) out.direct.push({ name, port, line });
		const peer = newPeer(name, vrf, line);
		if (!peer) continue;
		// Its own lines come first, so they win over what it inherits.
		peer.lines.push(...lines);
		for (const l of lines) {
			const group = /^peer-group (\S+)$/i.exec(l.text);
			if (group) inherit(peer, group[1], vrf);
		}
		for (const l of [...peer.lines]) {
			const session = /^inherit peer-session (\S+)$/i.exec(l.text);
			if (session) follow(peer, session[1], new Set());
		}
		out.peers.push(peer);
	}
	for (const { range, group, vrf, line } of ranges) {
		const peer = newPeer(range, vrf, line);
		if (!peer) continue;
		inherit(peer, group, vrf);
		out.peers.push(peer);
	}
}

function readNxos(router: ConfigLine, out: Bgp) {
	const templates = new Map<string, ConfigLine>();
	for (const node of router.children) {
		const m = /^template peer(?:-session)? (\S+)$/i.exec(text(node));
		if (m) templates.set(m[1], node);
	}
	const flat = (nodes: ConfigLine[], peer: Peer, seen: Set<string>): PeerLine[] =>
		nodes.flatMap((node): PeerLine[] => {
			const t = text(node);
			const af = /^address-family (.+)$/i.exec(t);
			if (af) return [{ text: 'activate', line: node.line, family: familyName(af[1]) }];
			const from = /^inherit peer(?:-session)? (\S+)$/i.exec(t);
			if (!from) return [{ text: t, line: node.line, family: '' }];
			if (seen.has(from[1])) return [];
			seen.add(from[1]);
			const template = templates.get(from[1]);
			if (!template) peer.missing.push(from[1]);
			return template ? flat(template.children, peer, seen) : [];
		});
	const read = (nodes: ConfigLine[], vrf: string) => {
		for (const node of nodes) {
			const inner = /^vrf (\S+)$/i.exec(text(node));
			if (inner) read(node.children, inner[1]);
			const as = /^local-as (\S+)/i.exec(text(node));
			if (as) out.localAs.set(vrf, asNumber(as[1]));
			const m = /^neighbor (\S+)(?: (remote-as .+))?$/i.exec(text(node));
			const port = m && directPort(m[1]);
			if (port) out.direct.push({ name: m[1], port, line: node.line });
			const peer = m && newPeer(m[1], vrf, node.line);
			if (!peer) continue;
			if (m[2]) peer.lines.push({ text: m[2], line: node.line, family: '' });
			// Its own lines before those of its templates.
			const lines = flat(node.children, peer, new Set());
			const own = new Set(node.children.map((c) => c.line));
			for (const l of lines) if (own.has(l.line)) add(peer.lines, l);
			peer.lines.push(...lines.filter((l) => !own.has(l.line)));
			out.peers.push(peer);
		}
	};
	read(router.children, 'default');
}

export function readBgp(d: Device): Bgp | null {
	const router = d.tree.find((n) => n.lower[0] === 'router' && n.lower[1] === 'bgp' && n.words[2]);
	if (!router) return null;
	const top = (pattern: RegExp) => router.children.map((c) => pattern.exec(text(c))).find(Boolean) ?? null;
	const routerIds: Bgp['routerIds'] = new Map();
	for (const node of walk(router.children)) {
		const m = /^(?:bgp )?router-id (\d\S+)$/i.exec(text(node));
		if (m) routerIds.set(/^(?:vrf|address-family .+ vrf) (\S+)$/i.exec(node.parent === router ? '' : text(node.parent!))?.[1] ?? 'default', { id: m[1], line: node.line });
	}
	const out: Bgp = {
		as: asNumber(router.words[2]),
		routerIds,
		identifier: top(/^(?:bgp )?confederation identifier (\S+)$/i)?.[1] ?? null,
		members: (top(/^(?:bgp )?confederation peers (.+)$/i)?.[1] ?? '').split(' ').filter(Boolean).map(asNumber),
		defaultIpv4: !top(/^no bgp default ipv4-unicast$/i),
		localAs: new Map(),
		peers: [],
		down: d.platform === 'nxos' && !!top(/^shutdown$/i),
		direct: [],
	};
	if (out.identifier) out.identifier = asNumber(out.identifier);
	if (d.platform === 'ios') readIos(router, out);
	else readNxos(router, out);
	return out;
}

const get = (peer: Peer, pattern: RegExp) => {
	for (const l of peer.lines) {
		const m = pattern.exec(l.text);
		if (m) return { m, line: l.line };
	}
	return null;
};
const has = (peer: Peer, command: string) => {
	const found = get(peer, new RegExp(`^(no )?${command}( .*)?$`, 'i'));
	return !!found && !found.m[1];
};

interface Owned {
	iface: Interface;
	address: string;
	contains: (address: string) => boolean;
	point: boolean;
}

// Every address of a device, with the interface that has it.
function owned(d: Device): Owned[] {
	const out: Owned[] = [];
	for (const iface of d.interfaces.values()) {
		for (const family of [4, 6] as const) {
			for (const { subnet } of addressesOf(d, iface, family)) {
				const contains = (address: string) => {
					const a = parseAddress(address);
					return a?.family === family && (a.value & subnet.netmask) === subnet.network;
				};
				out.push({ iface, address: formatAddress(subnet.address, family), contains, point: subnet.bits - subnet.prefix <= 2 && subnet.prefix < subnet.bits });
			}
		}
	}
	return out;
}

interface End {
	d: Device;
	bgp: Bgp;
	has: Owned[];
}

// The address a neighbor's session leaves from: its update-source, or the interface that shares a
// subnet with the neighbor. Null when neither is in the paste.
function sourceOf(end: End, peer: Peer): string | null {
	const family = (o: Owned) => o.address.includes(':') === (peer.family === 6);
	const set = get(peer, /^update-source (.+)$/i);
	if (set) return end.has.find((o) => o.iface.id === interfaceName(set.m[1]) && family(o))?.address ?? null;
	return end.has.find((o) => o.iface.vrf === peer.vrf && o.contains(peer.address))?.address ?? null;
}

const connected = (end: End, peer: Peer) => end.has.some((o) => o.iface.vrf === peer.vrf && o.contains(peer.address));

// The AS numbers a device answers with towards this neighbor.
function answersAs(end: End, peer: Peer, askerAs: string): string[] {
	const { bgp } = end;
	const local = get(peer, /^local-as (\S+)(.*)$/i);
	const real = bgp.identifier && bgp.as !== askerAs && !bgp.members.includes(askerAs) ? bgp.identifier : bgp.as;
	if (local) return /dual-as/i.test(local.m[2]) ? [asNumber(local.m[1]), real] : [asNumber(local.m[1])];
	return [bgp.localAs.get(peer.vrf) ?? real];
}

function familiesOf(end: End, peer: Peer): Map<string, { line?: number }> {
	const out = new Map<string, { line?: number }>();
	const off = new Set<string>();
	for (const l of peer.lines) {
		const name = l.family || 'ipv4';
		if (/^no activate$/i.test(l.text)) off.add(name);
		if (/^activate$/i.test(l.text) && !off.has(name) && !out.has(name)) out.set(name, { line: l.line });
	}
	if (end.d.platform === 'ios' && peer.vrf === 'default' && end.bgp.defaultIpv4 && !off.has('ipv4') && !out.has('ipv4')) out.set('ipv4', {});
	return out;
}

// The TTL of the packets a neighbor's session is sent with.
function ttlOf(peer: Peer, external: boolean): number {
	const hops = get(peer, /^ebgp-multihop(?: (\d+))?$/i);
	if (!external || has(peer, 'ttl-security hops \\d+')) return 255;
	return hops ? Number(hops.m[1] ?? 255) : 1;
}

function compareSession(a: End, pa: Peer, b: End, pb: Peer): Section {
	const rows = new Rows(`BGP session ${pb.range ?? pb.address} to ${pa.range ?? pa.address}${pa.vrf === 'default' && pb.vrf === 'default' ? '' : ` (VRF ${pa.vrf === pb.vrf ? pa.vrf : `${pa.vrf} and ${pb.vrf}`})`}`);
	const at = (p: Peer): Cell => ({ text: `neighbor ${p.range ?? p.address}`, line: p.line });
	const missing = [...pa.missing, ...pb.missing];
	if (missing.length) rows.add('Peer group or template', at(pa), at(pb), 'unknown', `${missing.join(', ')} is not in the paste, so what it sets is not compared.`);
	const partial = missing.length > 0;

	// The address the far end names must be in the VRF this end's neighbor line is in.
	const place = (end: End, peer: Peer, named: Peer) => {
		const owners = named.range ? [] : end.has.filter((o) => o.address === named.address);
		return owners.length && !owners.some((o) => o.iface.vrf === peer.vrf) ? owners[0].iface : null;
	};
	const [va, vb] = [place(a, pa, pb), place(b, pb, pa)];
	if (va || vb) {
		const show = (peer: Peer, i: Interface | null): Cell => ({ text: i ? `neighbor in ${peer.vrf}, ${i.name} in ${i.vrf}` : `neighbor in ${peer.vrf}`, line: peer.line });
		rows.add('VRF', show(pa, va), show(pb, vb), 'fault', `On ${listed([va && a.d.name, vb && b.d.name].filter(Boolean) as string[])} the neighbor line is in another VRF than the address the other end calls, so the session is refused.`);
	}

	const [sa, sb] = [sourceOf(a, pa), sourceOf(b, pb)];
	const shut = [a.bgp.down || has(pa, 'shutdown'), b.bgp.down || has(pb, 'shutdown')];
	if (shut[0] || shut[1]) rows.add('State', { text: shut[0] ? 'shutdown' : 'enabled' }, { text: shut[1] ? 'shutdown' : 'enabled' }, 'fault', 'The neighbor or its BGP process is shut down, so there is no session.');
	const connects = (p: Peer) => get(p, /^transport connection-mode (active|passive)$/i);
	const [ma, mb] = [connects(pa), connects(pb)];
	if (ma && mb) {
		const both = ma.m[1].toLowerCase() === mb.m[1].toLowerCase();
		rows.add('Connection mode', { text: ma.m[1], line: ma.line }, { text: mb.m[1], line: mb.line }, both ? 'fault' : 'same', both ? `Both ends are ${ma.m[1].toLowerCase()}, so ${ma.m[1].toLowerCase() === 'passive' ? 'neither opens the session' : 'neither accepts the session the other opens'}.` : '');
	}

	// A session opens when one end calls from the address the other names. A range only answers.
	const source = (s: string | null): Cell => ({ text: s ? `from ${s}` : 'not known' });
	if (!pa.range && !pb.range) {
		const [opensA, opensB] = [sa === null ? null : sa === pb.address, sb === null ? null : sb === pa.address];
		const say = (result: 'fault' | 'warning' | 'unknown' | 'same', message = '') => rows.add('Source address', source(sa), source(sb), result, message);
		if (opensA && opensB) say('same');
		else if (opensA || opensB) {
			const [good, other] = opensA ? [a.d.name, b.d.name] : [b.d.name, a.d.name];
			const named = get(opensA ? pb : pa, /^update-source (.+)$/i);
			const unsure = opensA === null || opensB === null;
			say(
				'warning',
				unsure && named
					? `${good} calls from the address the other end names. ${other} calls from ${named.m[1]}, which has no address in the paste. If it is not the one ${good} names, only ${good} can open the session.`
					: unsure
					? `${good} calls from the address the other end names. ${other} has no “update-source”, so it calls from the interface its route goes out of, which may be another address. Then only ${good} can open the session.`
					: `Only ${good} calls from the address the other end names, so only it can open the session. Check the “update-source” on ${other}.`,
			);
		}
		else if (opensA === null || opensB === null) say('unknown', 'The address an end calls from is that of its “update-source”, or depends on its routing table. The paste does not show it.');
		else say('fault', 'Neither end calls from the address the other one names, so each refuses the other. Check the “update-source” lines.');
	}

	const [ra, rb] = [get(pa, /^remote-as (\S+)(?: alternate-as (.+))?/i), get(pb, /^remote-as (\S+)(?: alternate-as (.+))?/i)];
	// The AS numbers a remote-as line takes: a listen range can name more than one.
	const taken = (asked: NonNullable<ReturnType<typeof get>>) => [asked.m[1], ...(asked.m[2] ?? '').split(' ').filter(Boolean)].map(asNumber);
	// eBGP or iBGP: the neighbor's AS against the one this end speaks as.
	const external = (end: End, peer: Peer, asked: ReturnType<typeof get>) => {
		const word = asked?.m[1].toLowerCase();
		if (!asked || word === 'route-map') return null;
		return word === 'external' || word === 'internal' ? word === 'external' : !taken(asked).some((as) => answersAs(end, peer, as).includes(as));
	};
	const checkAs = (own: End, peer: Peer, asked: ReturnType<typeof get>, far: End, farPeer: Peer) => {
		const answers = answersAs(far, farPeer, own.bgp.as);
		const asks: Cell = asked ? { text: `expects AS ${asked.m[2] ? taken(asked).join(' or ') : asked.m[1]}`, line: asked.line } : { text: 'remote-as not set' };
		const is: Cell = { text: `is AS ${answers.join(' or ')}` };
		const mine = answersAs(own, peer, far.bgp.as)[0];
		const word = asked?.m[1].toLowerCase();
		const fits = word === 'external' ? !answers.includes(mine) : word === 'internal' ? answers.includes(mine) : !!asked && taken(asked).some((as) => answers.includes(as));
		const setting = `AS number of ${far.d.name}`;
		const [ca, cb] = own.d.side === 'a' ? [asks, is] : [is, asks];
		if (!asked) rows.add(setting, ca, cb, partial ? 'unknown' : 'fault', partial ? 'The remote AS may be set in the missing peer group or template.' : `${own.d.name} has no remote-as for this neighbor, so there is no session.`);
		else if (word === 'route-map') rows.add(setting, ca, cb, 'unknown', `${own.d.name} takes the AS numbers a route-map allows, which this tool does not read.`);
		else rows.add(setting, ca, cb, fits ? 'same' : 'fault', fits ? '' : `${own.d.name} expects another AS number than ${far.d.name} answers with, so the session is refused.`);
	};
	checkAs(a, pa, ra, b, pb);
	checkAs(b, pb, rb, a, pa);

	const [ea, eb] = [external(a, pa, ra), external(b, pb, rb)];
	const [ia, ib] = [a.bgp.routerIds.get(pa.vrf), b.bgp.routerIds.get(pb.vrf)];
	if (ia && ib) {
		const [equal, inside] = [ia.id === ib.id, ea === false || eb === false];
		rows.add('Router ID', { text: ia.id, line: ia.line }, { text: ib.id, line: ib.line }, !equal ? 'same' : inside ? 'fault' : 'warning', equal ? `Both ends have the same BGP router ID, which Cisco’s document gives as a reason for a session to be refused (“BGP identifier wrong”).${inside ? '' : ' RFC 6286 allows it between two AS numbers, so it depends on the software.'}` : '');
	}
	const ttl = (p: Peer): Cell => {
		const line = get(p, /^(ttl-security hops \d+|ebgp-multihop(?: \d+)?|disable-connected-check)$/i);
		return line ? { text: line.m[1], line: line.line } : { text: 'not set' };
	};
	if (ea && eb) {
		const problems: string[] = [];
		for (const [end, peer, other, far] of [[a, pa, pb, b], [b, pb, pa, a]] as const) {
			if (!peer.range && !connected(end, peer) && !get(peer, /^(ttl-security|ebgp-multihop|disable-connected-check)\b/i)) problems.push(`${end.d.name} does not open an eBGP session to an address that is not directly connected without “ebgp-multihop” or “disable-connected-check”.`);
			const guard = get(peer, /^ttl-security hops (\d+)$/i);
			if (guard && ttlOf(other, true) < 255 - Number(guard.m[1])) problems.push(`${end.d.name} drops packets with a TTL under ${255 - Number(guard.m[1])}, and ${far.d.name} sends them with ${ttlOf(other, true)}. Set “ttl-security” on both ends.`);
		}
		const any = [pa, pb].some((p) => get(p, /^(ttl-security|ebgp-multihop|disable-connected-check)\b/i));
		if (problems.length) rows.add('TTL and hops', ttl(pa), ttl(pb), partial ? 'unknown' : 'fault', problems.join(' '));
		else if (any) rows.add('TTL and hops', ttl(pa), ttl(pb), 'same');
	}

	const [ka, kb] = [get(pa, /^password (.+)$/i), get(pb, /^password (.+)$/i)];
	const key = (k: ReturnType<typeof get>): Cell => (k ? { text: 'set', line: k.line } : { text: 'not set' });
	if (ka && kb) {
		const equal = sameSecret(ka.m[1], kb.m[1]);
		rows.add('Password', key(ka), key(kb), equal === null ? 'unknown' : equal ? 'same' : 'fault', equal === null ? 'A password is encrypted for its own device, so the two cannot be compared here.' : equal ? 'The passwords are the same.' : 'The two passwords are not the same. They are not shown here.');
	} else if (ka || kb) rows.add('Password', key(ka), key(kb), partial ? 'unknown' : 'fault', 'Only one end has a password, so the TCP connection does not open.');

	const [oa, ob] = [get(pa, /^ao (\S+)/i), get(pb, /^ao (\S+)/i)];
	if (oa || ob) rows.add('TCP-AO', key(oa), key(ob), oa && ob ? 'unknown' : partial ? 'unknown' : 'fault', oa && ob ? 'Both ends sign the session with a key chain this tool does not compare. Check the keys by hand.' : 'Only one end signs the session with TCP-AO, so the other refuses it or is refused.');

	const [fa, fb] = [familiesOf(a, pa), familiesOf(b, pb)];
	const bare = [!fa.size && a, !fb.size && b].filter(Boolean) as End[];
	const needs = bare.filter((e) => e.d.platform === 'nxos');
	if (!fa.size && !fb.size) rows.add('Address family', { text: 'none' }, { text: 'none' }, partial ? 'unknown' : 'fault', needs.length ? `NX-OS opens a session only when the neighbor has an address family, and ${listed(needs.map((e) => e.d.name))} has none.` : 'No address family is active at either end, so no routes are exchanged.');
	// Nothing in common, or a Nexus with none: there is no session at all.
	const apart = fa.size > 0 && fb.size > 0 ? ![...fa.keys()].some((name) => fb.has(name)) : needs.length > 0;
	for (const name of new Set([...fa.keys(), ...fb.keys()])) {
		const [x, y] = [fa.get(name), fb.get(name)];
		// IOS turns IPv4 on for an IPv6 neighbor too, unless told not to; alone, that says nothing.
		if (!(x && y) && (x ?? y)!.line === undefined && pa.family === 6) continue;
		const show = (f: { line?: number } | undefined): Cell => (f ? { text: f.line === undefined ? 'active (default)' : 'active', line: f.line } : { text: 'not active' });
		rows.add(`Address family ${name}`, show(x), show(y), x && y ? 'same' : partial ? 'unknown' : apart ? 'fault' : 'warning', x && y ? '' : needs.length ? `${listed(needs.map((e) => e.d.name))} has no address family for this neighbor, and NX-OS opens a session only with one.` : apart ? 'The two ends have no address family in common, so the session is refused.' : 'It is active at one end only, so no routes of this family are exchanged.');
	}
	return { title: rows.title, rows: rows.rows };
}

// `link`: the interfaces of each end that are on this link.
export function compareBgp(da: Device, db: Device, link: { a: Set<Interface>; b: Set<Interface> }): Section[] {
	const [ba, bb] = [readBgp(da), readBgp(db)];
	if (!ba && !bb) return [];
	const none: Bgp = { as: '', routerIds: new Map(), identifier: null, members: [], defaultIpv4: true, localAs: new Map(), peers: [], down: false, direct: [] };
	const a: End = { d: da, bgp: ba ?? none, has: owned(da) };
	const b: End = { d: db, bgp: bb ?? none, has: owned(db) };
	const sections: Section[] = [];
	const lone = new Rows('BGP neighbors');
	const used = new Set<Peer>();

	const owns = (end: End, address: string) => end.has.some((o) => o.address === address);
	// Whether a neighbor names the other device: an address only that one has, as an anycast
	// address on both ends names neither.
	const names = (end: End, peer: Peer, far: End) => !peer.range && owns(far, peer.address) && !owns(end, peer.address);

	const visit = (own: End, far: End) => {
		for (const peer of own.bgp.peers) {
			if (used.has(peer) || !names(own, peer, far)) continue;
			const source = sourceOf(own, peer);
			const back = far.bgp.peers.filter((p) => !used.has(p) && names(far, p, own) && p.family === peer.family);
			const match =
				back.find((p) => p.address === source) ??
				back.find((p) => sourceOf(far, p) === peer.address) ??
				back.find((p) => connected(far, p) === connected(own, peer)) ??
				far.bgp.peers.find((p) => p.range && source !== null && inRange(p.range, source));
			const at: Cell = { text: `neighbor ${peer.address}`, line: peer.line };
			used.add(peer);
			if (match) {
				if (!match.range) used.add(match);
				sections.push(own === a ? compareSession(a, peer, b, match) : compareSession(a, match, b, peer));
				continue;
			}
			const miss: Cell = { text: source ? `no neighbor ${source}` : 'no neighbor line back' };
			lone.add('Neighbor', own === a ? at : miss, own === a ? miss : at, 'fault', `${own.d.name} has a neighbor line for ${far.d.name}, which has none ${source ? `for ${source}` : 'for any address of it in the paste'}, so there is no session.`);
		}
	};
	visit(a, b);
	visit(b, a);

	// A neighbor line that names the free address of a two-address subnet the ends share.
	for (const [own, far] of [[a, b], [b, a]] as const) {
		for (const peer of own.bgp.peers) {
			if (used.has(peer) || peer.range) continue;
			const near = own.has.find((o) => o.point && o.iface.vrf === peer.vrf && o.contains(peer.address) && o.address !== peer.address);
			const there = near && far.has.find((o) => near.contains(o.address) && o.address !== near.address);
			if (!there) continue;
			const at: Cell = { text: `neighbor ${peer.address}`, line: peer.line };
			const is: Cell = { text: there.address };
			lone.add('Neighbor', own === a ? at : is, own === a ? is : at, 'fault', `${own.d.name} looks for ${peer.address}, but the address of ${far.d.name} on that subnet is ${there.address}.`);
		}
	}
	for (const [own, ports] of [[a, link.a], [b, link.b]] as const) {
		for (const { name, port, line } of own.bgp.direct) {
			if (![...ports].some((i) => i.id === port)) continue;
			const at: Cell = { text: `neighbor ${name}`, line };
			lone.add('Neighbor', own === a ? at : { text: '' }, own === a ? { text: '' } : at, 'unknown', `${own.d.name} finds this neighbor by its link-local address on the link. This tool does not compare such a session.`);
		}
	}
	if (lone.rows.length) sections.push({ title: lone.title, rows: lone.rows });
	return sections;
}

const inRange = (range: string, address: string) => {
	const [subnet, a] = [parseSubnet(range), parseAddress(address)];
	return !!subnet && a?.family === subnet.family && (a.value & subnet.netmask) === subnet.network;
};
