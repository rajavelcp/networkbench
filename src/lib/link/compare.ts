// Compares the two ends of a link, IOS-XE or NX-OS on either side: the ports and their
// port-channel, how each end switches or routes, VLANs, spanning tree, MTU, addresses, OSPF and
// BGP. A row says what both ends hold and whether the two fit; where the pastes or the documents
// do not decide it, the row says that. Nothing is ever taken as equal for lack of a line: a
// default is shown as one.
//
// Sources, with links in src/data/sources.ts: the Catalyst 9300 VLAN guide (trunk modes, native and
// allowed VLANs), the Catalyst 9000 EtherChannel guide and the Nexus 9000 interfaces guide (channel
// modes, no PAgP on NX-OS, suspended LACP ports), the Nexus 9000 STP extensions guide (Bridge
// Assurance, BPDU Guard), and "Troubleshoot MTU on Catalyst 9000 Series Switches".

import type { Subnet } from '../ip';
import { cidr, formatAddress } from '../ip';
import { listed } from '../format';
import type { ConfigLine } from '../config/tree';
import { compareBgp } from './bgp';
import { compareOspf, ospfOf } from './ospf';
import {
	ALL_VLANS,
	type Bundle,
	type Device,
	type Interface,
	type Switching,
	type Value,
	addressesOf,
	bare,
	bundleOf,
	find,
	flag,
	ipMtu,
	layerOf,
	learned,
	linkLocalOf,
	logicalOf,
	membersOf,
	operating,
	portMtu,
	qosMtu,
	runsIpv6,
	shutdownOf,
	subinterfacesOf,
	switchingOf,
	tagOf,
	unnumbered,
	vlansCreated,
	vlansOff,
} from './read';
import { type Cell, Rows, type Section, cell } from './result';
import { masked } from './secret';

export interface Unread {
	line: number;
	text: string;
}

export interface Comparison {
	sections: Section[];
	// The lines on the compared interfaces that no row is about.
	unread: { a: Unread[]; b: Unread[] };
	// What was looked for and is on neither end.
	absent: string[];
}

interface End {
	d: Device;
	// The physical ports of this end of the link.
	ports: Interface[];
	logical: Interface;
	// The port-channel the port is in when its own interface was not pasted.
	missing: string;
	switching: Switching | null;
}

const at = (i: Interface | null, missing = 'none'): Cell => (i ? { text: i.name, line: i.line } : { text: missing });

// "10, 20 to 29 and 40", or "all" for the whole range.
export function vlanText(vlans: Iterable<number>): string {
	const sorted = [...vlans].sort((x, y) => x - y);
	if (!sorted.length) return 'none';
	if (sorted.length === ALL_VLANS) return 'all';
	const runs: [number, number][] = [];
	for (const v of sorted) {
		const last = runs.at(-1);
		if (last && last[1] === v - 1) last[1] = v;
		else runs.push([v, v]);
	}
	return runs.map(([lo, hi]) => (lo === hi ? `${lo}` : `${lo}-${hi}`)).join(',');
}

// --- The ports

// One value for the ports of an end, or null when its members differ.
function shared<T>(ports: Interface[], read: (i: Interface) => Value<T> | null): { value: Value<T> | null; mixed: boolean } {
	const values = ports.map(read);
	return { value: values[0] ?? null, mixed: new Set(values.map((v) => v?.value)).size > 1 };
}

const speedOf = (i: Interface): Value<string> | null => {
	const found = find(i.lines, /^speed (?!nonegotiate)(\S+)/i);
	return found && { value: found.m[1].toLowerCase(), line: found.line };
};
const word = (pattern: RegExp) => (i: Interface): Value<string> | null => {
	const found = find(i.lines, pattern);
	return found && { value: found.m[1].toLowerCase(), line: found.line };
};
const negotiationOf = (i: Interface): Value<string> | null => {
	const found = find(i.lines, /^(speed nonegotiate|no negotiation auto|no negotiate auto)$/i);
	return found && { value: 'off', line: found.line };
};
// Catalyst names FEC by the IEEE clause and Nexus by the code ("Troubleshoot FEC on Catalyst 9000").
const fecKind = (name: string) => (/^(cl74|fc-fec)$/.test(name) ? 'fc' : /^(cl91|cl108|rs-)/.test(name) ? 'rs' : name);
const duplexOf = word(/^duplex (\S+)/i);
const fecOf = word(/^fec (\S+)/i);

function comparePorts(a: End, b: End, out: Section[]) {
	const rows = new Rows('Port');
	const missing = (e: End) => [...new Set([...e.ports, e.logical].flatMap((i) => i.missing))];
	if (missing(a).length || missing(b).length) {
		const show = (e: End): Cell => ({ text: missing(e).length ? `${missing(e).join(', ')}, not in the paste` : 'nothing missing' });
		rows.add('Template', show(a), show(b), 'unknown', 'The interface takes lines from a template or port profile that was not pasted. What it sets is not known, also where a default is shown below.');
	}

	// "part": some members of a port-channel are shut down and the rest carry the link.
	const state = (e: End): { is: 'down' | 'part' | 'open' | 'up'; cell: Cell } => {
		const whole = shutdownOf(e.d, e.logical);
		const each = e.ports.map((i) => ({ i, s: shutdownOf(e.d, i) }));
		const off = each.filter(({ s }) => s?.value);
		if (whole?.value) return { is: 'down', cell: { text: 'shutdown', line: whole.line } };
		if (off.length) return off.length === each.length ? { is: 'down', cell: { text: 'shutdown', line: off[0].s!.line } } : { is: 'part', cell: { text: `shutdown on ${off.map(({ i }) => i.name).join(', ')}`, line: off[0].s!.line } };
		if (!whole || each.some(({ s }) => !s)) return { is: 'open', cell: { text: 'not known' } };
		return { is: 'up', cell: { text: 'not shut down' } };
	};
	const [sa, sb] = [state(a), state(b)];
	const which = (is: string) => listed([sa.is === is && a.d.name, sb.is === is && b.d.name].filter(Boolean) as string[]);
	if (which('down')) rows.add('State', sa.cell, sb.cell, 'fault', `The interface is shut down on ${which('down')}.`);
	else if (which('part')) rows.add('State', sa.cell, sb.cell, 'warning', `Some members of the port-channel are shut down on ${which('part')}. The others carry the link.`);
	else if (which('open')) rows.add('State', sa.cell, sb.cell, 'unknown', `No “no shutdown” line for the port on ${which('open')}. Cisco’s Nexus guide says a port without one is shut down, so check that it is up.`);
	else rows.add('State', sa.cell, sb.cell, 'same');

	const setting = (name: string, read: (i: Interface) => Value<string> | null, judge: (x: string | undefined, y: string | undefined) => ['fault' | 'warning' | 'unknown' | 'same', string]) => {
		const [x, y] = [shared(a.ports, read), shared(b.ports, read)];
		if (!x.value && !y.value && !x.mixed && !y.mixed) return;
		if (x.mixed || y.mixed) return rows.add(name, x.mixed ? { text: 'differs by member' } : cell(x.value), y.mixed ? { text: 'differs by member' } : cell(y.value), 'warning', 'The members of one port-channel are not set alike. Choose one member at each end to compare that cable.');
		const [result, message] = judge(x.value?.value, y.value?.value);
		rows.add(name, cell(x.value), cell(y.value), result, message);
	};
	const fixed = (v: string | undefined) => !!v && v !== 'auto';
	setting('Speed', speedOf, (x, y) => {
		if (fixed(x) && fixed(y)) return x === y ? ['same', ''] : ['fault', 'The two ends are set to different speeds, so the link stays down.'];
		if (fixed(x) !== fixed(y)) return ['warning', 'The speed is set at one end only. What the other end then does depends on the port and the optic, so set both ends alike.'];
		return ['same', ''];
	});
	setting('Negotiation', negotiationOf, (x, y) => (x === y ? ['same', ''] : ['warning', 'One end does not negotiate and the other does, or uses its default. On Gigabit fiber the link can then be up at one end and down at the other.']));
	setting('Duplex', duplexOf, (x, y) => {
		if (fixed(x) && fixed(y)) return x === y ? ['same', ''] : ['fault', 'One end is full duplex and the other half: the link comes up and loses frames under load.'];
		if (fixed(x) !== fixed(y)) return ['warning', 'The duplex is set at one end only. At 10 or 100 Mb/s an end left on auto that hears no negotiation falls back to half duplex.'];
		return ['same', ''];
	});
	setting('FEC', fecOf, (x, y) => {
		if (x === y) return ['same', ''];
		if (fixed(x) && fixed(y) && fecKind(x!) === fecKind(y!)) return fecKind(x!) === 'fc' ? ['same', 'Two names for one kind, FC-FEC.'] : ['unknown', 'Both are kinds of Reed-Solomon FEC, named differently. Which kind each means depends on the speed, so compare them with “show interface”.'];
		if (fixed(x) && fixed(y)) return ['fault', 'The two ends use different forward error correction, so the link stays down.'];
		return ['unknown', 'FEC is set at one end only. The default at the other depends on the port and the optic.'];
	});
	out.push(rows);
}

// --- The port-channel

function compareChannel(a: End, b: End, out: Section[], absent: string[]) {
	const [xa, xb] = [a.ports.map(bundleOf), b.ports.map(bundleOf)];
	const [ba, bb] = [xa.find(Boolean) ?? null, xb.find(Boolean) ?? null];
	const channelOnly = (e: End) => e.logical.kind === 'channel' && !e.ports.length;
	if (!ba && !bb && !channelOnly(a) && !channelOnly(b)) {
		absent.push('a port-channel');
		return;
	}
	const rows = new Rows('Port-channel');
	const show = (e: End, x: typeof ba): Cell => (x ? { text: `mode ${x.mode}${x.protocol === 'none' ? '' : ` (${x.protocol})`}`, line: x.line } : channelOnly(e) ? { text: 'no member in the paste' } : { text: 'no channel-group' });
	// The distinct modes of the members of an end, each with its first line.
	const modes = (xs: (typeof ba)[]) => [...new Map(xs.flatMap((x) => (x ? [[x.mode, x] as const] : []))).values()];
	const mixed = (e: End, xs: (typeof ba)[]): Cell => (modes(xs).length > 1 ? { text: `modes ${modes(xs).map((x) => x.mode).join(', ')}`, line: modes(xs)[0].line } : show(e, xs.find(Boolean) ?? null));
	const mode = (result: 'fault' | 'warning' | 'unknown' | 'same', message = '') => rows.add('Channel mode', mixed(a, xa), mixed(b, xb), result, message);
	for (const e of [a, b]) {
		if (!e.missing) continue;
		const own: Cell = { text: `${e.missing}, not in the paste` };
		rows.add('Port-channel interface', e === a ? own : EMPTY, e === a ? EMPTY : own, 'unknown', `The port of ${e.d.name} is in ${e.missing}, whose lines were not pasted. Its VLANs, MTU and addresses are read from the port alone.`);
	}
	if (channelOnly(a) || channelOnly(b)) mode('unknown', 'The paste has the port-channel without its members, so its mode is not known.');
	else if (!ba || !bb) {
		const [own, bare] = ba ? [ba, b.d.name] : [bb!, a.d.name];
		mode(
			'fault',
			own.protocol === 'none'
				? `${bare} does not bundle the port. Mode “on” checks nothing, so the other end sends as one port-channel to separate ports, which can lose packets or loop.`
				: own.protocol === 'LACP'
					? `${bare} does not run LACP on the port, so no port-channel forms. By default the LACP end then suspends its port.`
					: `${bare} does not run PAgP on the port, so no port-channel forms.`,
		);
	} else {
		const reason = (ba: Bundle, bb: Bundle): string => {
			const pagpOnNexus = (a.d.platform === 'nxos' && ba.protocol === 'PAgP') || (b.d.platform === 'nxos' && bb.protocol === 'PAgP');
			if (pagpOnNexus) return 'NX-OS does not run PAgP. Use LACP (mode active) at both ends.';
			if (ba.protocol !== bb.protocol) return ba.protocol === 'none' || bb.protocol === 'none' ? 'Mode “on” sends no LACP or PAgP, so it only works with “on” at the other end.' : 'LACP and PAgP do not work together, so no port-channel forms.';
			if (ba.mode === bb.mode && (ba.mode === 'passive' || ba.mode === 'auto')) return `Both ends only wait to be asked (“${ba.mode}”), so no port-channel forms. Set one to “${ba.mode === 'passive' ? 'active' : 'desirable'}”.`;
			return '';
		};
		const reasons = modes(xa).flatMap((x) => modes(xb).map((y) => ({ x: x!, y: y!, why: reason(x!, y!) })));
		const bad = reasons.filter((r) => r.why);
		if (!bad.length) mode('same');
		else if (bad.length === reasons.length) mode('fault', bad[0].why);
		else mode('warning', `The members do not all use one mode. A cable between “${bad[0].x.mode}” on ${a.d.name} and “${bad[0].y.mode}” on ${b.d.name} does not join the port-channel.`);
	}

	// How many ports each end bundles, when both pastes hold the port-channel. A vPC end has its
	// other ports on another switch.
	if (ba && bb && a.logical.kind === 'channel' && b.logical.kind === 'channel') {
		const [ma, mb] = [membersOf(a.d, a.logical), membersOf(b.d, b.logical)];
		const vpc = [a, b].some((e) => find(e.logical.lines, /^vpc (\d+|peer-link)$/i));
		const names = (m: Interface[]): Cell => ({ text: m.map((i) => i.name).join(', ') });
		if (ma.length !== mb.length) rows.add('Members', names(ma), names(mb), vpc ? 'same' : 'warning', vpc ? 'One end is a vPC, whose other ports are on its peer switch.' : 'The two ends bundle a different number of ports. A port with no partner does not carry traffic, or goes to a third device.');
		else rows.add('Members', names(ma), names(mb), 'same');

		// "min-links" counts for LACP only. The other ports of a vPC are not in the paste.
		const least = (e: End): Value<number> | null => {
			const found = find(e.logical.lines, /^(?:port-channel|lacp) min-links (\d+)$/i);
			return found && { value: Number(found.m[1]), line: found.line };
		};
		const [na, nb] = [least(a), least(b)];
		if ((na || nb) && ba.protocol === 'LACP' && bb.protocol === 'LACP') {
			const up = (m: Interface[], e: End) => (find(e.logical.lines, /^vpc \d+$/i) ? Infinity : m.filter((i) => !shutdownOf(e.d, i)?.value).length);
			const cables = Math.min(up(ma, a), up(mb, b));
			const short = Math.max(na?.value ?? 1, nb?.value ?? 1) > cables;
			rows.add('Minimum links', cell(na ?? { value: 1 }), cell(nb ?? { value: 1 }), short ? 'warning' : 'same', short ? `The two pastes have ${cables} ${cables === 1 ? 'member' : 'members'} that can carry the link, which is fewer than the minimum, so the port-channel stays down.` : '');
		}
	}

	// A member that says otherwise than its port-channel.
	for (const e of [a, b]) {
		if (e.logical.kind !== 'channel') continue;
		for (const port of e.ports) {
			const kind = memberKind(e, port);
			if (kind) {
				rows.add(`Member of ${e.logical.name}`, e === a ? kind.cell : EMPTY, e === a ? EMPTY : kind.cell, kind.result, kind.message);
				continue;
			}
			const differs = SHARED_WITH_CHANNEL.filter((pattern) => {
				const [own, whole] = [find(port.lines, pattern), find(e.logical.lines, pattern)];
				return own && whole && own.m[1].toLowerCase() !== whole.m[1].toLowerCase();
			});
			if (!differs.length) continue;
			const first = find(port.lines, differs[0])!;
			const whole = find(e.logical.lines, differs[0])!;
			const mine: Cell = { text: `${port.name}: ${first.m[0]}`, line: first.line };
			rows.add(`Member of ${e.logical.name}`, e === a ? mine : EMPTY, e === a ? EMPTY : mine, 'warning', `On ${e.d.name}, ${port.name} and its port-channel are not set alike (line ${whole.line}: “${whole.m[0]}”), so the port can be suspended.`);
		}
	}
	out.push(rows);
}

// The side a row is not about.
const EMPTY: Cell = { text: '' };

const SHARED_WITH_CHANNEL = [/^mtu (\d+)$/i, /^speed (\d+)$/i];

// A member that switches or routes otherwise than its port-channel, or has other VLANs. Cisco's
// Nexus port-channel guide lists the port mode and the access, native and allowed VLANs among what
// must be alike, and says a port that differs is suspended.
function memberKind(e: End, port: Interface): { cell: Cell; result: 'warning' | 'unknown'; message: string } | null {
	const whole = e.switching;
	if (port.missing.length || e.logical.missing.length) return null;
	const [own, all] = [layerOf(e.d, port), layerOf(e.d, e.logical)];
	const differs = (what: string, mine: Value<unknown>, theirs: string) => ({ cell: { text: `${port.name}: ${what}`, line: mine.line }, result: 'warning' as const, message: `On ${e.d.name}, ${port.name} and its port-channel are not set alike (the port-channel has ${theirs}), so the port can be suspended.` });
	// "no ip address" also stands on the members of a router's port-channel.
	if (all.line !== undefined && own.line !== undefined && own.value !== all.value) return differs(own.value, own, all.value);
	if (!whole) return null;
	if (!port.lines.some((l) => /^switchport /i.test(l.words.join(' ')))) {
		if (!e.logical.lines.some((l) => /^switchport /i.test(l.words.join(' ')))) return null;
		return { cell: { text: `${port.name}: no VLAN lines`, line: port.line }, result: 'unknown', message: `The port-channel of ${e.d.name} has switchport lines and ${port.name} has none. A running configuration shows them on both, and the port is suspended when they differ.` };
	}
	const mine = switchingOf(e.d, port);
	if (mine.mode.value !== whole.mode.value) return differs(`mode ${mine.mode.value}${mine.mode.line === undefined ? ' (default)' : ''}`, mine.mode, `mode ${whole.mode.value}`);
	if (mine.mode.value === 'trunk') {
		if (mine.native.value !== whole.native.value) return differs(`native VLAN ${mine.native.value}`, mine.native, `native VLAN ${whole.native.value}`);
		const [x, y] = [vlanText(mine.allowed.value), vlanText(whole.allowed.value)];
		if (x !== y) return differs(`allowed VLANs ${x}`, mine.allowed, `allowed VLANs ${y}`);
	} else if (mine.mode.value === 'access' && mine.access.value !== whole.access.value) return differs(`access VLAN ${mine.access.value}`, mine.access, `access VLAN ${whole.access.value}`);
	const [m, n] = [portMtu(e.d, port), portMtu(e.d, e.logical)];
	if (e.d.platform === 'nxos' && m.value !== n.value) return differs(`MTU ${m.value}${m.line === undefined ? ' (default)' : ''}`, m, `MTU ${n.value}`);
	return null;
}

// --- VLANs

const modeCell = (e: End): Cell => {
	const s = e.switching;
	if (s) return cell(s.mode);
	const layer = layerOf(e.d, e.logical);
	return { text: layer.value === 'unknown' ? 'not known' : layer.value, line: layer.line };
};

// VLANs that this link carries and one end does not have, or has switched off. `vlans` are those a
// line of either end names; `all` are those that pass, where one that is off is off by a line.
function compareVlanState(rows: Rows, a: End, b: End, e: End, vlans: number[], all: number[]) {
	const put = (setting: string, own: Cell, message: string) => rows.add(setting, e === a ? own : EMPTY, e === a ? EMPTY : own, 'warning', message);
	const [created, there] = [vlansCreated(e.d), vlansCreated((e === a ? b : a).d)];
	let absent = created ? [...new Set(vlans)].filter((v) => !created.has(v)) : [];
	// "2-4094" is not a list of VLANs to create, so only those the other end has count.
	if (absent.length > 64) absent = absent.filter((v) => there?.has(v));
	if (absent.length) put('VLANs created', { text: `no VLAN ${vlanText(absent)}` }, `This link carries ${vlanText(absent)}, and the paste of ${e.d.name} creates other VLANs but not ${absent.length === 1 ? 'this one' : 'these'}. A VLAN that does not exist on a switch does not pass it.`);
	const off = vlansOff(e.d);
	const down = all.filter((v) => off.has(v));
	if (down.length) put('VLAN state', { text: `VLAN ${vlanText(down)} off`, line: off.get(down[0]) }, `VLAN ${vlanText(down)} is suspended or shut down on ${e.d.name}, so it does not pass.`);
}

function compareVlans(a: End, b: End, out: Section[]): { a: Lane; b: Lane } {
	const rows = new Rows('VLANs');
	const [x, y] = [a.switching, b.switching];
	const done = (la: Lane, lb: Lane) => {
		out.push(rows);
		return { a: la, b: lb };
	};
	const nothing: Lane = { trunk: false, untagged: null, tagged: new Map() };

	if (x && y) {
		const [oa, ob] = [operating(x, y), operating(y, x)];
		if (!oa || !ob) {
			rows.add('Mode', modeCell(a), modeCell(b), 'unknown', 'This tool compares access and trunk ports only.');
			return done(nothing, nothing);
		}
		const becomes = (s: Switching, o: string, e: End): Cell => ({ ...modeCell(e), text: s.mode.value === o ? modeCell(e).text : `${modeCell(e).text}, becomes ${o}` });
		const [ca, cb] = [becomes(x, oa, a), becomes(y, ob, b)];
		const domain = (e: End) => find(e.d.tree, /^vtp domain (\S+)$/i)?.m[1];
		const dynamic = [x, y].some((s) => s.mode.value.startsWith('dynamic'));
		if (oa !== ob) {
			const hint = dynamic ? ` A port in a dynamic mode becomes a trunk only when the other end asks for it over DTP${[a, b].some((e) => e.d.platform === 'nxos') ? ', which NX-OS does not send' : ''}.` : '';
			rows.add('Mode', ca, cb, 'fault', `One end is a trunk and the other is not, so only the untagged VLAN passes.${hint}`);
		} else if (dynamic && oa === 'trunk' && domain(a) && domain(b) && domain(a) !== domain(b)) rows.add('Mode', ca, cb, 'warning', 'The trunk is negotiated, which needs both switches in the same VTP domain, and theirs differ.');
		else if (dynamic && oa === 'access' && (x.allowed.line || y.allowed.line)) rows.add('Mode', ca, cb, 'warning', 'Neither end asks for a trunk, so the port is an access port and its trunk lines do nothing.');
		else rows.add('Mode', ca, cb, 'same');

		const untagged = (s: Switching, o: string) => (o === 'trunk' ? s.native : s.access);
		const [ua, ub] = [untagged(x, oa), untagged(y, ob)];
		const label = oa === ob ? (oa === 'trunk' ? 'Native VLAN' : 'Access VLAN') : 'Untagged VLAN';
		const equal = ua.value === ub.value;
		const tagged = oa === 'trunk' && ob === 'trunk' && x.tagsNative.value && y.tagsNative.value;
		rows.add(
			label,
			cell(ua),
			cell(ub),
			equal ? 'same' : tagged ? 'warning' : 'fault',
			equal ? '' : tagged ? 'Both ends tag their native VLAN, so no frame changes VLAN. Cisco’s guide still says the two must match.' : oa === 'trunk' && ob === 'trunk' ? `Untagged frames leave VLAN ${ua.value} on ${a.d.name} and arrive in VLAN ${ub.value} on ${b.d.name}. Cisco’s guide says the two must match, and that spanning-tree loops can result.` : `Frames pass between VLAN ${ua.value} on ${a.d.name} and VLAN ${ub.value} on ${b.d.name}, which joins the two.`,
		);
		if (oa === 'trunk' && ob === 'trunk') {
			const [ta, tb] = [x.tagsNative, y.tagsNative];
			if (ta.value !== tb.value) rows.add('Native VLAN tagged', cell(ta, yes), cell(tb, yes), 'fault', 'One end tags the native VLAN and drops untagged frames, and the other sends it untagged.');
			else if (ta.value) rows.add('Native VLAN tagged', cell(ta, yes), cell(tb, yes), 'same');

			const [va, vb] = [x.allowed, y.allowed];
			const onlyA = [...va.value].filter((v) => !vb.value.has(v));
			const onlyB = [...vb.value].filter((v) => !va.value.has(v));
			const both = [...va.value].filter((v) => vb.value.has(v));
			const parts = [onlyA.length && `${vlanText(onlyA)} only on ${a.d.name}`, onlyB.length && `${vlanText(onlyB)} only on ${b.d.name}`].filter(Boolean).join(', and ');
			rows.add('Allowed VLANs', cell(va, vlanText), cell(vb, vlanText), !parts ? 'same' : both.length ? 'warning' : 'fault', parts && (both.length ? `Allowed at one end only: ${parts}. These VLANs do not pass.` : `The two ends allow no VLAN in common: ${parts}.`));

			// Only VLANs somebody named: a trunk that allows all is not a list of VLANs to create.
			const named = [...(va.line || vb.line ? both : []), ...[x, y].filter((s) => s.native.line && both.includes(s.native.value)).map((s) => s.native.value)];
			const [offA, offB] = [vlansOff(a.d), vlansOff(b.d)];
			for (const e of [a, b]) compareVlanState(rows, a, b, e, named, both.filter((v) => !(offA.has(v) && offB.has(v))));

			const tags = (e: End) => find(e.logical.lines, /^switchport trunk encapsulation (isl|dot1q)$/i);
			const [ta2, tb2] = [tags(a), tags(b)];
			const kind = (e: End, t: ReturnType<typeof tags>) => t?.m[1].toLowerCase() ?? (e.d.platform === 'nxos' ? 'dot1q' : '');
			const [ka, kb] = [kind(a, ta2), kind(b, tb2)];
			if ((ka === 'isl' || kb === 'isl') && ka !== kb) rows.add('Trunk tagging', { text: ka || 'not set', line: ta2?.line }, { text: kb || 'not set', line: tb2?.line }, ka && kb ? 'fault' : 'unknown', ka && kb ? 'One end tags frames with ISL and the other with 802.1Q, so neither reads the other’s tags.' : 'One end tags frames with ISL. The other has no line for it, and what it then uses depends on the switch.');
		} else for (const [e, o, s] of [[a, oa, x], [b, ob, y]] as const) if (o === 'access') compareVlanState(rows, a, b, e, [s.access.value], [s.access.value]);
		const mapped = (e: End) => find(e.logical.lines, /^switchport vlan mapping (?!enable$)(.+)$/i);
		const [pa, pb] = [mapped(a), mapped(b)];
		if (pa || pb) rows.add('VLAN mapping', pa ? { text: pa.m[1], line: pa.line } : { text: 'none' }, pb ? { text: pb.m[1], line: pb.line } : { text: 'none' }, 'unknown', 'A VLAN has another number on the wire than inside the switch. This tool does not follow that, so check the VLANs of this trunk by hand.');
		return done(laneOf(a, oa), laneOf(b, ob));
	}

	const [la, lb] = [layerOf(a.d, a.logical).value, layerOf(b.d, b.logical).value];
	if (la === 'unknown' || lb === 'unknown') {
		rows.add('Mode', modeCell(a), modeCell(b), 'unknown', `Nothing in the paste says whether the port on ${listed([la === 'unknown' && a.d.name, lb === 'unknown' && b.d.name].filter(Boolean) as string[])} switches or routes${[a, b].some((e) => e.d.platform === 'nxos') ? ', and the default differs between Nexus models' : ''}. Add its “switchport” or “no switchport” line.`);
		return done(nothing, nothing);
	}
	// One end routes, or both do: tagged packets belong to subinterfaces.
	const lanes = { a: laneOf(a, soleMode(a)), b: laneOf(b, soleMode(b)) };
	const switched = x ? a : y ? b : null;
	const double = (e: End) => (e.switching ? [] : subinterfacesOf(e.d, e.logical).filter((i) => tagOf(i)?.double));
	const [qa, qb] = [double(a), double(b)];
	if (qa.length || qb.length) {
		const show = (q: Interface[]): Cell => (q.length ? { text: q.map((i) => i.name).join(', '), line: tagOf(q[0])!.line } : { text: 'none' });
		rows.add('Double tags', show(qa), show(qb), 'unknown', 'This tool does not compare subinterfaces with two VLAN tags (“second-dot1q”).');
	}
	const [wa, wb] = [carriesOf(a), carriesOf(b)];
	if (wa || wb) rows.add('Service instances', wa ?? { text: 'none' }, wb ?? { text: 'none' }, 'unknown', 'The port carries VLANs in service instances, a cross-connect or a bridge group, which this tool does not compare.');
	rows.add('Mode', modeCell(a), modeCell(b), 'same', switched ? 'One end routes and the other switches, which works when the VLANs below line up.' : '');
	if (!switched) {
		for (const v of new Set([...lanes.a.tagged.keys(), ...lanes.b.tagged.keys()])) {
			const [i, j] = [lanes.a.tagged.get(v) ?? null, lanes.b.tagged.get(v) ?? null];
			rows.add(`Tag ${v}`, at(i, 'no subinterface'), at(j, 'no subinterface'), i && j ? 'same' : 'fault', i && j ? '' : `Only ${i ? a.d.name : b.d.name} has a subinterface for VLAN tag ${v}, so the other end drops its packets.`);
		}
		// One end speaks untagged and the other only on its subinterfaces.
		for (const [e, own, other] of [[a, lanes.a, lanes.b], [b, lanes.b, lanes.a]] as const) {
			if (!own.untagged || bare(e.d, own.untagged) || other.untagged || !other.tagged.size) continue;
			const far = { text: 'subinterfaces only' };
			rows.add('Untagged packets', e === a ? at(own.untagged) : far, e === a ? far : at(own.untagged), 'warning', `${own.untagged.name} of ${e.d.name} sends its packets untagged, and the other end has no address for those.`);
		}
		return done(lanes.a, lanes.b);
	}
	const router = switched === a ? b : a;
	const s = switched.switching!;
	const put = (setting: string, r: Cell, w: Cell, result: 'fault' | 'same', message = '') => rows.add(setting, router === a ? r : w, router === a ? w : r, result, message);
	const trunk = operating(s, NO_DTP) === 'trunk';
	for (const [v, i] of (router === a ? lanes.a : lanes.b).tagged) {
		if (!trunk) put(`Tag ${v}`, at(i), { text: `${s.mode.value}, VLAN ${s.access.value}`, line: s.mode.line }, 'fault', `${router.d.name} tags these packets, and the port of ${switched.d.name} is not a trunk.`);
		else if (!s.allowed.value.has(v)) put(`Tag ${v}`, at(i), cell(s.allowed, vlanText), 'fault', `${switched.d.name} does not allow VLAN ${v} on this trunk.`);
		else if (v === s.native.value && !s.tagsNative.value) put(`Tag ${v}`, at(i), { text: `native VLAN ${v}`, line: s.native.line }, 'fault', `${router.d.name} tags VLAN ${v}, and it is the native VLAN of ${switched.d.name}, which sends it untagged. Add “native” to the subinterface, or change the native VLAN.`);
		else put(`Tag ${v}`, at(i), { text: 'allowed', line: s.allowed.line }, 'same');
	}
	const untagged = router === a ? lanes.a.untagged : lanes.b.untagged;
	// Why the trunk does not take the router's untagged packets, if it does not.
	const refused = !trunk ? '' : s.tagsNative.value ? `${switched.d.name} tags its native VLAN too and drops untagged packets.` : s.allowed.value.has(s.native.value) ? '' : `${switched.d.name} does not allow its native VLAN ${s.native.value} on this trunk, so untagged packets do not pass.`;
	const wire = trunk ? s.native : s.access;
	const native = subinterfacesOf(router.d, router.logical).find((i) => tagOf(i)?.native);
	if (native && trunk) {
		const v = tagOf(native)!.vlan;
		put('Native VLAN', { text: `${v} on ${native.name}`, line: tagOf(native)!.line }, cell(s.native), v === s.native.value && !refused ? 'same' : 'fault', v === s.native.value ? refused : 'The two ends name different native VLANs, so untagged packets of one arrive in the wrong VLAN of the other.');
	} else if (untagged) put('Untagged VLAN', at(untagged), { text: `VLAN ${wire.value}`, line: wire.line }, refused ? 'fault' : 'same', refused);
	const carried = [...(trunk ? [...(router === a ? lanes.a : lanes.b).tagged.keys()].filter((v) => s.allowed.value.has(v)) : []), ...(untagged && !refused ? [wire.value] : [])];
	compareVlanState(rows, a, b, switched, carried, carried);
	return done(lanes.a, lanes.b);
}

// What bridges the VLANs of a routed port without subinterfaces.
const carriesOf = (e: End): Cell | null => {
	const found = e.switching ? null : find(e.logical.lines, /^(service instance (?:trunk )?\d+|xconnect|l2vpn|bridge-group)\b/i);
	return found && { text: found.m[1], line: found.line };
};

const yes = (v: boolean) => (v ? 'yes' : 'no');
const NO_DTP: Switching = { mode: { value: 'routed' }, access: { value: 1 }, native: { value: 1 }, allowed: { value: new Set() }, dtp: false, tagsNative: { value: false }, voice: null };
const soleMode = (e: End) => (e.switching ? operating(e.switching, NO_DTP) : null);

// The routed interfaces of one end by how their packets are tagged on the wire: an SVI where the
// port switches, the port or its subinterfaces where it routes.
interface Lane {
	trunk: boolean;
	untagged: Interface | null;
	tagged: Map<number, Interface>;
}

function laneOf(e: End, mode: 'trunk' | 'access' | null): Lane {
	const tagged = new Map<number, Interface>();
	const s = e.switching;
	if (!s) {
		const subs = subinterfacesOf(e.d, e.logical);
		for (const i of subs) {
			const tag = tagOf(i);
			if (tag && !tag.native && !tag.double) tagged.set(tag.vlan, i);
		}
		const native = subs.find((i) => tagOf(i)?.native);
		const speaks = addressesOf(e.d, e.logical, 4).length || runsIpv6(e.logical) || (!subs.length && !carriesOf(e));
		return { trunk: false, untagged: native ?? (speaks ? e.logical : null), tagged };
	}
	// A VLAN interface with no address routes nothing, as if it were not there.
	const svi = (v: number) => {
		const i = e.d.interfaces.get(`vlan${v}`);
		return i && !bare(e.d, i) ? i : null;
	};
	if (mode !== 'trunk') return { trunk: false, untagged: svi(s.access.value), tagged };
	for (const i of e.d.interfaces.values()) {
		const v = i.kind === 'svi' ? Number(i.id.slice(4)) : 0;
		if (v && !bare(e.d, i) && s.allowed.value.has(v) && (v !== s.native.value || s.tagsNative.value)) tagged.set(v, i);
	}
	return { trunk: true, untagged: !s.tagsNative.value && s.allowed.value.has(s.native.value) ? svi(s.native.value) : null, tagged };
}

// --- Spanning tree

interface Tree {
	type: Value<string>;
	assurance: boolean;
	edge: boolean;
	guard: Value<boolean>;
	filter: Value<boolean>;
}

function treeOf(e: End, trunk: boolean): Tree {
	const { lines } = e.logical;
	const { tree } = e.d;
	const own = find(lines, /^spanning-tree (?:port type|portfast)(?: (.+))?$/i);
	const everywhere = find(tree, e.d.platform === 'nxos' ? /^spanning-tree port type (edge|network) default$/i : /^spanning-tree portfast(?: (edge|network|normal))? default$/i);
	// "edge default" is for access ports only.
	const all = trunk && (everywhere?.m[1] ?? 'edge').toLowerCase() === 'edge' ? null : everywhere;
	const type: Value<string> = own ? { value: (own.m[1] ?? 'edge').toLowerCase(), line: own.line } : all ? { value: (all.m[1] ?? 'edge').toLowerCase(), line: all.line } : { value: 'normal' };
	if (type.value === 'disable') type.value = 'normal';
	if (type.value === 'trunk') type.value = 'edge trunk';
	const edge = type.value === 'edge trunk' || (type.value === 'edge' && !trunk);
	const off = flag(tree, 'spanning-tree bridge assurance')?.value === false || find(tree, /^spanning-tree mode (\S+)$/i)?.m[1].toLowerCase() === 'pvst';
	const guard = find(lines, /^(no )?spanning-tree bpduguard(?: (enable|disable))?$/i);
	const guards = find(tree, /^spanning-tree (?:port type edge|portfast(?: edge)?) bpduguard default$/i);
	const filter = find(lines, /^spanning-tree bpdufilter enable$/i);
	return {
		type,
		assurance: type.value === 'network' && !off,
		edge,
		guard: guard ? { value: !guard.m[1] && guard.m[2]?.toLowerCase() !== 'disable', line: guard.line } : guards && edge ? { value: true, line: guards.line } : { value: false },
		filter: filter ? { value: true, line: filter.line } : { value: false },
	};
}

function compareTree(a: End, b: End, trunks: { a: boolean; b: boolean }, out: Section[]) {
	if (!a.switching || !b.switching) return;
	const rows = new Rows('Spanning tree');
	const [x, y] = [treeOf(a, trunks.a), treeOf(b, trunks.b)];
	const type = (t: Tree) => cell(t.type);
	if (x.assurance !== y.assurance) rows.add('Port type', type(x), type(y), 'fault', `Bridge Assurance runs on the network port of ${x.assurance ? a.d.name : b.d.name} only. It needs both ends, and Cisco’s guide says the port is blocked when the other end does not run it.`);
	else if (x.edge || y.edge) rows.add('Port type', type(x), type(y), 'warning', `An edge port is meant for a host, and this one faces a switch (${listed([x.edge && a.d.name, y.edge && b.d.name].filter(Boolean) as string[])}). It forwards at once, so it can loop for a moment.`);
	else rows.add('Port type', type(x), type(y), 'same');
	const guarded = [x.guard.value && !y.filter.value && a.d.name, y.guard.value && !x.filter.value && b.d.name].filter(Boolean) as string[];
	const on = (v: boolean) => (v ? 'on' : 'off');
	if (x.guard.value || y.guard.value) rows.add('BPDU Guard', cell(x.guard, on), cell(y.guard, on), guarded.length ? 'fault' : 'same', guarded.length ? `BPDU Guard shuts the port of ${listed(guarded)} down when the switch at the other end sends a BPDU.` : '');
	if (x.filter.value || y.filter.value) rows.add('BPDU filter', cell(x.filter, on), cell(y.filter, on), 'warning', 'A port that filters BPDUs takes no part in spanning tree, so a loop through this link is not seen.');
	out.push(rows);
}

// --- MTU

function compareMtu(a: End, b: End, out: Section[]) {
	const rows = new Rows('MTU');
	const read = (e: End) => {
		const ports = e.ports.length ? e.ports : [e.logical];
		const own = find(e.logical.lines, /^mtu \d+$/i);
		return own ? { value: portMtu(e.d, e.logical), mixed: false } : shared(ports, (i) => portMtu(e.d, i));
	};
	const [x, y] = [read(a), read(b)];
	const policy = (e: End) => (e.switching && x.value && !find(e.logical.lines, /^mtu \d+$/i) && !e.ports.some((i) => find(i.lines, /^mtu \d+$/i)) ? qosMtu(e.d) : null);
	const [qa, qb] = [policy(a), policy(b)];
	const show = (r: ReturnType<typeof read>): Cell => (r.mixed ? { text: 'differs by member' } : cell(r.value));
	if (qa || qb) {
		const from = (q: Value<number> | null, r: ReturnType<typeof read>): Cell => (q ? { text: `${q.value} in the network-qos policy`, line: q.line } : show(r));
		rows.add('Port MTU', from(qa, x), from(qb, y), 'unknown', 'Some Nexus models (most of the 3000, 5000 and 6000) take the MTU of their switch ports from the network-qos policy, and others only from the port, which has no “mtu” line here. Check it with “show queuing interface” or “show interface”.');
	} else if (x.mixed || y.mixed) rows.add('Port MTU', show(x), show(y), 'warning', 'The members of one port-channel do not have the same MTU.');
	else {
		const [m, n] = [x.value!.value, y.value!.value];
		rows.add('Port MTU', show(x), show(y), m === n ? 'same' : 'warning', m === n ? '' : `${m < n ? a.d.name : b.d.name} drops frames larger than its MTU of ${Math.min(m, n)}, and nothing tells the sender. Small packets, such as a ping, still pass.`);
	}
	out.push(rows);
}

// --- Addresses and routing

const family = (d: Device, i: Interface, f: 4 | 6) => addressesOf(d, i, f);
const text = (s: Subnet) => `${formatAddress(s.address, s.family)}/${s.prefix}`;

function compareRouted(da: Device, ia: Interface, db: Device, ib: Interface, title: string): Section {
	const rows = new Rows(title);
	const [sa, sb] = [shutdownOf(da, ia), shutdownOf(db, ib)];
	const state = (s: Value<boolean> | null): Cell => (s ? { text: s.value ? 'shutdown' : 'not shut down', line: s.line } : { text: 'not known' });
	if (ia.kind === 'svi' || ib.kind === 'svi' || ia.kind === 'sub' || ib.kind === 'sub') {
		const off = [sa?.value && da.name, sb?.value && db.name].filter(Boolean) as string[];
		// A port without the line is in the first section.
		const open = [!sa && ia.kind === 'svi' && `${ia.name} on ${da.name}`, !sb && ib.kind === 'svi' && `${ib.name} on ${db.name}`].filter(Boolean) as string[];
		if (off.length === 2 && ia.kind === 'svi' && ib.kind === 'svi') rows.add('State', state(sa), state(sb), 'warning', 'Both VLAN interfaces are shut down, so nothing is routed here. The VLAN itself still passes.');
		else if (off.length) rows.add('State', state(sa), state(sb), 'fault', `The interface is shut down on ${listed(off)}.`);
		else if (open.length) rows.add('State', state(sa), state(sb), 'unknown', `No “no shutdown” line for ${listed(open)}. A Nexus VLAN interface starts shut down, so check that it is up.`);
	}

	const [a4, b4] = [family(da, ia, 4), family(db, ib, 4)];
	const list = (x: { subnet: Subnet; line: number }[], i: Interface): Cell => (x.length ? { text: `${x.map((o) => text(o.subnet)).join(', ')}${unnumbered(i) ? ' (unnumbered)' : ''}`, line: x[0].line } : { text: find(i.lines, /^ip address dhcp/i) ? 'from DHCP' : unnumbered(i) ? 'unnumbered, address not in the paste' : i.lines.some((l) => /^ip address (negotiated|pool)/i.test(l.words.join(' '))) ? 'learned' : 'none' });
	const show = [list(a4, ia), list(b4, ib)] as const;
	const twice = a4.some((p) => b4.some((q) => p.subnet.address === q.subnet.address));
	if (learned(da, ia, 4) || learned(db, ib, 4)) rows.add('IPv4 address', ...show, 'unknown', 'The paste does not hold the address of one end, so the two cannot be compared.');
	else if (unnumbered(ia) && unnumbered(ib)) rows.add('IPv4 address', ...show, a4[0] && b4[0] && a4[0].subnet.address === b4[0].subnet.address ? 'fault' : 'same', a4[0] && b4[0] && a4[0].subnet.address === b4[0].subnet.address ? 'Both ends use the same address.' : '');
	else if (a4.length && b4.length) {
		const [p, q] = [a4[0].subnet, b4[0].subnet];
		const overlap = a4.some((m) => b4.some((n) => m.subnet.network === n.subnet.network && m.subnet.prefix === n.subnet.prefix));
		const anycast = [ia, ib].every((i) => find(i.lines, /^fabric forwarding mode anycast-gateway$/i));
		if (twice && anycast && p.network === q.network && p.prefix === q.prefix) rows.add('IPv4 address', ...show, 'same', 'Both ends hold the anycast gateway address, which is meant to be the same.');
		else if (twice) rows.add('IPv4 address', ...show, 'fault', 'Both ends have the same address.');
		else if (p.network === q.network && p.prefix === q.prefix) rows.add('IPv4 address', ...show, 'same');
		else if (p.prefix !== q.prefix && ((p.address & q.netmask) === q.network || (q.address & p.netmask) === p.network)) rows.add('IPv4 address', ...show, 'fault', `The masks differ, /${p.prefix} and /${q.prefix}, so the two ends do not agree on the subnet.`);
		else if (overlap) rows.add('IPv4 address', ...show, 'warning', 'The two ends share a subnet only through a secondary address. OSPF uses the primary ones, which are in different subnets.');
		else rows.add('IPv4 address', ...show, 'fault', `The addresses are in different subnets, ${cidr(p)} and ${cidr(q)}.`);
	} else if (a4.length || b4.length) {
		rows.add('IPv4 address', ...show, 'warning', 'Only one end has an IPv4 address.');
	}

	const [a6, b6] = [family(da, ia, 6).filter(isGlobal), family(db, ib, 6).filter(isGlobal)];
	const six = (x: typeof a6, i: Interface): Cell => (x.length ? { text: x.map((o) => text(o.subnet)).join(', '), line: x[0].line } : { text: learned(i === ia ? da : db, i, 6) ? 'not in the paste' : linkLocalOf(i) ?? (runsIpv6(i) ? 'link-local only' : 'none') });
	if (runsIpv6(ia) || runsIpv6(ib)) {
		const cells = [six(a6, ia), six(b6, ib)] as const;
		const same = a6.find((p) => b6.some((q) => p.subnet.address === q.subnet.address));
		const common = a6.some((p) => b6.some((q) => p.subnet.network === q.subnet.network && p.subnet.prefix === q.subnet.prefix));
		if (!runsIpv6(ia) || !runsIpv6(ib)) rows.add('IPv6 address', ...cells, 'warning', 'Only one end runs IPv6.');
		else if (same && [ia, ib].every((i) => find(i.lines, /^fabric forwarding mode anycast-gateway$/i))) rows.add('IPv6 address', ...cells, 'same', 'Both ends hold the anycast gateway address, which is meant to be the same.');
		else if (same && !/eui-64/i.test(lineAt(ia, same.line))) rows.add('IPv6 address', ...cells, 'fault', 'Both ends have the same address.');
		else if (linkLocalOf(ia) && linkLocalOf(ia) === linkLocalOf(ib)) rows.add('IPv6 address', ...cells, 'fault', `Both ends have the link-local address ${linkLocalOf(ia)}.`);
		else if (!common && (learned(da, ia, 6) || learned(db, ib, 6))) rows.add('IPv6 address', ...cells, 'unknown', 'One end learns its address or prefix from elsewhere, so the two cannot be compared.');
		else if (common || (!a6.length && !b6.length)) rows.add('IPv6 address', ...cells, 'same');
		else if (!a6.length || !b6.length) rows.add('IPv6 address', ...cells, 'warning', 'One end has only a link-local address. Routing protocols can use it, but the two ends share no global prefix.');
		else rows.add('IPv6 address', ...cells, 'fault', 'The two ends have no IPv6 prefix in common.');
	}

	// OSPF has its own row for the MTU, so this one is for a link without it.
	for (const [f, on] of [[4, a4.length > 0 && b4.length > 0], [6, runsIpv6(ia) && runsIpv6(ib)]] as const) {
		const version = f === 4 ? 2 : 3;
		if (!on || (ospfOf(da, ia, version) && ospfOf(db, ib, version))) continue;
		const [m, n] = [ipMtu(da, ia, f), ipMtu(db, ib, f)];
		if (!m || !n) {
			rows.add(`IPv${f} MTU`, cell(m, String, 'not known'), cell(n, String, 'not known'), 'unknown', 'The MTU a Nexus subinterface takes from its port is not in the guides I read. Compare it with “show interface”.');
			continue;
		}
		if ((m.value === n.value && m.line === undefined && n.line === undefined)) continue;
		rows.add(`IPv${f} MTU`, cell(m), cell(n), m.value === n.value ? 'same' : 'warning', m.value === n.value ? '' : `Packets over ${Math.min(m.value, n.value)} bytes from the end with the larger MTU can be dropped at the other.`);
	}
	return rows;
}

const isGlobal = (o: { subnet: Subnet }) => o.subnet.network >> 118n !== 0x3fan;
const lineAt = (i: Interface, line: number) => i.lines.find((l) => l.line === line)?.words.join(' ') ?? '';

// --- What no row is about

const COMPARED =
	/^(no )?(description|shutdown|switchport$|switchport (mode|access vlan|nonegotiate|trunk (native|allowed) vlan|trunk encapsulation)|channel-group|(port-channel|lacp) min-links|fabric forwarding mode anycast-gateway|mtu|ip mtu|ipv6 mtu|speed|duplex|fec|ip address|ipv6 (address|enable)|ip unnumbered|(ip )?vrf forwarding|vrf member|encapsulation dot1q|vpc|spanning-tree (port type|portfast|bpduguard|bpdufilter)|ip (router )?ospf (\S+ area|network|hello-interval|dead-interval|authentication|message-digest-key|mtu-ignore|priority|passive-interface|shutdown|ttl-security)|(ipv6 ospf|ospfv3)( \d+)?( ipv6)? (area(?!.* ipv4)|instance|shutdown|network|hello-interval|dead-interval|authentication|encryption|mtu-ignore|priority|passive-interface)|ipv6 router ospfv3|ipv6 link-local|source template|inherit port-profile|state enabled|negotiat(e|ion) auto|snmp trap link-status|load-interval|logging event)/i;

function unreadOf(interfaces: Iterable<Interface>): Unread[] {
	const out: Unread[] = [];
	const add = (node: ConfigLine) => {
		const line = node.words.join(' ');
		if (!COMPARED.test(line)) out.push({ line: node.line, text: masked(line) });
	};
	for (const i of interfaces) i.lines.forEach(add);
	return out.sort((x, y) => x.line - y.line);
}

// --- The whole comparison

function endOf(d: Device, id: string): End {
	const chosen = d.interfaces.get(id)!;
	const { logical, missing } = logicalOf(d, chosen);
	return {
		d,
		ports: chosen.kind === 'channel' ? membersOf(d, chosen) : [chosen],
		logical,
		missing: missing ? `port-channel ${bundleOf(chosen)!.group}` : '',
		switching: layerOf(d, logical).value === 'switched' ? switchingOf(d, logical) : null,
	};
}

export function compareLink(da: Device, ida: string, db: Device, idb: string): Comparison {
	const [a, b] = [endOf(da, ida), endOf(db, idb)];
	const sections: Section[] = [];
	const absent: string[] = [];
	comparePorts(a, b, sections);
	compareChannel(a, b, sections, absent);
	const lanes = compareVlans(a, b, sections);
	compareTree(a, b, { a: lanes.a.trunk, b: lanes.b.trunk }, sections);
	compareMtu(a, b, sections);
	// What no line sets may come from a template that was not pasted, so it is neither a fit nor a fault.
	const [ma, mb] = [a, b].map((e) => [...e.ports, e.logical].some((i) => i.missing.length));
	for (const row of ma || mb ? sections.flatMap((s) => s.rows) : []) {
		const from = [ma && row.a.text && row.a.line === undefined && da.name, mb && row.b.text && row.b.line === undefined && db.name].filter(Boolean) as string[];
		if (!from.length || row.result === 'unknown' || row.setting === 'Members') continue;
		row.result = 'unknown';
		row.message = `No line in the paste sets this on ${listed(from)}, and the template or port profile that is missing can.`;
	}

	const used: { a: Set<Interface>; b: Set<Interface> } = { a: new Set([...a.ports, a.logical]), b: new Set([...b.ports, b.logical]) };
	const routed = (i: Interface | null | undefined, j: Interface | null | undefined, how: string) => {
		if (!i || !j) return;
		used.a.add(i);
		used.b.add(j);
		const title = i.name.toLowerCase() === j.name.toLowerCase() ? i.name : `${i.name} and ${j.name}`;
		const section = compareRouted(da, i, db, j, i.kind === 'physical' && j.kind === 'physical' ? 'Addresses' : `${title}, ${how}`);
		if (section.rows.length) sections.push(section);
		for (const version of [2, 3] as const) {
			const ospf = new Rows(`${version === 2 ? 'OSPF' : 'OSPFv3'}${i.kind === 'physical' && j.kind === 'physical' ? '' : `, ${title}`}`);
			compareOspf(ospf, da, i, db, j, version);
			if (ospf.rows.length) sections.push(ospf);
		}
	};
	// With different VLANs at the two ends of an untagged link, the rows above already say so, and
	// their VLAN interfaces are not meant to meet.
	const strangers = lanes.a.untagged?.kind === 'svi' && lanes.b.untagged?.kind === 'svi' && lanes.a.untagged.id !== lanes.b.untagged.id;
	if (!strangers) routed(lanes.a.untagged, lanes.b.untagged, 'untagged');
	for (const [v, i] of [...lanes.a.tagged].sort(([p], [q]) => p - q)) routed(i, lanes.b.tagged.get(v), `VLAN ${v}`);
	if (!sections.some((s) => s.title.startsWith('OSPF'))) absent.push('OSPF on this link');

	const bgp = compareBgp(da, db, used);
	if (bgp.length) sections.push(...bgp);
	else absent.push('a BGP neighbor line for the other end');
	return { sections: sections.map(({ title, rows }) => ({ title, rows })), unread: { a: unreadOf(used.a), b: unreadOf(used.b) }, absent };
}
