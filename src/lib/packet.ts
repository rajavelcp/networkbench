// Decodes a packet's headers, layer by layer, for the packet decoder. Its bytes come from a pasted
// hex dump (hex-dump.ts) or a capture file (capture-file.ts). Nothing here touches the page: a packet goes in as bytes and comes out as a
// list of layers, each a list of named fields.

import { ethertypes, ports, protocols } from '../data/ports';
import { duration, plural } from './format';
import { formatAddress } from './ip';
import { formatMac, isLocal, isMulticast, special } from './mac';

export interface Field {
	name: string;
	value: string;
	note?: string;
	flag?: 'warn' | 'bad';
	// The value is an address another tool can look up.
	link?: 'mac' | 'ip';
}

export interface Layer {
	name: string;
	// Byte range in the packet, end exclusive.
	start: number;
	end: number;
	fields: Field[];
}

export interface Issue {
	kind: '' | 'warn' | 'bad';
	text: string;
}

export interface Packet {
	bytes: Uint8Array;
	layers: Layer[];
	// Short layer names from the outside in, e.g. Ethernet, VLAN 110, IPv4, TCP.
	path: string[];
	// "source → destination" and a one-line description, both from the innermost layer that has one.
	flow: string;
	info: string;
	issues: Issue[];
}

export type Start = 'auto' | 'ethernet' | 'ip';
// Where a packet starts: as above, or as a number, straight after a link header that gave its
// EtherType, as in a Linux "cooked" capture.
export type Begin = Start | number;

/* ---------- Names ---------- */

const ETHER = new Map<number, string>(ethertypes.map((e) => [parseInt(e.value, 16), e.name]));
for (const [value, name] of [
	[0x8035, 'RARP'],
	[0x9100, 'QinQ outer tag'],
	[0x8909, 'Cisco TrustSec (CMD)'],
	[0x88be, 'ERSPAN'],
	[0x22eb, 'ERSPAN type III'],
	[0x6558, 'Bridged Ethernet'],
] as const) {
	if (!ETHER.has(value)) ETHER.set(value, name);
}

const PROTO = new Map<number, string>(protocols.map((p) => [p.number, p.name]));
for (const [value, name] of [
	[0, 'IPv6 hop-by-hop options'],
	[43, 'IPv6 routing header'],
	[44, 'IPv6 fragment header'],
	[59, 'No next header'],
	[60, 'IPv6 destination options'],
] as const) {
	PROTO.set(value, name);
}

const SERVICE = new Map<string, string>();
for (const p of ports) {
	if (!/^\d+$/.test(p.port)) continue;
	for (const proto of p.proto.split('/')) {
		if (!SERVICE.has(`${proto}/${p.port}`)) SERVICE.set(`${proto}/${p.port}`, p.service);
	}
}

const DSCP: Record<number, string> = {
	0: 'best effort',
	8: 'CS1',
	10: 'AF11',
	12: 'AF12',
	14: 'AF13',
	16: 'CS2',
	18: 'AF21',
	20: 'AF22',
	22: 'AF23',
	24: 'CS3',
	26: 'AF31',
	28: 'AF32',
	30: 'AF33',
	32: 'CS4',
	34: 'AF41',
	36: 'AF42',
	38: 'AF43',
	40: 'CS5',
	44: 'Voice admit',
	46: 'EF',
	48: 'CS6',
	56: 'CS7',
};
const ECN = ['', 'ECT(1)', 'ECT(0)', 'congestion experienced'];

const GROUPS: Record<string, string> = {
	'255.255.255.255': 'Broadcast',
	'224.0.0.1': 'All hosts on the segment',
	'224.0.0.2': 'All routers on the segment',
	'224.0.0.5': 'All OSPF routers',
	'224.0.0.6': 'OSPF designated routers',
	'224.0.0.9': 'RIP version 2',
	'224.0.0.10': 'EIGRP',
	'224.0.0.13': 'PIM',
	'224.0.0.18': 'VRRP',
	'224.0.0.22': 'IGMP version 3',
	'224.0.0.102': 'HSRP version 2 and GLBP',
	'224.0.0.251': 'mDNS',
	'224.0.0.252': 'LLMNR',
	'ff02::1': 'All nodes on the link',
	'ff02::2': 'All routers on the link',
	'ff02::5': 'All OSPFv3 routers',
	'ff02::6': 'OSPFv3 designated routers',
	'ff02::a': 'EIGRP',
	'ff02::d': 'PIM',
	'ff02::12': 'VRRP',
	'ff02::16': 'MLD version 2',
	'ff02::fb': 'mDNS',
	'ff02::1:2': 'DHCPv6 servers and relays',
};

export const hex = (n: number, width = 2) => n.toString(16).padStart(width, '0');
const h16 = (n: number) => `0x${hex(n, 4)}`;
const named = (n: number, name: string | undefined) => (name ? `${n} (${name})` : String(n));
export const etherText = (type: number) => (ETHER.has(type) ? `${h16(type)} (${ETHER.get(type)})` : h16(type));
const portText = (port: number, proto: 'TCP' | 'UDP') => named(port, SERVICE.get(`${proto}/${port}`));
const service = (a: number, b: number, proto: 'TCP' | 'UDP') => SERVICE.get(`${proto}/${b}`) ?? SERVICE.get(`${proto}/${a}`);

/* ---------- Reading bytes ---------- */

interface Ctx {
	b: Uint8Array;
	layers: Layer[];
	path: string[];
	flow: string;
	info: string;
	issues: Issue[];
	// Above zero while decoding the start of a packet quoted inside an ICMP error, which is cut
	// short by design.
	quoted: number;
	trailers: [number, number][];
}

// Leaves an acronym such as TTL as it is.
const lowerFirst = (text: string) => (/^[A-Z][A-Z]/.test(text) ? text : text[0].toLowerCase() + text.slice(1));
const u16 = (c: Ctx, at: number) => (c.b[at] << 8) | c.b[at + 1];
const u24 = (c: Ctx, at: number) => (c.b[at] << 16) | u16(c, at + 1);
const u32 = (c: Ctx, at: number) => ((c.b[at] << 24) | u24(c, at + 1)) >>> 0;
const hexOf = (c: Ctx, at: number, end: number) => Array.from(c.b.subarray(at, end), (x) => hex(x)).join('');
const macAt = (c: Ctx, at: number) => hexOf(c, at, at + 6).toUpperCase();
const ip4At = (c: Ctx, at: number) => c.b.subarray(at, at + 4).join('.');
const ip6At = (c: Ctx, at: number) => formatAddress(BigInt(`0x${hexOf(c, at, at + 16)}`), 6);
const textAt = (c: Ctx, at: number, end: number) =>
	Array.from(c.b.subarray(at, end), (x) => (x >= 32 && x < 127 ? String.fromCharCode(x) : x === 10 ? '\n' : '')).join('');
const firstLine = (text: string) => text.trim().split('\n')[0].trim();

function layer(c: Ctx, name: string, start: number, end: number, fields: Field[]): Layer {
	const made = { name, start, end, fields };
	c.layers.push(made);
	return made;
}

// True when fewer than `need` bytes are left, after recording that the header is cut short.
function cut(c: Ctx, name: string, at: number, end: number, need: number): boolean {
	if (end - at >= need) return false;
	if (end > at) layer(c, name, at, end, [{ name: 'Captured', value: `${end - at} of ${need} bytes`, note: 'Too short to decode' }]);
	if (!c.quoted) c.issues.push({ kind: 'warn', text: `The capture ends inside the ${name} header, so the rest could not be decoded.` });
	return true;
}

function data(c: Ctx, name: string, at: number, end: number, note?: string) {
	if (end <= at) return;
	const fields: Field[] = [{ name: 'Length', value: plural(end - at, 'byte'), note }];
	const sample = c.b.subarray(at, Math.min(end, at + 96));
	const printable = sample.filter((x) => (x >= 32 && x < 127) || x === 9 || x === 10 || x === 13).length;
	if (printable >= 8 && printable >= sample.length * 0.9) fields.push({ name: 'Text', value: firstLine(textAt(c, at, at + sample.length)) });
	layer(c, name, at, end, fields);
}

function macField(name: string, mac: string): Field {
	const note = special(mac)?.split('. ')[0] ?? (isMulticast(mac) ? 'Multicast' : isLocal(mac) ? 'Locally administered' : undefined);
	return { name, value: formatMac(mac, 'colon'), note, link: 'mac' };
}

const ipField = (name: string, address: string): Field => ({
	name,
	value: address,
	note: GROUPS[address] ?? (address.startsWith('ff02::1:ff') ? 'Solicited-node multicast, used by neighbor discovery' : undefined),
	link: 'ip',
});

/* ---------- Checksums ---------- */

function sum16(b: Uint8Array, start: number, end: number): number {
	let sum = 0;
	for (let i = start; i + 1 < end; i += 2) sum += (b[i] << 8) | b[i + 1];
	if ((end - start) & 1) sum += b[end - 1] << 8;
	return sum;
}

function fold(sum: number): number {
	while (sum > 0xffff) sum = (sum % 0x10000) + Math.floor(sum / 0x10000);
	return sum;
}

// `total` is the one's complement sum over everything the checksum covers, the stored value
// included, or null when the whole of it was not captured.
function checksum(c: Ctx, what: string, stored: number, total: number | null): Field {
	const field: Field = { name: 'Checksum', value: h16(stored) };
	if (total === null) return field;
	const sum = fold(total);
	if (sum === 0xffff) return { ...field, note: 'Correct' };
	// A router quoting a packet in an ICMP error often leaves the checksum it had before.
	if (c.quoted) return { ...field, note: `Does not match (${h16(fold(stored + 0xffff - sum))}), which is common in a quoted packet` };
	c.issues.push({
		kind: 'warn',
		text:
			what === 'IPv4 header'
				? 'The IPv4 header checksum is wrong, so a router would drop this packet.'
				: `The ${what} checksum is wrong. That is normal in a capture taken on the sending host, where the network card fills it in later. Anywhere else, the packet was damaged or rewritten badly.`,
	});
	return { ...field, note: `Wrong: should be ${h16(fold(stored + 0xffff - sum))}`, flag: 'warn' };
}

/* ---------- Link layer ---------- */

function ethernet(c: Ctx, at: number, end: number) {
	if (cut(c, 'Ethernet', at, end, 14)) return;
	const dst = macAt(c, at);
	const src = macAt(c, at + 6);
	const type = u16(c, at + 12);
	c.path.push('Ethernet');
	c.flow = `${formatMac(src, 'colon')} → ${formatMac(dst, 'colon')}`;
	const fields = [macField('Destination', dst), macField('Source', src)];
	if (type <= 1500) {
		fields.push({ name: 'Length', value: plural(type, 'byte'), note: '802.3 frame: a length here, not an EtherType' });
		layer(c, 'Ethernet', at, at + 14, fields);
		llc(c, at + 14, end, type);
		return;
	}
	fields.push({ name: 'EtherType', value: etherText(type) });
	layer(c, 'Ethernet', at, at + 14, fields);
	byEtherType(c, type, at + 14, end);
}

function byEtherType(c: Ctx, type: number, at: number, end: number) {
	c.info = ETHER.get(type) ?? `EtherType ${h16(type)}`;
	switch (type) {
		case 0x0800:
			return ipv4(c, at, end);
		case 0x86dd:
			return ipv6(c, at, end);
		case 0x0806:
			return arp(c, at, end);
		case 0x8100:
		case 0x88a8:
		case 0x9100:
			return vlan(c, type, at, end);
		case 0x8847:
		case 0x8848:
			return mpls(c, at, end);
		case 0x8909:
			return trustsec(c, at, end);
		case 0x88cc:
			return lldp(c, at, end);
		case 0x8809:
			return slow(c, at, end);
		case 0x6558:
			return ethernet(c, at, end);
		case 0x88be:
			return erspan(c, at, end, 2);
		case 0x22eb:
			return erspan(c, at, end, 3);
		default:
			return data(c, ETHER.get(type) ?? 'Payload', at, end);
	}
}

function vlan(c: Ctx, tag: number, at: number, end: number) {
	const name = tag === 0x8100 ? '802.1Q tag' : 'QinQ outer tag';
	if (cut(c, name, at, end, 4)) return;
	const tci = u16(c, at);
	const id = tci & 0xfff;
	const type = u16(c, at + 2);
	c.path.push(`VLAN ${id}`);
	layer(c, name, at, at + 4, [
		{ name: 'Priority', value: String(tci >> 13), note: 'Class of service (PCP)' },
		{ name: 'Drop eligible', value: tci & 0x1000 ? 'Yes' : 'No' },
		{ name: 'VLAN', value: String(id), note: id === 0 ? 'Priority tag only: no VLAN' : undefined },
		{ name: 'EtherType', value: etherText(type) },
	]);
	if (type <= 1500) llc(c, at + 4, end, type);
	else byEtherType(c, type, at + 4, end);
}

// Cisco metadata header, which carries the security group tag between TrustSec switches.
function trustsec(c: Ctx, at: number, end: number) {
	if (cut(c, 'Cisco TrustSec', at, end, 8)) return;
	const tag = u16(c, at + 4);
	const type = u16(c, at + 6);
	c.path.push(`SGT ${tag}`);
	layer(c, 'Cisco TrustSec', at, at + 8, [
		{ name: 'Version', value: String(c.b[at]) },
		{ name: 'Security group tag', value: String(tag) },
		{ name: 'EtherType', value: etherText(type) },
	]);
	byEtherType(c, type, at + 8, end);
}

const LABELS: Record<number, string> = { 0: 'IPv4 explicit null', 1: 'Router alert', 2: 'IPv6 explicit null', 3: 'Implicit null', 13: 'Generic associated channel' };

function mpls(c: Ctx, at: number, end: number) {
	const fields: Field[] = [];
	const labels: number[] = [];
	let next = at;
	for (;;) {
		if (cut(c, 'MPLS', next, end, 4)) return;
		const entry = u32(c, next);
		const label = entry >>> 12;
		labels.push(label);
		fields.push({ name: `Label ${labels.length}`, value: String(label), note: [LABELS[label], `TC ${(entry >> 9) & 7}`, `TTL ${entry & 255}`].filter(Boolean).join(', ') });
		next += 4;
		if (entry & 0x100) break;
	}
	c.path.push(`MPLS ${labels.join('/')}`);
	c.info = `MPLS label ${labels.join(', ')}`;
	layer(c, 'MPLS', at, next, fields);
	// MPLS does not say what it carries: an IP packet starts with its version number.
	const version = c.b[next] >> 4;
	if (version === 4) ipv4(c, next, end);
	else if (version === 6) ipv6(c, next, end);
	else data(c, 'MPLS payload', next, end, 'Not an IP packet: probably a pseudowire');
}

function llc(c: Ctx, at: number, end: number, length: number) {
	if (at + length < end) {
		c.trailers.push([at + length, end]);
		end = at + length;
	}
	if (cut(c, 'LLC', at, end, 3)) return;
	const dsap = c.b[at];
	const ssap = c.b[at + 1];
	if (dsap === 0xaa && ssap === 0xaa) {
		if (cut(c, 'LLC and SNAP', at, end, 8)) return;
		const oui = u24(c, at + 3);
		const pid = u16(c, at + 6);
		const cisco: Record<number, string> = { 0x2000: 'CDP', 0x2003: 'VTP', 0x2004: 'DTP', 0x0104: 'PAgP', 0x0111: 'UDLD', 0x010b: 'PVST+' };
		const name = oui === 0x00000c ? cisco[pid] : oui === 0 ? ETHER.get(pid) : undefined;
		layer(c, 'LLC and SNAP', at, at + 8, [
			{ name: 'Organization', value: `0x${hex(oui, 6)}`, note: oui === 0x00000c ? 'Cisco' : undefined },
			{ name: 'Protocol', value: named(pid, name).replace(/^\d+/, h16(pid)) },
		]);
		c.info = name ?? 'SNAP';
		if (oui === 0) return byEtherType(c, pid, at + 8, end);
		if (oui === 0x00000c && pid === 0x2000) return cdp(c, at + 8, end);
		if (oui === 0x00000c && pid === 0x010b) return stp(c, at + 8, end);
		if (name) c.path.push(name);
		return data(c, name ?? 'Payload', at + 8, end);
	}
	const names: Record<number, string> = { 0x42: 'Spanning tree', 0xfe: 'IS-IS', 0xf0: 'NetBIOS' };
	layer(c, 'LLC', at, at + 3, [
		{ name: 'Destination SAP', value: `0x${hex(dsap)}`, note: names[dsap] },
		{ name: 'Source SAP', value: `0x${hex(ssap)}` },
	]);
	c.info = names[dsap] ?? 'LLC';
	if (dsap === 0x42) return stp(c, at + 3, end);
	if (names[dsap]) c.path.push(names[dsap]);
	data(c, names[dsap] ?? 'Payload', at + 3, end);
}

function stp(c: Ctx, at: number, end: number) {
	if (cut(c, 'Spanning tree', at, end, 4)) return;
	const version = c.b[at + 2];
	const kind = c.b[at + 3];
	const name = version === 0 ? 'STP' : version === 2 ? 'RSTP' : version === 3 ? 'MSTP' : `STP version ${version}`;
	c.path.push(name);
	if (kind === 0x80) {
		c.info = `${name} topology change notification`;
		layer(c, 'Spanning tree', at, end, [
			{ name: 'Version', value: name },
			{ name: 'Type', value: 'Topology change notification' },
		]);
		return;
	}
	if (cut(c, 'Spanning tree', at, end, 35)) return;
	const flags = c.b[at + 4];
	const bridge = (from: number) => `${u16(c, from)} / ${formatMac(macAt(c, from + 2), 'colon')}`;
	const priority = (from: number) => {
		const value = u16(c, from);
		return value & 0xfff ? `Priority ${value & 0xf000} plus system ID ${value & 0xfff} (the VLAN, in PVST+)` : undefined;
	};
	const seconds = (from: number) => `${u16(c, from) / 256} s`;
	const roles = ['', 'alternate or backup', 'root', 'designated'];
	const set = [
		flags & 0x01 && 'topology change',
		flags & 0x02 && 'proposal',
		version >= 2 && roles[(flags >> 2) & 3] && `${roles[(flags >> 2) & 3]} port`,
		flags & 0x10 && 'learning',
		flags & 0x20 && 'forwarding',
		flags & 0x40 && 'agreement',
		flags & 0x80 && 'topology change acknowledged',
	].filter(Boolean);
	const isRoot = hexOf(c, at + 5, at + 13) === hexOf(c, at + 17, at + 25);
	const fields: Field[] = [
		{ name: 'Version', value: name },
		{ name: 'Flags', value: `0x${hex(flags)}`, note: set.join(', ') || undefined },
		{ name: 'Root bridge', value: bridge(at + 5), note: priority(at + 5) },
		{ name: 'Root path cost', value: String(u32(c, at + 13)) },
		{ name: 'Sending bridge', value: bridge(at + 17), note: isRoot ? 'This bridge is the root' : priority(at + 17) },
		{ name: 'Port', value: h16(u16(c, at + 25)), note: `Priority ${c.b[at + 25] & 0xf0}, port ${u16(c, at + 25) & 0xfff}` },
		{ name: 'Message age', value: seconds(at + 27) },
		{ name: 'Max age', value: seconds(at + 29) },
		{ name: 'Hello time', value: seconds(at + 31) },
		{ name: 'Forward delay', value: seconds(at + 33) },
	];
	// PVST+ adds the VLAN the BPDU belongs to.
	if (end - at >= 42 && u16(c, at + 36) === 0 && u16(c, at + 38) === 2) fields.push({ name: 'VLAN', value: String(u16(c, at + 40)) });
	c.info = `${name} from ${bridge(at + 17)}, root ${bridge(at + 5)}, cost ${u32(c, at + 13)}`;
	layer(c, 'Spanning tree', at, end, fields);
}

function cdp(c: Ctx, at: number, end: number) {
	if (cut(c, 'CDP', at, end, 4)) return;
	c.path.push('CDP');
	const fields: Field[] = [
		{ name: 'Version', value: String(c.b[at]) },
		{ name: 'Hold time', value: `${c.b[at + 1]} s` },
	];
	const addresses = (from: number, to: number) => {
		const found: string[] = [];
		let p = from + 4;
		for (let n = u32(c, from); n > 0 && p + 2 <= to; n--) {
			const protoLength = c.b[p + 1];
			const length = u16(c, p + 2 + protoLength);
			const start = p + 4 + protoLength;
			if (start + length > to) break;
			if (length === 4) found.push(ip4At(c, start));
			else if (length === 16) found.push(ip6At(c, start));
			p = start + length;
		}
		return found.join(', ');
	};
	let device = '';
	let port = '';
	for (let p = at + 4; p + 4 <= end; ) {
		const type = u16(c, p);
		const length = u16(c, p + 2);
		if (length < 4 || p + length > end) break;
		const text = () => firstLine(textAt(c, p + 4, p + length));
		if (type === 1) fields.push({ name: 'Device ID', value: (device = text()) });
		else if (type === 2) fields.push({ name: 'Addresses', value: addresses(p + 4, p + length) });
		else if (type === 3) fields.push({ name: 'Port ID', value: (port = text()), note: 'The port it was sent from' });
		else if (type === 5) fields.push({ name: 'Software', value: text() });
		else if (type === 6) fields.push({ name: 'Platform', value: text() });
		else if (type === 9) fields.push({ name: 'VTP domain', value: text() || '(none)' });
		else if (type === 10) fields.push({ name: 'Native VLAN', value: String(u16(c, p + 4)) });
		else if (type === 11) fields.push({ name: 'Duplex', value: c.b[p + 4] ? 'Full' : 'Half' });
		else if (type === 0x16) fields.push({ name: 'Management addresses', value: addresses(p + 4, p + length) });
		p += length;
	}
	c.info = `CDP from ${device || 'unknown device'}${port ? `, ${port}` : ''}`;
	layer(c, 'CDP', at, end, fields);
}

function lldp(c: Ctx, at: number, end: number) {
	c.path.push('LLDP');
	const fields: Field[] = [];
	let system = '';
	let port = '';
	let p = at;
	while (p + 2 <= end) {
		const head = u16(c, p);
		const type = head >> 9;
		const length = head & 0x1ff;
		const from = p + 2;
		const to = from + length;
		p = to;
		if (type === 0 || to > end) break;
		// Chassis and port IDs start with a byte that says what kind of ID follows.
		const id = () => (c.b[from] === (type === 1 ? 4 : 3) && length === 7 ? formatMac(macAt(c, from + 1), 'colon') : firstLine(textAt(c, from + 1, to)) || hexOf(c, from + 1, to));
		if (type === 1) fields.push({ name: 'Chassis ID', value: id() });
		else if (type === 2) fields.push({ name: 'Port ID', value: (port = id()), note: 'The port it was sent from' });
		else if (type === 3) fields.push({ name: 'Time to live', value: `${u16(c, from)} s` });
		else if (type === 4) fields.push({ name: 'Port description', value: firstLine(textAt(c, from, to)) });
		else if (type === 5) fields.push({ name: 'System name', value: (system = firstLine(textAt(c, from, to))) });
		else if (type === 6) fields.push({ name: 'System description', value: firstLine(textAt(c, from, to)) });
		else if (type === 8 && length >= 6) {
			const kind = c.b[from + 1];
			if (kind === 1) fields.push({ name: 'Management address', value: ip4At(c, from + 2) });
			else if (kind === 2 && length >= 18) fields.push({ name: 'Management address', value: ip6At(c, from + 2) });
		} else if (type === 127 && length >= 6 && u24(c, from) === 0x0080c2 && c.b[from + 3] === 1) {
			fields.push({ name: 'Port VLAN', value: String(u16(c, from + 4)) });
		}
	}
	c.info = `LLDP from ${system || 'unknown device'}${port ? `, ${port}` : ''}`;
	layer(c, 'LLDP', at, Math.min(p, end), fields);
	if (p < end) c.trailers.push([p, end]);
}

// The "slow protocols" EtherType: LACP is the one that matters.
function slow(c: Ctx, at: number, end: number) {
	if (c.b[at] !== 1) {
		const name = c.b[at] === 2 ? 'LACP marker' : c.b[at] === 3 ? 'Ethernet OAM' : 'Slow protocol';
		c.info = name;
		return data(c, name, at, end);
	}
	if (cut(c, 'LACP', at, end, 42)) return;
	c.path.push('LACP');
	const STATE = ['active', 'short timeout', 'aggregatable', 'in sync', 'collecting', 'distributing', 'defaulted', 'expired'];
	const side = (who: string, from: number): Field[] => [
		{ name: `${who} system`, value: `${u16(c, from)} / ${formatMac(macAt(c, from + 2), 'colon')}`, note: 'System priority and ID' },
		{ name: `${who} key`, value: String(u16(c, from + 8)) },
		{ name: `${who} port`, value: `${u16(c, from + 10)} / ${u16(c, from + 12)}`, note: 'Port priority and number' },
		{
			name: `${who} state`,
			value: `0x${hex(c.b[from + 14])}`,
			note: STATE.filter((_, bit) => c.b[from + 14] & (1 << bit)).join(', ') || 'passive, long timeout, individual',
			flag: c.b[from + 14] & 0xc0 ? 'warn' : undefined,
		},
	];
	// Bit 6 of the actor state (at + 18) and the partner state (at + 38) is "defaulted".
	if (c.b[at + 18] & 0x40 || c.b[at + 38] & 0x40) c.issues.push({ kind: 'warn', text: 'LACP reports a defaulted state: one side is not receiving LACP from the other.' });
	c.info = `LACP actor ${formatMac(macAt(c, at + 6), 'colon')} key ${u16(c, at + 12)} port ${u16(c, at + 16)}`;
	layer(c, 'LACP', at, end, [{ name: 'Version', value: String(c.b[at + 1]) }, ...side('Actor', at + 4), ...side('Partner', at + 24)]);
}

function arp(c: Ctx, at: number, end: number) {
	if (cut(c, 'ARP', at, end, 28)) return;
	c.path.push('ARP');
	if (u16(c, at) !== 1 || u16(c, at + 2) !== 0x0800) return data(c, 'ARP', at, end, 'Not Ethernet and IPv4');
	const op = u16(c, at + 6);
	const senderMac = macAt(c, at + 8);
	const sender = ip4At(c, at + 14);
	const target = ip4At(c, at + 24);
	const note = sender === target ? 'Gratuitous: announces its own address' : sender === '0.0.0.0' ? 'Probe: checks whether the address is in use' : undefined;
	c.flow = `${sender} → ${target}`;
	c.info = op === 1 ? `ARP: who has ${target}? Tell ${sender}` : op === 2 ? `ARP: ${sender} is at ${formatMac(senderMac, 'colon')}` : `ARP operation ${op}`;
	layer(c, 'ARP', at, at + 28, [
		{ name: 'Operation', value: named(op, ['', 'request', 'reply', 'reverse request', 'reverse reply'][op]), note },
		macField('Sender MAC', senderMac),
		{ name: 'Sender IP', value: sender, link: 'ip' },
		macField('Target MAC', macAt(c, at + 18)),
		{ name: 'Target IP', value: target, link: 'ip' },
	]);
	if (at + 28 < end) c.trailers.push([at + 28, end]);
}

/* ---------- IP ---------- */

interface Pseudo {
	// One's complement sum of the source and destination addresses.
	sum: number;
	// The whole of the IP payload was captured and it is not a fragment.
	whole: boolean;
}

function ipv4(c: Ctx, at: number, end: number) {
	if (cut(c, 'IPv4', at, end, 20)) return;
	const header = (c.b[at] & 15) * 4;
	if (c.b[at] >> 4 !== 4 || header < 20) {
		if (!c.quoted) c.issues.push({ kind: 'warn', text: 'This should be an IPv4 header, but it does not start like one. Check the “starts at” setting, or whether the dump is complete.' });
		return data(c, 'Not an IPv4 header', at, end);
	}
	if (cut(c, 'IPv4', at, end, header)) return;
	const tos = c.b[at + 1];
	const total = u16(c, at + 2);
	const fragment = u16(c, at + 6);
	const offset = (fragment & 0x1fff) * 8;
	const more = !!(fragment & 0x2000);
	const ttl = c.b[at + 8];
	const proto = c.b[at + 9];
	const src = ip4At(c, at + 12);
	const dst = ip4At(c, at + 16);

	let stop = end;
	let whole = true;
	if (total >= header && at + total < end) {
		stop = at + total;
		if (!c.quoted) c.trailers.push([stop, end]);
	} else if (at + total > end) {
		whole = false;
		if (!c.quoted) c.issues.push({ kind: 'warn', text: `The IPv4 packet is ${total} bytes long but only ${end - at} of them are in the capture. The capture was probably limited to the start of each packet.` });
	} else if (total < header) {
		whole = false;
	}

	const fields: Field[] = [
		{ name: 'Version', value: '4' },
		{ name: 'Header length', value: `${header} bytes`, note: header > 20 ? `Includes ${header - 20} bytes of options` : undefined },
		{ name: 'DSCP', value: named(tos >> 2, DSCP[tos >> 2]), note: ECN[tos & 3] ? `ECN: ${ECN[tos & 3]}` : undefined },
		{ name: 'Total length', value: `${total} bytes`, note: total === 0 ? 'Zero: left for the network card to fill in (segmentation offload)' : undefined },
		{ name: 'Identification', value: `${h16(u16(c, at + 4))} (${u16(c, at + 4)})` },
		{
			name: 'Flags',
			value: [fragment & 0x4000 && 'DF', more && 'MF'].filter(Boolean).join(', ') || 'None',
			note: [fragment & 0x4000 && 'do not fragment', more && 'more fragments follow'].filter(Boolean).join('; ') || undefined,
		},
		{ name: 'Fragment offset', value: String(offset) },
		{
			name: 'Time to live',
			value: String(ttl),
			note: ttl <= 1 && !dst.startsWith('224.0.0.') && dst !== '255.255.255.255' ? 'The next router will drop it and send back a time exceeded message' : undefined,
			flag: ttl === 0 ? 'warn' : undefined,
		},
		{ name: 'Protocol', value: named(proto, PROTO.get(proto)) },
		checksum(c, 'IPv4 header', u16(c, at + 10), sum16(c.b, at, at + header)),
		ipField('Source', src),
		ipField('Destination', dst),
	];
	if (header > 20) fields.push({ name: 'Options', value: hexOf(c, at + 20, at + header) });
	layer(c, 'IPv4', at, at + header, fields);
	c.path.push('IPv4');
	c.flow = `${src} → ${dst}`;
	c.info = PROTO.get(proto) ?? `IP protocol ${proto}`;

	if (offset > 0) {
		c.info = `${c.info} fragment, offset ${offset}`;
		if (!c.quoted) c.issues.push({ kind: '', text: `This is a later fragment of a larger packet (offset ${offset}). The ${PROTO.get(proto) ?? 'next'} header is in the first fragment, so there are no ports here.` });
		return data(c, 'Fragment data', at + header, stop);
	}
	if (more && !c.quoted) c.issues.push({ kind: '', text: 'This is the first fragment of a larger packet, so the payload is incomplete and its checksum cannot be checked.' });
	transport(c, proto, at + header, stop, { sum: sum16(c.b, at + 12, at + 20), whole: whole && !more && !c.quoted });
}

function ipv6(c: Ctx, at: number, end: number) {
	if (cut(c, 'IPv6', at, end, 40)) return;
	if (c.b[at] >> 4 !== 6) {
		if (!c.quoted) c.issues.push({ kind: 'warn', text: 'This should be an IPv6 header, but it does not start like one. Check the “starts at” setting, or whether the dump is complete.' });
		return data(c, 'Not an IPv6 header', at, end);
	}
	const word = u32(c, at);
	const tc = (word >>> 20) & 0xff;
	const length = u16(c, at + 4);
	let next = c.b[at + 6];
	const hops = c.b[at + 7];
	const src = ip6At(c, at + 8);
	const dst = ip6At(c, at + 24);

	let stop = end;
	let whole = true;
	if (length === 0 && at + 40 < end) {
		// Left for the network card to fill in, or a jumbogram: the payload runs to the end.
		whole = false;
	} else if (at + 40 + length < end) {
		stop = at + 40 + length;
		if (!c.quoted) c.trailers.push([stop, end]);
	} else if (at + 40 + length > end) {
		whole = false;
		if (!c.quoted) c.issues.push({ kind: 'warn', text: `The IPv6 packet is ${40 + length} bytes long but only ${end - at} of them are in the capture. The capture was probably limited to the start of each packet.` });
	}

	layer(c, 'IPv6', at, at + 40, [
		{ name: 'Version', value: '6' },
		{ name: 'DSCP', value: named(tc >> 2, DSCP[tc >> 2]), note: ECN[tc & 3] ? `ECN: ${ECN[tc & 3]}` : undefined },
		{ name: 'Flow label', value: `0x${hex(word & 0xfffff, 5)}` },
		{ name: 'Payload length', value: `${length} bytes`, note: length === 0 && at + 40 < end ? 'Zero: left for the network card to fill in (segmentation offload), or a jumbogram' : undefined },
		{ name: 'Next header', value: named(next, PROTO.get(next)) },
		{ name: 'Hop limit', value: String(hops), note: hops === 255 && next === 58 ? 'Neighbor discovery must arrive with 255, which proves it came from the same link' : undefined },
		ipField('Source', src),
		ipField('Destination', dst),
	]);
	c.path.push('IPv6');
	c.flow = `${src} → ${dst}`;

	// Extension headers sit between the IPv6 header and the payload.
	let p = at + 40;
	let fragmented = false;
	while ([0, 43, 44, 51, 60].includes(next)) {
		const name = PROTO.get(next) ?? 'AH';
		if (cut(c, name, p, stop, 8)) return;
		const size = next === 44 ? 8 : next === 51 ? (c.b[p + 1] + 2) * 4 : (c.b[p + 1] + 1) * 8;
		if (cut(c, name, p, stop, size)) return;
		const fields: Field[] = [
			{ name: 'Next header', value: named(c.b[p], PROTO.get(c.b[p])) },
			{ name: 'Length', value: `${size} bytes` },
		];
		// Until the last segment, the destination in the header is not the one the checksum covers (RFC 8200, 8.1).
		if (next === 43 && c.b[p + 3] > 0) whole = false;
		if (next === 43) fields.push({ name: 'Routing type', value: named(c.b[p + 2], c.b[p + 2] === 4 ? 'segment routing' : undefined) }, { name: 'Segments left', value: String(c.b[p + 3]) });
		if (next === 44) {
			const offset = (u16(c, p + 2) >> 3) * 8;
			const more = !!(u16(c, p + 2) & 1);
			fields.push({ name: 'Fragment offset', value: String(offset) }, { name: 'More fragments', value: more ? 'Yes' : 'No' }, { name: 'Identification', value: `0x${hex(u32(c, p + 4), 8)}` });
			fragmented = true;
			if (offset > 0) {
				layer(c, name, p, p + size, fields);
				c.info = `${PROTO.get(c.b[p]) ?? 'IPv6'} fragment, offset ${offset}`;
				if (!c.quoted) c.issues.push({ kind: '', text: `This is a later fragment of a larger packet (offset ${offset}), so there is no transport header here.` });
				return data(c, 'Fragment data', p + size, stop);
			}
		}
		layer(c, name, p, p + size, fields);
		next = c.b[p];
		p += size;
	}
	c.info = PROTO.get(next) ?? `IP protocol ${next}`;
	transport(c, next, p, stop, { sum: sum16(c.b, at + 8, at + 40), whole: whole && !fragmented && !c.quoted });
}

function transport(c: Ctx, proto: number, at: number, end: number, pseudo: Pseudo) {
	switch (proto) {
		case 6:
			return tcp(c, at, end, pseudo);
		case 17:
			return udp(c, at, end, pseudo);
		case 1:
			return icmp(c, at, end, pseudo);
		case 58:
			return icmp6(c, at, end, pseudo);
		case 47:
			return gre(c, at, end);
		case 50:
			return esp(c, at, end);
		case 4:
			return ipv4(c, at, end);
		case 41:
			return ipv6(c, at, end);
		case 59:
			return;
		default:
			if (PROTO.has(proto)) c.path.push(PROTO.get(proto)!);
			return data(c, PROTO.get(proto) ?? `IP protocol ${proto}`, at, end);
	}
}

/* ---------- Transport ---------- */

const TCP_FLAGS = ['FIN', 'SYN', 'RST', 'PSH', 'ACK', 'URG', 'ECE', 'CWR'];

function tcp(c: Ctx, at: number, end: number, pseudo: Pseudo) {
	if (cut(c, 'TCP', at, end, 20)) return;
	const sport = u16(c, at);
	const dport = u16(c, at + 2);
	const seq = u32(c, at + 4);
	const ack = u32(c, at + 8);
	const header = Math.max(20, (c.b[at + 12] >> 4) * 4);
	const bits = c.b[at + 13];
	const flags = TCP_FLAGS.filter((_, bit) => bits & (1 << bit));
	const window = u16(c, at + 14);
	const has = (flag: string) => flags.includes(flag);
	const meaning = has('RST')
		? 'Resets the connection: the sender refused it or gave up on it'
		: has('SYN')
			? has('ACK')
				? 'Accepts a new connection (second step of the handshake)'
				: 'Asks to open a connection (first step of the handshake)'
			: has('FIN')
				? 'The sender has finished sending'
				: undefined;

	const fields: Field[] = [
		{ name: 'Source port', value: portText(sport, 'TCP') },
		{ name: 'Destination port', value: portText(dport, 'TCP') },
		{ name: 'Sequence number', value: String(seq) },
		{ name: 'Acknowledgment', value: String(ack), note: has('ACK') ? undefined : 'Not in use: ACK is not set' },
		{ name: 'Header length', value: `${header} bytes`, note: header > 20 ? `Includes ${header - 20} bytes of options` : undefined },
		{ name: 'Flags', value: flags.join(', ') || 'None', note: meaning },
		{ name: 'Window', value: String(window), note: has('SYN') ? undefined : 'Before scaling: the scale factor is agreed in the handshake' },
		checksum(c, 'TCP', u16(c, at + 16), pseudo.whole ? pseudo.sum + 6 + (end - at) + sum16(c.b, at, end) : null),
	];
	if (has('URG')) fields.push({ name: 'Urgent pointer', value: String(u16(c, at + 18)) });

	const stop = Math.min(at + header, end);
	for (let p = at + 20; p < stop; ) {
		const kind = c.b[p];
		if (kind === 0) break;
		if (kind === 1) {
			p++;
			continue;
		}
		const length = c.b[p + 1];
		if (length < 2 || p + length > stop) break;
		if (kind === 2 && length === 4) fields.push({ name: 'Option: MSS', value: `${u16(c, p + 2)} bytes`, note: 'Largest segment this side will accept' });
		else if (kind === 3 && length === 3) fields.push({ name: 'Option: window scale', value: String(c.b[p + 2]), note: `Its window values are multiplied by ${2 ** Math.min(c.b[p + 2], 14)}` });
		else if (kind === 4) fields.push({ name: 'Option: SACK permitted', value: 'Yes' });
		else if (kind === 5) {
			const blocks = [];
			for (let q = p + 2; q + 8 <= p + length; q += 8) blocks.push(`${u32(c, q)}–${u32(c, q + 4)}`);
			fields.push({ name: 'Option: SACK', value: blocks.join(', '), note: 'Data received beyond a gap: something before it was lost' });
		} else if (kind === 8 && length === 10) fields.push({ name: 'Option: timestamps', value: `${u32(c, p + 2)}, echo ${u32(c, p + 6)}` });
		else {
			const names: Record<number, string> = { 19: 'MD5 signature', 29: 'authentication (TCP-AO)', 30: 'Multipath TCP', 34: 'fast open' };
			fields.push({ name: `Option: ${names[kind] ?? kind}`, value: hexOf(c, p + 2, p + length) || 'Present' });
		}
		p += length;
	}

	layer(c, 'TCP', at, stop, fields);
	c.path.push('TCP');
	const length = end - stop;
	c.info = `${sport} → ${dport} [${flags.join(', ')}] seq ${seq}${has('ACK') ? ` ack ${ack}` : ''} win ${window} len ${length}`;
	if (length <= 0) return;
	// A TLS record: content type 20 to 23, then version 3.x.
	if (length >= 5 && c.b[stop] >= 20 && c.b[stop] <= 23 && c.b[stop + 1] === 3 && c.b[stop + 2] <= 4) return tls(c, stop, end);
	const app = service(sport, dport, 'TCP');
	data(c, app ? `${app} data` : 'TCP payload', stop, end);
}

const TLS_ALERTS: Record<number, string> = {
	0: 'close notify',
	10: 'unexpected message',
	20: 'bad record MAC',
	40: 'handshake failure',
	42: 'bad certificate',
	43: 'unsupported certificate',
	44: 'certificate revoked',
	45: 'certificate expired',
	46: 'certificate unknown',
	48: 'unknown CA',
	49: 'access denied',
	70: 'protocol version',
	71: 'insufficient security',
	80: 'internal error',
	112: 'unrecognized name',
	116: 'certificate required',
	120: 'no application protocol',
};

function tls(c: Ctx, at: number, end: number) {
	const type = c.b[at];
	const length = u16(c, at + 3);
	const kind = ['Change cipher spec', 'Alert', 'Handshake', 'Application data'][type - 20];
	const versions: Record<number, string> = { 0: 'SSL 3.0', 1: 'TLS 1.0', 2: 'TLS 1.1', 3: 'TLS 1.2', 4: 'TLS 1.3' };
	const fields: Field[] = [
		{ name: 'Record type', value: named(type, kind) },
		{ name: 'Record version', value: versions[c.b[at + 2]], note: c.b[at + 2] === 3 || c.b[at + 2] === 1 ? 'TLS 1.3 also writes this value here' : undefined },
		{ name: 'Record length', value: `${length} bytes` },
	];
	c.path.push('TLS');
	c.info = `TLS ${kind.toLowerCase()}`;
	if (type === 21 && length === 2 && at + 7 <= end) {
		const what = TLS_ALERTS[c.b[at + 6]] ?? `alert ${c.b[at + 6]}`;
		fields.push({ name: 'Alert', value: `${c.b[at + 5] === 2 ? 'Fatal' : 'Warning'}: ${what}` });
		c.info = `TLS alert: ${what}`;
	}
	if (type === 22 && at + 6 <= end) {
		const names: Record<number, string> = { 1: 'Client hello', 2: 'Server hello', 4: 'New session ticket', 11: 'Certificate', 12: 'Server key exchange', 13: 'Certificate request', 14: 'Server hello done', 16: 'Client key exchange' };
		// After the handshake is encrypted, this byte is no longer a message type.
		const name = names[c.b[at + 5]];
		if (name) {
			fields.push({ name: 'Handshake', value: name });
			c.info = `TLS ${name.toLowerCase()}`;
		}
		const host = c.b[at + 5] === 1 ? serverName(c, at + 9, end) : '';
		if (host) {
			fields.push({ name: 'Server name', value: host, note: 'The hostname the client asked for (SNI)' });
			c.info += ` for ${host}`;
		}
	}
	layer(c, 'TLS', at, end, fields);
}

// The server name extension of a client hello whose body starts at `at`.
function serverName(c: Ctx, at: number, end: number): string {
	let p = at + 34;
	p += 1 + c.b[p];
	p += 2 + u16(c, p);
	p += 1 + c.b[p];
	if (!(p + 2 <= end)) return '';
	const stop = Math.min(end, p + 2 + u16(c, p));
	p += 2;
	while (p + 4 <= stop) {
		const type = u16(c, p);
		const length = u16(c, p + 2);
		if (type === 0 && p + 9 + u16(c, p + 7) <= stop) return textAt(c, p + 9, p + 9 + u16(c, p + 7));
		p += 4 + length;
	}
	return '';
}

function udp(c: Ctx, at: number, end: number, pseudo: Pseudo) {
	if (cut(c, 'UDP', at, end, 8)) return;
	const sport = u16(c, at);
	const dport = u16(c, at + 2);
	const length = u16(c, at + 4);
	const stored = u16(c, at + 6);
	const stop = length >= 8 && at + length <= end ? at + length : end;
	layer(c, 'UDP', at, at + 8, [
		{ name: 'Source port', value: portText(sport, 'UDP') },
		{ name: 'Destination port', value: portText(dport, 'UDP') },
		{ name: 'Length', value: `${length} bytes`, note: `${Math.max(0, length - 8)} bytes of data` },
		stored === 0
			? { name: 'Checksum', value: '0x0000', note: 'Not used' }
			: checksum(c, 'UDP', stored, pseudo.whole && stop === at + length ? pseudo.sum + 17 + length + sum16(c.b, at, stop) : null),
	]);
	c.path.push('UDP');
	c.info = `${sport} → ${dport} len ${Math.max(0, length - 8)}`;
	const body = at + 8;
	const either = (port: number) => sport === port || dport === port;
	if (dport === 4789) return vxlan(c, body, stop);
	if (either(53) || either(5353)) return dns(c, body, stop);
	if (either(67) || either(68)) return dhcp(c, body, stop);
	if (either(4500) && stop - body >= 4) {
		if (u32(c, body) !== 0) return esp(c, body, stop);
		c.info = 'IKE over NAT traversal';
		return data(c, 'IKE', body, stop);
	}
	const app = service(sport, dport, 'UDP');
	if (app) c.info = `${app}, ${c.info}`;
	data(c, app ? `${app} data` : 'UDP payload', body, stop);
}

function vxlan(c: Ctx, at: number, end: number) {
	if (cut(c, 'VXLAN', at, end, 8)) return;
	const flags = c.b[at];
	const vni = u24(c, at + 4);
	const fields: Field[] = [{ name: 'Flags', value: `0x${hex(flags)}`, note: flags & 0x08 ? 'VNI is valid' : 'The VNI flag is not set' }];
	if (flags & 0x80) fields.push({ name: 'Group policy ID', value: String(u16(c, at + 2)), note: 'The security group tag, as carried by SD-Access' });
	fields.push({ name: 'VNI', value: String(vni) });
	layer(c, 'VXLAN', at, at + 8, fields);
	c.path.push(`VXLAN ${vni}`);
	ethernet(c, at + 8, end);
}

function gre(c: Ctx, at: number, end: number) {
	if (cut(c, 'GRE', at, end, 4)) return;
	const flags = u16(c, at);
	const type = u16(c, at + 2);
	// ERSPAN type I has no header of its own, and is told from type II by the missing sequence number.
	const mirrored = type === 0x88be && !(flags & 0x1000);
	const fields: Field[] = [{ name: 'Protocol', value: etherText(type), note: mirrored ? 'Type I: without a sequence number there is no ERSPAN header' : undefined }];
	let p = at + 4;
	if (flags & 0x8000) {
		fields.push({ name: 'Checksum', value: h16(u16(c, p)) });
		p += 4;
	}
	if (flags & 0x2000) {
		fields.push({ name: 'Key', value: String(u32(c, p)), note: 'Tunnel key' });
		p += 4;
	}
	if (flags & 0x1000) {
		fields.push({ name: 'Sequence number', value: String(u32(c, p)) });
		p += 4;
	}
	if (cut(c, 'GRE', at, end, p - at)) return;
	layer(c, 'GRE', at, p, fields);
	c.path.push('GRE');
	if (mirrored) {
		c.path.push('ERSPAN');
		return ethernet(c, p, end);
	}
	byEtherType(c, type, p, end);
}

// ERSPAN: a mirrored frame carried in GRE. Type I has no header (see gre), type II 8 bytes, type III
// 12 or 20.
function erspan(c: Ctx, at: number, end: number, type: 2 | 3) {
	const name = `ERSPAN type ${type === 2 ? 'II' : 'III'}`;
	if (cut(c, name, at, end, type === 2 ? 8 : 12)) return;
	const session = u16(c, at + 2) & 0x3ff;
	const fields: Field[] = [
		{ name: 'VLAN', value: String(u16(c, at) & 0xfff), note: 'VLAN of the mirrored frame' },
		{ name: 'Session ID', value: String(session) },
	];
	let size = 8;
	if (type === 2) fields.push({ name: 'Port index', value: String(u32(c, at + 4) & 0xfffff) });
	else {
		fields.push({ name: 'Timestamp', value: String(u32(c, at + 4)) }, { name: 'Security group tag', value: String(u16(c, at + 8)) });
		size = c.b[at + 11] & 1 ? 20 : 12;
		if (cut(c, name, at, end, size)) return;
	}
	layer(c, name, at, at + size, fields);
	c.path.push(`ERSPAN ${session}`);
	ethernet(c, at + size, end);
}

function esp(c: Ctx, at: number, end: number) {
	if (cut(c, 'ESP', at, end, 8)) return;
	const spi = `0x${hex(u32(c, at), 8)}`;
	layer(c, 'ESP', at, end, [
		{ name: 'SPI', value: spi, note: 'Identifies the IPsec security association' },
		{ name: 'Sequence number', value: String(u32(c, at + 4)) },
		{ name: 'Encrypted data', value: plural(end - at - 8, 'byte'), note: 'Cannot be decoded without the keys' },
	]);
	c.path.push('ESP');
	c.info = `ESP SPI ${spi} seq ${u32(c, at + 4)}`;
}

/* ---------- ICMP ---------- */

const ICMP: Record<number, string> = {
	0: 'Echo reply',
	3: 'Destination unreachable',
	5: 'Redirect',
	8: 'Echo request',
	9: 'Router advertisement',
	10: 'Router solicitation',
	11: 'Time exceeded',
	12: 'Parameter problem',
	13: 'Timestamp request',
	14: 'Timestamp reply',
};
const UNREACHABLE: Record<number, string> = {
	0: 'Network unreachable',
	1: 'Host unreachable',
	2: 'Protocol unreachable',
	3: 'Port unreachable',
	4: 'Fragmentation needed, but DF is set',
	5: 'Source route failed',
	6: 'Destination network unknown',
	7: 'Destination host unknown',
	9: 'Network administratively prohibited',
	10: 'Host administratively prohibited',
	13: 'Administratively prohibited (filtered)',
};

// The start of the packet an ICMP error is about, which the error quotes.
function quote(c: Ctx, at: number, end: number, decode: (c: Ctx, at: number, end: number) => void) {
	if (end <= at) return;
	const { flow, info } = c;
	const path = c.path.length;
	const first = c.layers.length;
	c.quoted++;
	decode(c, at, end);
	c.quoted--;
	for (const made of c.layers.slice(first)) made.name = `Original ${made.name}`;
	c.path.length = path;
	c.flow = flow;
	const about = c.layers[first]?.fields;
	const from = about?.find((f) => f.name === 'Source')?.value;
	const to = about?.find((f) => f.name === 'Destination')?.value;
	c.info = from && to ? `${info}, about ${from} → ${to}` : info;
}

function icmp(c: Ctx, at: number, end: number, pseudo: Pseudo) {
	if (cut(c, 'ICMP', at, end, 8)) return;
	const type = c.b[at];
	const code = c.b[at + 1];
	const name = ICMP[type] ?? `Type ${type}`;
	const reason = type === 3 ? UNREACHABLE[code] : type === 11 ? ['TTL reached zero in transit', 'Fragments did not all arrive in time'][code] : type === 5 ? ['for the network', 'for the host'][code] : undefined;
	const fields: Field[] = [
		{ name: 'Type', value: named(type, ICMP[type]) },
		{ name: 'Code', value: String(code), note: reason },
		checksum(c, 'ICMP', u16(c, at + 2), pseudo.whole ? sum16(c.b, at, end) : null),
	];
	c.path.push('ICMP');
	c.info = reason && type !== 5 ? `${name}: ${lowerFirst(reason)}` : name;
	const error = [3, 4, 5, 11, 12].includes(type);
	if (type === 0 || type === 8) {
		fields.push({ name: 'Identifier', value: String(u16(c, at + 4)) }, { name: 'Sequence number', value: String(u16(c, at + 6)) });
		c.info = `${name}, id ${u16(c, at + 4)}, seq ${u16(c, at + 6)}`;
	}
	if (type === 3 && code === 4) {
		const mtu = u16(c, at + 6);
		fields.push({ name: 'Next-hop MTU', value: `${mtu} bytes`, note: 'The largest packet the next link takes' });
		c.info += `, MTU ${mtu}`;
		c.issues.push({ kind: '', text: `A router could not forward a packet because it was larger than the next link’s MTU of ${mtu} bytes and had “do not fragment” set. The sender should now send smaller packets. If it never sees this message, large transfers stall.` });
	}
	if (type === 5) fields.push({ name: 'Use gateway', value: ip4At(c, at + 4), link: 'ip' });
	layer(c, 'ICMP', at, at + 8, fields);
	if (error) quote(c, at + 8, end, ipv4);
	else data(c, 'ICMP data', at + 8, end);
}

const ICMP6: Record<number, string> = {
	1: 'Destination unreachable',
	2: 'Packet too big',
	3: 'Time exceeded',
	4: 'Parameter problem',
	128: 'Echo request',
	129: 'Echo reply',
	130: 'Multicast listener query',
	131: 'Multicast listener report',
	132: 'Multicast listener done',
	133: 'Router solicitation',
	134: 'Router advertisement',
	135: 'Neighbor solicitation',
	136: 'Neighbor advertisement',
	137: 'Redirect',
	143: 'Multicast listener report (version 2)',
};

function icmp6(c: Ctx, at: number, end: number, pseudo: Pseudo) {
	if (cut(c, 'ICMPv6', at, end, 8)) return;
	const type = c.b[at];
	const code = c.b[at + 1];
	const name = ICMP6[type] ?? `Type ${type}`;
	const reason = type === 1 ? ['No route to destination', 'Administratively prohibited', 'Beyond scope of source address', 'Address unreachable', 'Port unreachable'][code] : undefined;
	const fields: Field[] = [
		{ name: 'Type', value: named(type, ICMP6[type]) },
		{ name: 'Code', value: String(code), note: reason },
		checksum(c, 'ICMPv6', u16(c, at + 2), pseudo.whole ? pseudo.sum + 58 + (end - at) + sum16(c.b, at, end) : null),
	];
	c.path.push('ICMPv6');
	c.info = reason ? `${name}: ${lowerFirst(reason)}` : name;
	let options = 0;
	if (type === 128 || type === 129) {
		fields.push({ name: 'Identifier', value: String(u16(c, at + 4)) }, { name: 'Sequence number', value: String(u16(c, at + 6)) });
		c.info = `${name}, id ${u16(c, at + 4)}, seq ${u16(c, at + 6)}`;
	} else if (type === 2) {
		const mtu = u32(c, at + 4);
		fields.push({ name: 'MTU', value: `${mtu} bytes`, note: 'The largest packet the next link takes' });
		c.info += `, MTU ${mtu}`;
		c.issues.push({ kind: '', text: `A router could not forward a packet because it was larger than the next link’s MTU of ${mtu} bytes. IPv6 routers never fragment, so the sender must send smaller packets. If it never sees this message, large transfers stall.` });
	} else if (type === 133) options = at + 8;
	else if (type === 134 && end - at >= 16) {
		fields.push(
			{ name: 'Hop limit', value: String(c.b[at + 4]) },
			{ name: 'Flags', value: [c.b[at + 5] & 0x80 && 'M', c.b[at + 5] & 0x40 && 'O'].filter(Boolean).join(', ') || 'None', note: 'M: addresses from DHCPv6. O: other settings from DHCPv6' },
			{ name: 'Router lifetime', value: `${u16(c, at + 6)} s`, note: u16(c, at + 6) === 0 ? 'Zero: not a default router' : undefined },
		);
		options = at + 16;
	} else if ((type === 135 || type === 136) && end - at >= 24) {
		const target = ip6At(c, at + 8);
		if (type === 136) fields.push({ name: 'Flags', value: [c.b[at + 4] & 0x80 && 'router', c.b[at + 4] & 0x40 && 'solicited', c.b[at + 4] & 0x20 && 'override'].filter(Boolean).join(', ') || 'None' });
		fields.push({ name: 'Target', value: target, link: 'ip' });
		c.info = type === 135 ? `Neighbor solicitation: who has ${target}?` : `Neighbor advertisement: ${target}`;
		options = at + 24;
	}
	// Neighbor discovery options: type, length in units of 8 bytes, value.
	for (let p = options; options && p + 8 <= end; ) {
		const size = c.b[p + 1] * 8;
		if (!size || p + size > end) break;
		if (c.b[p] === 1 || c.b[p] === 2) {
			const mac = macAt(c, p + 2);
			fields.push(macField(c.b[p] === 1 ? 'Source link-layer address' : 'Target link-layer address', mac));
			if (type === 136) c.info += ` is at ${formatMac(mac, 'colon')}`;
		} else if (c.b[p] === 3 && size >= 32) {
			fields.push({ name: 'Prefix', value: `${ip6At(c, p + 16)}/${c.b[p + 2]}`, note: [c.b[p + 3] & 0x80 && 'on-link', c.b[p + 3] & 0x40 && 'used for SLAAC', `valid ${lifetime(u32(c, p + 4))}`].filter(Boolean).join(', ') });
		} else if (c.b[p] === 5) fields.push({ name: 'MTU', value: `${u32(c, p + 4)} bytes` });
		else if (c.b[p] === 25) {
			const servers = [];
			for (let q = p + 8; q + 16 <= p + size; q += 16) servers.push(ip6At(c, q));
			fields.push({ name: 'DNS servers', value: servers.join(', ') });
		}
		p += size;
	}
	const error = type >= 1 && type <= 4;
	layer(c, 'ICMPv6', at, error ? at + 8 : options ? end : at + 8, fields);
	if (error) quote(c, at + 8, end, ipv6);
	else if (!options) data(c, 'ICMPv6 data', at + 8, end);
}

/* ---------- Applications worth reading in a capture ---------- */

const RR: Record<number, string> = { 1: 'A', 2: 'NS', 5: 'CNAME', 6: 'SOA', 12: 'PTR', 15: 'MX', 16: 'TXT', 28: 'AAAA', 33: 'SRV', 43: 'DS', 48: 'DNSKEY', 64: 'SVCB', 65: 'HTTPS', 255: 'ANY' };
const RCODE: Record<number, string> = { 0: 'No error', 1: 'Format error', 2: 'Server failure', 3: 'No such name (NXDOMAIN)', 4: 'Not implemented', 5: 'Refused' };

function dns(c: Ctx, at: number, end: number) {
	if (cut(c, 'DNS', at, end, 12)) return;
	const flags = u16(c, at + 2);
	const response = !!(flags & 0x8000);
	const rcode = flags & 15;
	const answers = u16(c, at + 6);
	const set = [flags & 0x0400 && 'authoritative', flags & 0x0200 && 'truncated', flags & 0x0100 && 'recursion desired', flags & 0x0080 && 'recursion available'].filter(Boolean);
	const fields: Field[] = [
		{ name: 'Transaction ID', value: h16(u16(c, at)), note: 'Matches a reply to its query' },
		{ name: 'Message', value: response ? 'Response' : 'Query', note: set.join(', ') || undefined },
	];
	if (response) fields.push({ name: 'Result', value: RCODE[rcode] ?? `Code ${rcode}`, flag: rcode === 2 || rcode === 3 || rcode === 5 ? 'warn' : undefined });

	// The first question: labels of up to 63 bytes, ended by a zero.
	let question = '';
	let p = at + 12;
	const labels: string[] = [];
	while (u16(c, at + 4) > 0 && p < end && c.b[p] > 0 && c.b[p] < 64 && p + 1 + c.b[p] <= end) {
		labels.push(textAt(c, p + 1, p + 1 + c.b[p]));
		p += 1 + c.b[p];
	}
	if (u16(c, at + 4) > 0 && c.b[p] === 0 && p + 5 <= end) {
		const type = u16(c, p + 1);
		question = `${RR[type] ?? `type ${type}`} ${labels.join('.') || '.'}`;
		fields.push({ name: 'Question', value: question });
	}
	if (response) fields.push({ name: 'Answers', value: String(answers) });
	if (flags & 0x0200) c.issues.push({ kind: '', text: 'This DNS reply is truncated: it did not fit in one UDP packet, so the client should ask again over TCP.' });
	c.path.push('DNS');
	c.info = response ? `DNS response${question ? ` to ${question}` : ''}: ${rcode ? lowerFirst(RCODE[rcode] ?? `code ${rcode}`) : plural(answers, 'answer')}` : `DNS query${question ? ` ${question}` : ''}`;
	layer(c, 'DNS', at, end, fields);
}

// A lifetime in seconds, where all ones means it never runs out: an RA prefix's valid lifetime
// (RFC 4861, 4.6.2) and a DHCP lease (RFC 2131, 3.3).
const lifetime = (seconds: number) => (seconds === 0xffffffff ? 'infinite' : duration(seconds));

const DHCP_TYPES = ['', 'Discover', 'Offer', 'Request', 'Decline', 'ACK', 'NAK', 'Release', 'Inform'];

function dhcp(c: Ctx, at: number, end: number) {
	if (end - at < 240 || u32(c, at + 236) !== 0x63825363) return data(c, 'DHCP or BOOTP', at, end);
	const client = macAt(c, at + 28);
	const address = (name: string, from: number, note: string): Field[] => (u32(c, from) ? [{ name, value: ip4At(c, from), note, link: 'ip' }] : []);
	const list = (from: number, length: number) => Array.from({ length: Math.floor(length / 4) }, (_, i) => ip4At(c, from + 4 * i)).join(', ');
	const fields: Field[] = [];
	const options: Field[] = [];
	let type = '';
	for (let p = at + 240; p < end; ) {
		const code = c.b[p];
		if (code === 255) break;
		if (code === 0) {
			p++;
			continue;
		}
		const length = c.b[p + 1];
		const from = p + 2;
		if (from + length > end) break;
		if (code === 53) type = DHCP_TYPES[c.b[from]] ?? `Type ${c.b[from]}`;
		else if (code === 1) options.push({ name: 'Subnet mask', value: ip4At(c, from) });
		else if (code === 3) options.push({ name: 'Router', value: list(from, length) });
		else if (code === 6) options.push({ name: 'DNS servers', value: list(from, length) });
		else if (code === 12) options.push({ name: 'Hostname', value: textAt(c, from, from + length) });
		else if (code === 15) options.push({ name: 'Domain name', value: textAt(c, from, from + length) });
		else if (code === 50) options.push({ name: 'Requested address', value: ip4At(c, from), link: 'ip' });
		else if (code === 51) options.push({ name: 'Lease time', value: lifetime(u32(c, from)) });
		else if (code === 54) options.push({ name: 'Server identifier', value: ip4At(c, from), link: 'ip' });
		else if (code === 60) options.push({ name: 'Vendor class', value: textAt(c, from, from + length) });
		else if (code === 82) options.push({ name: 'Relay agent information', value: hexOf(c, from, from + length), note: 'Option 82, added by the relay or switch' });
		p = from + length;
	}
	fields.push(
		{ name: 'Message', value: type || (c.b[at] === 1 ? 'Request' : 'Reply'), note: c.b[at] === 1 ? 'From the client' : 'From the server' },
		{ name: 'Transaction ID', value: `0x${hex(u32(c, at + 4), 8)}`, note: 'The same through one exchange' },
		{ name: 'Broadcast flag', value: u16(c, at + 10) & 0x8000 ? 'Set' : 'Not set', note: u16(c, at + 10) & 0x8000 ? 'The client wants the reply sent as a broadcast' : undefined },
		macField('Client MAC', client),
		...address('Client address', at + 12, 'An address the client already uses'),
		...address('Offered address', at + 16, 'The address given to the client'),
		...address('Next server', at + 20, 'For network boot'),
		...address('Relay agent', at + 24, 'The relay that forwarded this, which also picks the scope'),
		...options,
	);
	c.path.push('DHCP');
	c.info = `DHCP ${type || 'message'} for ${formatMac(client, 'colon')}`;
	layer(c, 'DHCP', at, end, fields);
}

/* ---------- A whole packet ---------- */

// Whether a dump starts at the Ethernet header or, as tcpdump -x prints it, at the IP header.
function startsAtIp(b: Uint8Array): boolean {
	const version = b[0] >> 4;
	const header = (b[0] & 15) * 4;
	const type = (b[12] << 8) | b[13];
	if (version === 4) return header >= 20 && header <= b.length && fold(sum16(b, 0, header)) === 0xffff;
	if (version === 6) return b.length >= 40 && 40 + ((b[4] << 8) | b[5]) === b.length && !ETHER.has(type) && type > 1500;
	return false;
}

export function decodePacket(bytes: Uint8Array, start: Begin = 'auto'): Packet {
	const c: Ctx = { b: bytes, layers: [], path: [], flow: '', info: '', issues: [], quoted: 0, trailers: [] };
	const end = bytes.length;
	if (typeof start === 'number') {
		byEtherType(c, start, 0, end);
	} else if (start === 'ip' || (start === 'auto' && startsAtIp(bytes))) {
		if (bytes[0] >> 4 === 6) ipv6(c, 0, end);
		else ipv4(c, 0, end);
	} else {
		ethernet(c, 0, end);
	}
	for (const [from, to] of c.trailers.sort((a, b) => a[0] - b[0])) {
		const length = to - from;
		const note = length === 4 ? 'Probably the frame check sequence (FCS)' : end === 60 || end === 64 ? 'Padding up to the smallest Ethernet frame' : 'Padding, perhaps with the frame check sequence';
		layer(c, 'Trailer', from, to, [{ name: 'Length', value: plural(length, 'byte'), note }]);
	}
	return { bytes, layers: c.layers, path: c.path, flow: c.flow, info: c.info, issues: c.issues };
}
