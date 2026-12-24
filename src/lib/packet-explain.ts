// The packet decoder's "Explain" view: how the layers of one decoded packet fit together. It
// works from what `decodePacket` returns and the bytes, and states only what those show:
// - envelopes: each layer, how deep it is nested, and the bytes it carries;
// - links: the field that says what comes next, what each length and checksum covers, fields
//   that repeat or follow from one another, and what a tunnel adds around the packet inside.
// Where a sentence is about what a protocol recommends rather than what this packet shows, it
// names the RFC. Fields are found at their fixed offsets in each header; the field names match
// the decoder's, so the page can point at the row as well as the bytes.

import { formatMac } from './mac';
import type { Layer, Packet } from './packet';

export interface Span {
	start: number;
	// End exclusive.
	end: number;
}

export type LinkKind = 'next' | 'length' | 'checksum' | 'related' | 'tunnel';

export interface Link {
	kind: LinkKind;
	// The layer the link starts from, and its fields as the decoder names them.
	layer: number;
	fields: string[];
	from: Span;
	// The bytes it points to or covers, in packet order.
	to: Span[];
	// The layer it points to, when it points to one.
	target?: number;
	text: string;
	flag?: 'warn';
	// For a length: how many of the bytes it counts are not in the capture.
	beyond?: number;
}

export type Role = 'outer' | 'inner' | 'quoted' | '';

export interface Envelope {
	layer: number;
	// The layer's name without "Original", which the role says instead.
	name: string;
	// How many layers carry this one.
	depth: number;
	// 0 outside any tunnel, one more inside each tunnel.
	level: number;
	role: Role;
	header: Span;
	// What the layer carries, up to where its length says it ends, or null for a layer that
	// carries nothing decoded after it.
	payload: Span | null;
	// The layer's length says it runs past the end of the capture.
	cut: boolean;
	summary: string;
}

export interface Explanation {
	envelopes: Envelope[];
	links: Link[];
}

/* ---------- Names ---------- */

const IP = new Set(['IPv4', 'IPv6']);
const EXTENSIONS = new Set(['IPv6 hop-by-hop options', 'IPv6 routing header', 'IPv6 fragment header', 'IPv6 destination options', 'AH']);
const TUNNELS = new Set(['VXLAN', 'GRE', 'ERSPAN type II', 'ERSPAN type III']);
// Layers whose bytes are a header followed by another layer.
const CARRIERS = new Set([
	'Ethernet',
	'802.1Q tag',
	'QinQ outer tag',
	'Cisco TrustSec',
	'MPLS',
	'LLC',
	'LLC and SNAP',
	'IPv4',
	'IPv6',
	...EXTENSIONS,
	'TCP',
	'UDP',
	'ICMP',
	'ICMPv6',
	...TUNNELS,
]);

const NOUN: Record<string, string> = {
	Ethernet: 'an Ethernet frame',
	'802.1Q tag': 'an 802.1Q VLAN tag',
	'QinQ outer tag': 'an outer VLAN tag (QinQ)',
	'Cisco TrustSec': 'a Cisco TrustSec header',
	MPLS: 'an MPLS label stack',
	LLC: 'an LLC header',
	'LLC and SNAP': 'an LLC and SNAP header',
	IPv4: 'an IPv4 packet',
	IPv6: 'an IPv6 packet',
	ARP: 'an ARP message',
	TCP: 'a TCP segment',
	UDP: 'a UDP datagram',
	ICMP: 'an ICMP message',
	ICMPv6: 'an ICMPv6 message',
	GRE: 'a GRE header',
	VXLAN: 'a VXLAN header',
	'ERSPAN type II': 'an ERSPAN header',
	'ERSPAN type III': 'an ERSPAN header',
	ESP: 'ESP, encrypted IPsec,',
	IKE: 'IKE',
	DNS: 'a DNS message',
	DHCP: 'a DHCP message',
	'DHCP or BOOTP': 'a DHCP or BOOTP message',
	LLDP: 'an LLDP message',
	LACP: 'an LACP message',
	CDP: 'a CDP message',
	'Spanning tree': 'a spanning tree BPDU',
	'IPv6 hop-by-hop options': 'a hop-by-hop options header',
	'IPv6 routing header': 'a routing header',
	'IPv6 fragment header': 'a fragment header',
	'IPv6 destination options': 'a destination options header',
	AH: 'an authentication header',
};

// A layer the decoder named after a protocol it does not decode further, such as OSPF, rather
// than "TCP payload" or "Fragment data".
const named = (name: string) => (/data|payload|^Not an|^Trailer$/i.test(name) ? undefined : name);

const baseName = (layer: Layer) => layer.name.replace(/^Original /, '');
const isQuoted = (layer: Layer) => layer.name.startsWith('Original ');
// A header the capture cut short: the decoder gives it only a "Captured" field.
const isCut = (layer: Layer) => layer.fields.length === 1 && layer.fields[0].name === 'Captured';
const fieldValue = (layer: Layer, name: string) => layer.fields.find((f) => f.name === name)?.value;
const hex = (n: number, width: number) => `0x${n.toString(16).padStart(width, '0')}`;

// "a, b and c"
function list(items: string[]): string {
	return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/* ---------- Envelopes ---------- */

interface Built extends Envelope {
	parent: number | null;
	child: number | null;
	// Where the length says the payload ends, which may be past the capture.
	declared: number | null;
}

function envelopes(packet: Packet): Built[] {
	const { bytes: b, layers } = packet;
	const u16 = (at: number) => (b[at] << 8) | b[at + 1];
	const built: Built[] = [];
	const open: number[] = [];
	for (let i = 0; i < layers.length; i++) {
		const layer = layers[i];
		while (open.length && layer.start >= built[open.at(-1)!].payload!.end) open.pop();
		const parent = open.length ? open.at(-1)! : null;
		const limit = parent === null ? b.length : built[parent].payload!.end;
		const name = baseName(layer);
		const quoted = isQuoted(layer);
		const up = parent === null ? null : built[parent];
		// A tunnel header, or an IP packet straight inside another, starts a new level. GRE
		// carrying ERSPAN is one tunnel: the level starts after the ERSPAN header.
		const level = up === null ? 0 : up.level + ((TUNNELS.has(up.name) && !(up.name === 'GRE' && name.startsWith('ERSPAN'))) || (IP.has(name) && (IP.has(up.name) || EXTENSIONS.has(up.name)) && !quoted && up.role !== 'quoted') ? 1 : 0);
		const next = layers[i + 1];
		const child = CARRIERS.has(name) && !isCut(layer) && next && next.name !== 'Trailer' && next.start === layer.end && next.start < limit ? i + 1 : null;

		let declared: number | null = null;
		const s = layer.start;
		if (child !== null) {
			if (name === 'IPv4' && u16(s + 2) >= layer.end - s) declared = s + u16(s + 2);
			else if (name === 'IPv6' && u16(s + 4) > 0) declared = s + 40 + u16(s + 4);
			else if (name === 'UDP' && u16(s + 4) >= 8) declared = s + u16(s + 4);
			else if (name === 'Ethernet' && u16(s + 12) <= 1500) declared = s + 14 + u16(s + 12);
		}
		const end = declared === null ? limit : Math.min(declared, limit);
		built.push({
			layer: i,
			name,
			depth: open.length,
			level,
			role: quoted ? 'quoted' : '',
			header: { start: layer.start, end: layer.end },
			payload: child === null ? null : { start: layer.end, end },
			cut: declared !== null && declared > limit,
			summary: summary(layer, name),
			parent,
			child,
			declared,
		});
		if (child !== null) open.push(i);
	}
	const deepest = Math.max(0, ...built.filter((e) => e.role !== 'quoted').map((e) => e.level));
	for (const e of built) {
		if (e.role === 'quoted' || deepest === 0) continue;
		e.role = e.level === deepest ? 'inner' : 'outer';
	}
	return built;
}

// Each layer's role (outer, inner, quoted, or none outside a tunnel), by layer index, for the
// packet filter, so it names a layer as Explain does.
export const layerRoles = (packet: Packet): Role[] => envelopes(packet).map((e) => e.role);

function summary(layer: Layer, name: string): string {
	const get = (field: string) => fieldValue(layer, field);
	if (get('Source') && get('Destination')) return `${get('Source')} → ${get('Destination')}`;
	if (get('Source port') && get('Destination port')) return `${get('Source port')} → ${get('Destination port')}`;
	if (name === 'VXLAN') return `VNI ${get('VNI')}`;
	if (name === '802.1Q tag' || name === 'QinQ outer tag') return `VLAN ${get('VLAN')}`;
	if (name === 'ICMP' || name === 'ICMPv6') return get('Type') ?? '';
	if (name === 'ARP') return get('Operation') ?? '';
	if (name === 'MPLS') return layer.fields.map((f) => f.value).join(', ');
	return '';
}

/* ---------- Links ---------- */

class Builder {
	readonly links: Link[] = [];
	readonly b: Uint8Array;
	constructor(
		readonly packet: Packet,
		readonly env: Built[],
	) {
		this.b = packet.bytes;
	}

	u8 = (at: number) => this.b[at];
	u16 = (at: number) => (this.b[at] << 8) | this.b[at + 1];
	mac = (at: number) => formatMac(Array.from(this.b.subarray(at, at + 6), (x) => x.toString(16).padStart(2, '0')).join(''), 'colon');
	ip4 = (at: number) => this.b.subarray(at, at + 4).join('.');
	same = (a: number, b: number, length: number) => this.b.subarray(a, a + length).every((x, i) => x === this.b[b + i]);

	layer = (i: number) => this.packet.layers[i];
	add(link: Link) {
		this.links.push(link);
	}

	// The nearest layer around `i` with one of these names.
	up(i: number, names: Set<string> | string): number | null {
		const want = (name: string) => (typeof names === 'string' ? name === names : names.has(name));
		for (let p = this.env[i].parent; p !== null; p = this.env[p].parent) if (want(this.env[p].name)) return p;
		return null;
	}

	// The IP addresses of an IP layer: source and destination side by side.
	addresses(i: number): { source: Span; destination: Span; both: Span } {
		const s = this.layer(i).start;
		const [at, size] = this.env[i].name === 'IPv4' ? [s + 12, 4] : [s + 8, 16];
		return { source: { start: at, end: at + size }, destination: { start: at + size, end: at + 2 * size }, both: { start: at, end: at + 2 * size } };
	}

	// What a span holds, layer by layer: "the IPv4 header (20), UDP header (8) and inner frame (98)".
	// With `whole`, the layers of an inner packet are named one by one rather than summed.
	parts(first: number, span: Span, whole = false): string {
		const out: string[] = [];
		const base = this.env[first];
		let at = span.start;
		for (let k = first; k < this.env.length && at < span.end; k++) {
			const e = this.env[k];
			const layer = this.layer(k);
			if (layer.start < at) continue;
			if (layer.start >= span.end || layer.name === 'Trailer') break;
			if (layer.start > at) {
				out.push(`other bytes (${layer.start - at})`);
				at = layer.start;
			}
			if (!whole && k !== first && (e.level > base.level || (e.role === 'quoted' && base.role !== 'quoted'))) {
				const what = e.role === 'quoted' && base.role !== 'quoted' ? 'quoted packet' : e.name === 'Ethernet' ? 'inner frame' : 'inner packet';
				out.push(`${what} (${span.end - at})`);
				at = span.end;
				break;
			}
			const size = Math.min(layer.end, span.end) - at;
			const inner = whole && e.level > base.level ? 'inner ' : '';
			const header = e.payload !== null || (CARRIERS.has(e.name) && e.name !== 'ICMP' && e.name !== 'ICMPv6');
			const name = e.name === 'Spanning tree' ? 'spanning tree BPDU' : /^[A-Z][a-z]/.test(e.name) && e.name !== 'Ethernet' ? e.name[0].toLowerCase() + e.name.slice(1) : e.name;
			const label = header ? `${inner}${name} header` : `${inner}${name}`;
			out.push(`${label} (${size})`);
			at += size;
		}
		if (at < span.end) out.push(`bytes not decoded (${span.end - at})`);
		return `the ${list(out)}`;
	}

	nextLinks(i: number) {
		const e = this.env[i];
		const layer = this.layer(i);
		const s = layer.start;
		const child = e.child;
		if (child === null) return;
		const target = this.layer(child);
		const to = [{ start: target.start, end: target.end }];
		const noun = NOUN[this.env[child].name] ?? named(this.env[child].name);
		const link = (fields: string[], from: Span, text: string) => this.add({ kind: 'next', layer: i, fields, from, to, target: child, text });

		switch (e.name) {
			case 'Ethernet': {
				const type = this.u16(s + 12);
				if (type <= 1500) {
					return link(['Length'], { start: s + 12, end: s + 14 }, `This field holds ${type}. A value of 1500 or less is a length, not an EtherType (IEEE 802.3), so ${NOUN.LLC} comes next.`);
				}
				if (noun) link(['EtherType'], { start: s + 12, end: s + 14 }, `EtherType ${hex(type, 4)} says ${noun} comes next.`);
				return;
			}
			case '802.1Q tag':
			case 'QinQ outer tag':
				if (noun) link(['EtherType'], { start: s + 2, end: s + 4 }, `EtherType ${hex(this.u16(s + 2), 4)} after the tag says ${noun} comes next.`);
				return;
			case 'Cisco TrustSec':
				if (noun) link(['EtherType'], { start: s + 6, end: s + 8 }, `EtherType ${hex(this.u16(s + 6), 4)} says ${noun} comes next.`);
				return;
			case 'LLC and SNAP':
				if (noun) link(['Protocol'], { start: s + 3, end: s + 8 }, `Organization ${hex((this.u8(s + 3) << 16) | this.u16(s + 4), 6)} with protocol ${hex(this.u16(s + 6), 4)} says ${noun} comes next.`);
				return;
			case 'LLC':
				if (noun) link(['Destination SAP'], { start: s, end: s + 1 }, `Destination SAP ${hex(this.u8(s), 2)} says ${noun} comes next.`);
				return;
			case 'MPLS': {
				const labels = layer.fields.length;
				const version = this.u8(target.start) >> 4;
				if (!IP.has(this.env[child].name)) return;
				return link([`Label ${labels}`], { start: layer.end - 4, end: layer.end }, `The last label has the bottom-of-stack bit set. MPLS has no field that says what it carries, so the first four bits after the stack, ${version}, are read as the IP version: ${noun} comes next.`);
			}
			case 'IPv4': {
				if (target.name === 'Fragment data') {
					const offset = (this.u16(s + 6) & 0x1fff) * 8;
					return link(['Fragment offset'], { start: s + 6, end: s + 8 }, `Fragment offset ${offset}: this is a later piece of a larger packet. Only the first fragment carries the ${fieldValue(layer, 'Protocol')?.replace(/^\d+ \((.*)\)$/, '$1') ?? 'next'} header, so the rest is data.`);
				}
				if (noun) link(['Protocol'], { start: s + 9, end: s + 10 }, `Protocol ${this.u8(s + 9)} says ${noun} comes next.`);
				return;
			}
			case 'IPv6':
				if (noun) link(['Next header'], { start: s + 6, end: s + 7 }, `Next header ${this.u8(s + 6)} says ${noun} comes next.`);
				return;
			case 'UDP': {
				const sport = this.u16(s);
				const dport = this.u16(s + 2);
				const which = (port: number) => (dport === port ? (['Destination port', 'Destination'] as const) : (['Source port', 'Source'] as const));
				const port = (port: number, text: (word: string) => string) => {
					const [field, word] = which(port);
					const at = field === 'Source port' ? s : s + 2;
					link([field], { start: at, end: at + 2 }, text(word));
				};
				if (dport === 4789) {
					return port(4789, () => `Destination port 4789 is the port assigned to VXLAN (RFC 7348), so ${NOUN.VXLAN} comes next. Only the destination port counts: the source port varies from flow to flow.`);
				}
				for (const [n, what] of [
					[53, 'DNS'],
					[5353, 'multicast DNS'],
					[67, 'DHCP server'],
					[68, 'DHCP client'],
				] as const) {
					if ((dport === n || sport === n) && noun) return port(n, (word) => `${word} port ${n} is the ${what} port, so ${noun} comes next.`);
				}
				if ((dport === 4500 || sport === 4500) && noun) {
					return port(4500, (word) => `${word} port 4500 carries IPsec through NAT (RFC 3948). Its first four bytes are ${this.env[child].name === 'ESP' ? 'not zero, which makes it ESP' : 'zero, which makes it IKE'}.`);
				}
				return;
			}
			case 'TCP':
				if (this.env[child].name === 'TLS') {
					return this.add({
						kind: 'next',
						layer: child,
						fields: ['Record type', 'Record version'],
						from: { start: target.start, end: target.start + 3 },
						to,
						target: child,
						text: `TCP has no field that says what it carries. These bytes start like a TLS record (type ${this.u8(target.start)}, version 3.${this.u8(target.start + 2)}), so they are read as TLS, whatever the port.`,
					});
				}
				return;
			case 'ICMP':
			case 'ICMPv6':
				if (this.env[child].role === 'quoted' && e.role !== 'quoted') {
					return link(['Type'], { start: s, end: s + 1 }, `Type ${this.u8(s)} is an error message, so after its 8-byte header comes the start of the packet that caused it, as the router or host received it.`);
				}
				return;
			case 'GRE':
				if (noun) link(['Protocol'], { start: s + 2, end: s + 4 }, `Protocol ${hex(this.u16(s + 2), 4)}, an EtherType, says ${noun} comes next.`);
				return;
			case 'VXLAN':
				if (this.env[child].name === 'Ethernet') link([], { start: s, end: layer.end }, 'VXLAN always carries an Ethernet frame (RFC 7348), so the inner frame starts right after this 8-byte header.');
				return;
			case 'ERSPAN type II':
			case 'ERSPAN type III':
				if (this.env[child].name === 'Ethernet') link([], { start: s, end: layer.end }, 'ERSPAN carries the mirrored Ethernet frame, so it starts right after this header.');
				return;
			default:
				if (EXTENSIONS.has(e.name) && noun) link(['Next header'], { start: s, end: s + 1 }, `Next header ${this.u8(s)} says ${noun} comes next.`);
		}
	}

	lengthLinks(i: number) {
		const e = this.env[i];
		const layer = this.layer(i);
		const s = layer.start;
		if (e.role === 'quoted' || isCut(layer)) return;
		const captured = (declared: number) => {
			const parentEnd = e.parent === null ? this.b.length : this.env[e.parent].payload!.end;
			return Math.min(declared, parentEnd);
		};
		const beyond = (declared: number, end: number) => (declared > end ? { beyond: declared - end } : {});
		const after = (declared: number, end: number) => {
			const notes: string[] = [];
			if (declared > end) notes.push(`The capture holds only ${end - s} bytes of it.`);
			const trailer = this.packet.layers.findIndex((l) => l.name === 'Trailer' && l.start === declared);
			if (trailer >= 0 && e.depth === this.env[trailer].depth) {
				const n = this.packet.layers[trailer].end - declared;
				notes.push(`The ${n === 1 ? 'byte' : `${n} bytes`} after it are not part of it: padding or the frame check sequence.`);
			}
			return notes.length ? ` ${notes.join(' ')}` : '';
		};

		if (e.name === 'IPv4') {
			const header = (this.u8(s) & 15) * 4;
			this.add({
				kind: 'length',
				layer: i,
				fields: ['Header length'],
				from: { start: s, end: s + 1 },
				to: [{ start: s, end: s + header }],
				text: `Header length ${header} bytes, stored as ${header / 4}: the field counts 4-byte words. ${header > 20 ? `It includes ${header - 20} bytes of options.` : 'There are no options.'}`,
			});
			if (e.child === null) return;
			const total = this.u16(s + 2);
			const end = captured(s + total);
			this.add({
				kind: 'length',
				layer: i,
				fields: ['Total length'],
				from: { start: s + 2, end: s + 4 },
				to: [{ start: s, end }],
				...beyond(s + total, end),
				text: `Total length ${total} bytes counts the whole IPv4 packet, its own header included: ${this.parts(i, { start: s, end })}.${after(s + total, end)}`,
			});
		} else if (e.name === 'IPv6' && e.child !== null) {
			const length = this.u16(s + 4);
			if (length === 0) return;
			const end = captured(s + 40 + length);
			this.add({
				kind: 'length',
				layer: i,
				fields: ['Payload length'],
				from: { start: s + 4, end: s + 6 },
				to: [{ start: s + 40, end }],
				...beyond(s + 40 + length, end),
				text: `Payload length ${length} bytes counts only what follows the 40-byte IPv6 header: ${this.parts(e.child, { start: s + 40, end })}.${after(s + 40 + length, end)}`,
			});
		} else if (e.name === 'UDP') {
			const length = this.u16(s + 4);
			if (length < 8) return;
			const end = captured(s + length);
			const ip = e.parent === null ? null : this.env[e.parent];
			const payload = ip && IP.has(ip.name) && !ip.cut ? ip.payload!.end - s : null;
			const mismatch = payload !== null && payload !== length;
			this.add({
				kind: 'length',
				layer: i,
				fields: ['Length'],
				from: { start: s + 4, end: s + 6 },
				to: [{ start: s, end }],
				...beyond(s + length, end),
				text: `Length ${length} bytes counts the UDP header and its data: ${this.parts(i, { start: s, end })}.${mismatch ? ` It does not match the ${payload} bytes the ${ip!.name} header leaves for UDP.` : ''}${after(s + length, end)}`,
				flag: mismatch ? 'warn' : undefined,
			});
		} else if (e.name === 'TCP') {
			const header = (this.u8(s + 12) >> 4) * 4;
			if (header < 20) return;
			this.add({
				kind: 'length',
				layer: i,
				fields: ['Header length'],
				from: { start: s + 12, end: s + 13 },
				to: [{ start: s, end: Math.min(s + header, layer.end) }],
				text: `Header length ${header} bytes, stored as ${header / 4}: the field counts 4-byte words. ${header > 20 ? `It includes ${header - 20} bytes of options. ` : ''}TCP has no field for the length of its data: the data runs to the end of the IP packet.`,
			});
		} else if (e.name === 'Ethernet' && e.declared !== null) {
			const length = this.u16(s + 12);
			const end = captured(s + 14 + length);
			this.add({
				kind: 'length',
				layer: i,
				fields: ['Length'],
				from: { start: s + 12, end: s + 14 },
				to: [{ start: s + 14, end }],
				...beyond(s + 14 + length, end),
				text: `Length ${length} bytes counts what follows the Ethernet header: ${this.parts(e.child!, { start: s + 14, end })}.${after(s + 14 + length, end)}`,
			});
		} else if (e.name === 'TLS' && layer.end - s >= 5) {
			const length = this.u16(s + 3);
			const declared = s + 5 + length;
			const end = Math.min(declared, layer.end);
			this.add({
				kind: 'length',
				layer: i,
				fields: ['Record length'],
				from: { start: s + 3, end: s + 5 },
				to: [{ start: s + 5, end }],
				...beyond(declared, end),
				text: `Record length ${length} bytes counts what follows the 5-byte record header.${declared > layer.end ? ` This packet holds only ${end - s - 5} of them: the rest is in later TCP segments, or was not captured.` : ''}`,
			});
		}
	}

	checksumLinks(i: number) {
		// The checksum is computed with its own field taken as zero (RFC 791, 792, 768 with
		// 9293, 4443): the range it covers can hold the field itself.
		const OWN = 'Its own two bytes count as zero while it is computed.';
		const e = this.env[i];
		const layer = this.layer(i);
		const s = layer.start;
		if (e.role === 'quoted' || isCut(layer)) return;
		const field = layer.fields.find((f) => f.name === 'Checksum');
		if (!field) return;
		const status = () => {
			if (field.note === 'Correct') return ' It is correct.';
			const wrong = field.note?.match(/^Wrong: should be (\S+)$/);
			if (wrong) return ` It is wrong: it should be ${wrong[1]}.`;
			return ' It cannot be checked here: part of what it covers is not in this capture, or the packet is a fragment.';
		};
		const flag = field.flag === 'warn' ? ('warn' as const) : undefined;
		const parentEnd = e.parent === null ? this.b.length : this.env[e.parent].payload!.end;
		const ip = this.up(i, IP);
		const pseudo = ip === null ? [] : [this.addresses(ip).both];

		if (e.name === 'IPv4') {
			const header = (this.u8(s) & 15) * 4;
			this.add({
				kind: 'checksum',
				layer: i,
				fields: ['Checksum'],
				from: { start: s + 10, end: s + 12 },
				to: [{ start: s, end: s + header }],
				text: `The header checksum covers only the ${header}-byte IPv4 header, not the data. ${OWN} Each router lowers the time to live, so each one computes it again.${status()}`,
				flag,
			});
		} else if (e.name === 'UDP') {
			const end = Math.min(s + Math.max(8, this.u16(s + 4)), parentEnd);
			if (this.u16(s + 6) === 0) {
				const vxlan = e.child !== null && this.env[e.child].name === 'VXLAN';
				const v6 = ip !== null && this.env[ip].name === 'IPv6';
				this.add({
					kind: 'checksum',
					layer: i,
					fields: ['Checksum'],
					from: { start: s + 6, end: s + 8 },
					to: [],
					text: v6
						? 'Zero means the sender computed no checksum. Over IPv6 that is allowed only for tunnel traffic, under the conditions of RFC 6935 and RFC 6936.'
						: `Zero means the sender computed no checksum, which UDP over IPv4 allows.${vxlan ? ' RFC 7348 says VXLAN should send zero here; the inner packet has its own checksums.' : ''}`,
				});
				return;
			}
			this.add({
				kind: 'checksum',
				layer: i,
				fields: ['Checksum'],
				from: { start: s + 6, end: s + 8 },
				to: [...pseudo, { start: s, end }],
				text: `The checksum covers the UDP header and data, and also the IP source and destination addresses, the protocol and the length (the “pseudo-header”). ${OWN} So a device that rewrites an address, for NAT, must rewrite this checksum too.${status()}`,
				flag,
			});
		} else if (e.name === 'TCP') {
			this.add({
				kind: 'checksum',
				layer: i,
				fields: ['Checksum'],
				from: { start: s + 16, end: s + 18 },
				to: [...pseudo, { start: s, end: parentEnd }],
				text: `The checksum covers the TCP header and data, and also the IP source and destination addresses, the protocol and the length (the “pseudo-header”). ${OWN} So a device that rewrites an address, for NAT, must rewrite this checksum too.${status()}`,
				flag,
			});
		} else if (e.name === 'ICMP') {
			this.add({
				kind: 'checksum',
				layer: i,
				fields: ['Checksum'],
				from: { start: s + 2, end: s + 4 },
				to: [{ start: s, end: parentEnd }],
				text: `The checksum covers the ICMP message only, not the IP header. ${OWN}${status()}`,
				flag,
			});
		} else if (e.name === 'ICMPv6') {
			this.add({
				kind: 'checksum',
				layer: i,
				fields: ['Checksum'],
				from: { start: s + 2, end: s + 4 },
				to: [...pseudo, { start: s, end: parentEnd }],
				text: `The checksum covers the ICMPv6 message and, unlike ICMP for IPv4, the IPv6 source and destination addresses, the length and the next header (the “pseudo-header”). ${OWN}${status()}`,
				flag,
			});
		}
	}

	relatedLinks(i: number) {
		const e = this.env[i];
		const layer = this.layer(i);
		const s = layer.start;
		if (e.role === 'quoted' || isCut(layer)) return;
		const eth = this.up(i, 'Ethernet');
		const es = eth === null ? -1 : this.layer(eth).start;

		if (e.name === 'ARP' && eth !== null && layer.end - s >= 28 && this.u16(s) === 1 && this.u16(s + 2) === 0x0800) {
			const op = this.u16(s + 6);
			const sender = { start: s + 8, end: s + 14 };
			const target = { start: s + 18, end: s + 24 };
			this.add({
				kind: 'related',
				layer: i,
				fields: ['Sender MAC'],
				from: sender,
				to: [{ start: es + 6, end: es + 12 }],
				target: eth,
				text: this.same(s + 8, es + 6, 6) ? 'The sender MAC repeats the Ethernet source address.' : `The sender MAC, ${this.mac(s + 8)}, differs from the Ethernet source address, ${this.mac(es + 6)}.`,
			});
			const broadcast = this.b.subarray(es, es + 6).every((x) => x === 0xff);
			if (op === 1 && broadcast) {
				const zero = this.b.subarray(s + 18, s + 24).every((x) => x === 0);
				this.add({
					kind: 'related',
					layer: eth,
					fields: ['Destination'],
					from: { start: es, end: es + 6 },
					to: [target],
					target: i,
					text: `A request goes to the broadcast address, ff:ff:ff:ff:ff:ff, as the sender does not know the target’s MAC yet.${zero ? ' The target MAC field is left as zeros for the reply to fill in.' : ''}`,
				});
			} else if (op === 1) {
				this.add({
					kind: 'related',
					layer: eth,
					fields: ['Destination'],
					from: { start: es, end: es + 6 },
					to: [target],
					target: i,
					text: 'This request goes to one MAC, not to the broadcast address, as a host does to confirm an entry it already has (RFC 1122, 2.3.2.1).',
				});
			} else if (op === 2 && this.same(es, s + 18, 6)) {
				this.add({
					kind: 'related',
					layer: i,
					fields: ['Target MAC'],
					from: target,
					to: [{ start: es, end: es + 6 }],
					target: eth,
					text: 'The reply goes straight to the one who asked: the Ethernet destination is the target MAC.',
				});
			}
		}

		// Multicast and broadcast destinations and the Ethernet address they map to.
		if (IP.has(e.name) && eth !== null && this.env[eth].level === e.level) {
			const { destination } = this.addresses(i);
			const d = destination.start;
			const ethDst = { start: es, end: es + 6 };
			const link = (text: string) => this.add({ kind: 'related', layer: i, fields: ['Destination'], from: destination, to: [ethDst], target: eth, text });
			if (e.name === 'IPv4') {
				const first = this.u8(d);
				if (first >= 224 && first <= 239) {
					const want = [0x01, 0x00, 0x5e, this.u8(d + 1) & 0x7f, this.u8(d + 2), this.u8(d + 3)];
					if (want.every((x, k) => x === this.b[es + k])) {
						link(`The Ethernet destination is this multicast group mapped to a MAC address: 01:00:5e, then the last 23 bits of ${this.ip4(d)} (RFC 1112).`);
					}
				} else if (this.b.subarray(d, d + 4).every((x) => x === 255) && this.b.subarray(es, es + 6).every((x) => x === 0xff)) {
					link('The limited broadcast address, 255.255.255.255, goes to the Ethernet broadcast address, ff:ff:ff:ff:ff:ff.');
				}
			} else if (this.u8(d) === 0xff && this.u8(es) === 0x33 && this.u8(es + 1) === 0x33 && this.same(d + 12, es + 2, 4)) {
				link(`The Ethernet destination is this multicast address mapped to a MAC address: 33:33, then its last 32 bits (RFC 2464).`);
			}
		}

		if (e.name === 'ICMPv6' && layer.end - s >= 24) {
			const type = this.u8(s);
			const ip = this.up(i, 'IPv6');
			if (type === 135 && ip !== null) {
				const { destination } = this.addresses(ip);
				const d = destination.start;
				const solicited = this.u16(d) === 0xff02 && this.b.subarray(d + 2, d + 11).every((x) => x === 0) && this.u8(d + 11) === 1 && this.u8(d + 12) === 0xff && this.same(d + 13, s + 21, 3);
				if (solicited) {
					this.add({
						kind: 'related',
						layer: i,
						fields: ['Target'],
						from: { start: s + 8, end: s + 24 },
						to: [destination],
						target: ip,
						text: "It is sent to the target’s solicited-node multicast address: ff02::1:ff, then the target’s last 24 bits (RFC 4291). Only hosts whose addresses end that way listen, instead of every host on the link.",
					});
				}
			}
			const start = type === 133 ? s + 8 : type === 134 ? s + 16 : type === 135 || type === 136 ? s + 24 : -1;
			for (let p = start; start >= 0 && p + 8 <= layer.end && eth !== null; ) {
				const size = this.u8(p + 1) * 8;
				if (!size || p + size > layer.end) break;
				const kind = this.u8(p);
				if (kind === 1 || kind === 2) {
					const name = kind === 1 ? 'Source link-layer address' : 'Target link-layer address';
					const same = this.same(p + 2, es + 6, 6);
					const why = kind === 1 ? ' The receiver stores it in its neighbor cache, so it can answer without asking back.' : ` This is the answer: the MAC address for ${fieldValue(layer, 'Target') ?? 'the target'}.`;
					this.add({
						kind: 'related',
						layer: i,
						fields: [name],
						from: { start: p + 2, end: p + 8 },
						to: [{ start: es + 6, end: es + 12 }],
						target: eth,
						text: `${same ? `The ${name.toLowerCase()} option repeats the Ethernet source address.` : `The ${name.toLowerCase()} option, ${this.mac(p + 2)}, differs from the Ethernet source address.`}${why}`,
					});
				}
				p += size;
			}
		}

		// An ICMP error and the packet it quotes.
		if ((e.name === 'ICMP' || e.name === 'ICMPv6') && e.child !== null && this.env[e.child].role === 'quoted' && IP.has(this.env[e.child].name)) {
			const ip = this.up(i, IP);
			const quoted = e.child;
			const quotedLayer = this.layer(quoted);
			const size = this.env[quoted].name === 'IPv4' ? 4 : 16;
			if (ip === null || isCut(quotedLayer) || quotedLayer.end - quotedLayer.start < (size === 4 ? 20 : 40)) return;
			const outer = this.addresses(ip);
			const inner = this.addresses(quoted);
			const text = (k: number, field: 'Source' | 'Destination') => fieldValue(this.layer(k), field);
			const back = this.same(inner.source.start, outer.destination.start, size);
			this.add({
				kind: 'related',
				layer: quoted,
				fields: ['Source'],
				from: inner.source,
				to: [outer.destination],
				target: ip,
				text: back
					? `The error goes back to the sender of the packet that caused it: the quoted source, ${text(quoted, 'Source')}, is this packet’s destination.`
					: `The quoted source, ${text(quoted, 'Source')}, is not this packet’s destination, ${text(ip, 'Destination')}: the error was sent somewhere other than to the sender.`,
				flag: back ? undefined : 'warn',
			});
			const fromTarget = this.same(inner.destination.start, outer.source.start, size);
			this.add({
				kind: 'related',
				layer: ip,
				fields: ['Source'],
				from: outer.source,
				to: [inner.destination],
				target: quoted,
				text: fromTarget
					? `The error comes from the quoted destination itself, ${text(ip, 'Source')}.`
					: `The error comes from ${text(ip, 'Source')}, the device that found the problem on the way, not from the quoted destination, ${text(quoted, 'Destination')}.`,
			});
		}
	}

	tunnelLinks(i: number) {
		const e = this.env[i];
		// A tunnel is a tunnel header (VXLAN, GRE, ERSPAN), or an IP packet that carries another.
		const ipInIp = IP.has(e.name) && e.child !== null && IP.has(this.env[e.child].name) && this.env[e.child].role !== 'quoted';
		if (!(TUNNELS.has(e.name) || ipInIp) || e.role === 'quoted' || e.child === null) return;
		if (e.name === 'GRE' && this.env[e.child].name.startsWith('ERSPAN')) return;
		const outer = ipInIp ? i : this.up(i, IP);
		if (outer === null) return;
		const innerFirst = e.child;
		const level = this.env[innerFirst].level;
		const innerIp = this.env.findIndex((x, k) => k >= innerFirst && x.level === level && x.role !== 'quoted' && IP.has(x.name) && !isCut(this.layer(k)));
		const vxlan = e.name === 'VXLAN';
		const erspan = e.name.startsWith('ERSPAN');
		const name = vxlan ? 'VXLAN' : erspan ? 'ERSPAN' : e.name === 'GRE' ? 'GRE' : 'The tunnel';
		const outerAddresses = this.addresses(outer);
		const value = (k: number, field: string) => fieldValue(this.layer(k), field);
		const pair = (k: number) => `${value(k, 'Source')} → ${value(k, 'Destination')}`;

		// The two ends, and the addresses inside.
		const ends = vxlan ? "the tunnel’s two ends, the VTEPs" : erspan ? 'the switch that mirrored the frame and the collector it is sent to' : "the tunnel’s two ends";
		const innerEth = this.env[innerFirst].name === 'Ethernet' && !isCut(this.layer(innerFirst)) ? innerFirst : null;
		const inside = innerIp >= 0 ? `the inner packet keeps the hosts’ own addresses, ${pair(innerIp)}` : innerEth !== null ? `the inner frame keeps its own MAC addresses, ${pair(innerEth)}` : '';
		this.add({
			kind: 'tunnel',
			layer: outer,
			fields: ['Source', 'Destination'],
			from: outerAddresses.both,
			to: innerIp >= 0 ? [this.addresses(innerIp).both] : innerEth !== null ? [{ start: this.layer(innerEth).start, end: this.layer(innerEth).start + 12 }] : [],
			target: innerIp >= 0 ? innerIp : (innerEth ?? undefined),
			text: `The outer addresses, ${pair(outer)}, are ${ends}. The underlay routes only on them${inside ? `; ${inside}` : ''}.`,
		});

		// The outer Ethernet header, when there is one.
		const outerEth = this.up(outer, 'Ethernet');
		if (outerEth !== null && !erspan) {
			const es = this.layer(outerEth).start;
			this.add({
				kind: 'tunnel',
				layer: outerEth,
				fields: ['Destination', 'Source'],
				from: { start: es, end: es + 12 },
				to: [],
				text: 'The outer Ethernet header is addressed one hop at a time: its destination is the next device on the underlay path, which is the far end of the tunnel only when both are on the same subnet.',
			});
		}

		const inner = { start: this.layer(innerFirst).start, end: e.payload!.end };
		if (vxlan && !isCut(this.layer(i))) {
			const s = this.layer(i).start;
			const vni = value(i, 'VNI');
			this.add({
				kind: 'tunnel',
				layer: i,
				fields: ['VNI'],
				from: { start: s + 4, end: s + 7 },
				to: [inner],
				target: innerFirst,
				text: `VNI ${vni} names the segment the inner frame belongs to. Each VTEP maps it to its own VLAN (bridged traffic) or VRF (routed traffic), so the VLAN numbers at the two ends may differ.`,
			});
			if (this.u8(s) & 0x80) {
				this.add({
					kind: 'tunnel',
					layer: i,
					fields: ['Group policy ID'],
					from: { start: s + 2, end: s + 4 },
					to: [inner],
					target: innerFirst,
					text: `Group policy ID ${value(i, 'Group policy ID')} carries the sender’s security group across the fabric, so the far end can apply group-based policy without looking up the inner addresses.`,
				});
			}
			const udp = e.parent;
			if (udp !== null && this.env[udp].name === 'UDP') {
				const us = this.layer(udp).start;
				let headers = inner.start;
				for (let k = innerFirst; k < this.env.length && this.env[k].level === level && this.env[k].role !== 'quoted' && this.env[k].payload !== null; k++) headers = this.layer(k).end;
				this.add({
					kind: 'tunnel',
					layer: udp,
					fields: ['Source port'],
					from: { start: us, end: us + 2 },
					to: [{ start: inner.start, end: Math.min(Math.max(headers, inner.start + 14), inner.end) }],
					target: innerFirst,
					text: `Source port ${this.u16(us)}: RFC 7348 recommends a hash of the inner frame’s headers here, so ECMP in the underlay spreads different flows across links while each flow stays on one path.`,
				});
			}
		}

		if (innerIp >= 0) {
			// Time to live and DSCP, outer against inner.
			const os = this.layer(outer).start;
			const is = this.layer(innerIp).start;
			const ttl = (k: number, s: number) => (this.env[k].name === 'IPv4' ? { at: s + 8, field: 'Time to live' } : { at: s + 7, field: 'Hop limit' });
			const o = ttl(outer, os);
			const n = ttl(innerIp, is);
			this.add({
				kind: 'tunnel',
				layer: outer,
				fields: [o.field],
				from: { start: o.at, end: o.at + 1 },
				to: [{ start: n.at, end: n.at + 1 }],
				target: innerIp,
				text: `Outer ${o.field.toLowerCase()} ${this.u8(o.at)}, inner ${this.u8(n.at)}. They are separate: routers in the underlay lower only the outer one.`,
			});
			const dscp = (k: number, s: number) => (this.env[k].name === 'IPv4' ? { span: { start: s + 1, end: s + 2 }, value: this.u8(s + 1) >> 2 } : { span: { start: s, end: s + 2 }, value: ((this.u16(s) >> 4) & 0xff) >> 2 });
			const od = dscp(outer, os);
			const nd = dscp(innerIp, is);
			this.add({
				kind: 'tunnel',
				layer: outer,
				fields: ['DSCP'],
				from: od.span,
				to: [nd.span],
				target: innerIp,
				text:
					od.value === nd.value
						? `The outer DSCP, ${value(outer, 'DSCP')}, matches the inner one, so the underlay can queue the packet by its own class.`
						: `The outer DSCP is ${value(outer, 'DSCP')} but the inner one is ${value(innerIp, 'DSCP')}. The underlay sees only the outer value, so it queues the packet by that, not by the inner class.`,
			});

			// What the tunnel adds in front of the inner IP packet.
			const overhead = is - os;
			const mtu = erspan ? '' : ` An inner packet of 1500 bytes needs an underlay IP MTU of ${1500 + overhead}.`;
			this.add({
				kind: 'tunnel',
				layer: outer,
				fields: [],
				from: { start: os, end: is },
				to: [{ start: is, end: this.env[innerIp].payload?.end ?? this.layer(innerIp).end }],
				target: innerIp,
				text: `${name} adds ${overhead} bytes in front of the inner IP packet: ${this.parts(outer, { start: os, end: is }, true)}.${mtu}`,
			});
		}
	}
	// What one protocol's own fields say about each other, or about the headers around them.
	protocolLinks(i: number) {
		const e = this.env[i];
		const layer = this.layer(i);
		const s = layer.start;
		const end = layer.end;
		if (e.role === 'quoted' || isCut(layer)) return;
		const add = (link: Omit<Link, 'layer'> & { layer?: number }) => this.add({ layer: i, ...link });
		const span = (start: number, length: number) => ({ start, end: start + length });
		const eth = this.up(i, 'Ethernet');
		const es = eth === null ? -1 : this.layer(eth).start;
		const ethTo = (at: number, mac: string) => eth !== null && this.mac(es + at) === mac;

		// Link-local control protocols: their destination address keeps them on one link.
		const RESERVED: Record<string, [string, string]> = {
			LACP: ['01:80:c2:00:00:02', 'Slow protocols, LACP among them, go to 01:80:c2:00:00:02, an address no bridge forwards (IEEE 802.3), so the message stays on this one link.'],
			LLDP: ['01:80:c2:00:00:0e', 'LLDP goes to 01:80:c2:00:00:0e, the nearest-bridge address, which no bridge forwards (IEEE 802.1AB), so what it says is about this one link.'],
			'Spanning tree': ['01:80:c2:00:00:00', 'BPDUs go to 01:80:c2:00:00:00, which bridges take for themselves and never forward as traffic (IEEE 802.1D).'],
			CDP: ['01:00:0c:cc:cc:cc', 'CDP goes to 01:00:0c:cc:cc:cc. Cisco devices take it and do not pass it on, so it describes only this link; a switch that does not run CDP may flood it.'],
		};
		const reserved = RESERVED[e.name];
		if (reserved && ethTo(0, reserved[0])) {
			add({ kind: 'related', layer: eth!, fields: ['Destination'], from: span(es, 6), to: [{ start: s, end }], target: i, text: reserved[1] });
		}

		switch (e.name) {
			case 'DNS': {
				if (end - s < 12) return;
				const udp = this.up(i, 'UDP');
				const response = (this.u8(s + 2) & 0x80) !== 0;
				if (udp !== null) {
					const us = this.layer(udp).start;
					const port = response ? span(us + 2, 2) : span(us, 2);
					const n = this.u16(port.start);
					add({
						kind: 'related',
						fields: ['Transaction ID'],
						from: span(s, 2),
						to: [port],
						target: udp,
						text: response
							? `The answer repeats the query’s transaction ID and goes back to the port the query came from, ${n}. The client accepts it only if both match, which makes a forged answer hard to guess (RFC 5452).`
							: `The client picks the transaction ID at random. The answer must repeat it and come back to source port ${n}, so a forged answer would have to guess both (RFC 5452).`,
					});
				}
				const counts = [this.u16(s + 4), this.u16(s + 6), this.u16(s + 8), this.u16(s + 10)];
				const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
				add({
					kind: 'length',
					fields: [],
					from: span(s + 4, 8),
					to: [{ start: s + 12, end }],
					text: `The header counts each section: ${plural(counts[0], 'question', 'questions')}, ${plural(counts[1], 'answer', 'answers')}, ${plural(counts[2], 'authority record', 'authority records')} and ${plural(counts[3], 'additional record', 'additional records')}. The sections follow in that order, with no lengths of their own.`,
				});
				// A name: labels, each a length then its text, up to a zero or a pointer.
				const name = (at: number): { text: string; end: number } | null => {
					const labels: string[] = [];
					for (let p = at; p < end; ) {
						const n = this.u8(p);
						if (n === 0) return { text: labels.join('.') || '.', end: p + 1 };
						if (n >= 0xc0) return p + 1 < end ? { text: labels.join('.'), end: p + 2 } : null;
						if (n > 63 || p + 1 + n > end) return null;
						labels.push(Array.from(this.b.subarray(p + 1, p + 1 + n), (c) => String.fromCharCode(c)).join(''));
						p += 1 + n;
					}
					return null;
				};
				if (counts[0] !== 1 || counts[1] < 1) return;
				const question = name(s + 12);
				if (!question || question.end + 4 + 2 > end) return;
				const answer = question.end + 4;
				if ((this.u8(answer) & 0xc0) !== 0xc0) return;
				const offset = ((this.u8(answer) & 0x3f) << 8) | this.u8(answer + 1);
				const pointed = s + offset < end ? name(s + offset) : null;
				if (!pointed) return;
				add({
					kind: 'related',
					fields: [],
					from: span(answer, 2),
					to: [{ start: s + offset, end: pointed.end }],
					text: `The answer’s name is two bytes, ${this.u8(answer).toString(16)} ${this.u8(answer + 1).toString(16).padStart(2, '0')}: a pointer. The top two bits set mean the name is elsewhere in the message, here at offset ${offset}, which is ${offset === 12 ? "the question’s name, " : ''}${pointed.text} (RFC 1035, 4.1.4). It saves repeating the name.`,
				});
				return;
			}
			case 'DHCP': {
				if (end - s < 240) return;
				add({
					kind: 'next',
					fields: [],
					from: span(s + 236, 4),
					to: [{ start: s + 240, end }],
					text: 'After the fixed 236 bytes kept from BOOTP, the four bytes 63 82 53 63, the “magic cookie”, say that DHCP options follow (RFC 2131). The message type is one of those options.',
				});
				add({
					kind: 'related',
					fields: ['Transaction ID'],
					from: span(s + 4, 4),
					to: [],
					text: 'The client picks the transaction ID, and every message of one exchange repeats it, so the client can tell which offer and acknowledgment answer its own discover and request.',
				});
				const op = this.u8(s);
				const chaddr = span(s + 28, 6);
				if (eth !== null && op === 1) {
					add({
						kind: 'related',
						fields: ['Client MAC'],
						from: chaddr,
						to: [span(es + 6, 6)],
						target: eth,
						text: this.same(s + 28, es + 6, 6)
							? 'The client MAC repeats the Ethernet source address. A relay forwards the message from its own address, but this field keeps the client’s, and the server leases the address to it.'
							: `The client MAC, ${this.mac(s + 28)}, differs from the Ethernet source address, ${this.mac(es + 6)}, as when a relay forwards the message.`,
					});
				}
				if (eth !== null && op === 2) {
					const broadcast = this.b.subarray(es, es + 6).every((x) => x === 0xff);
					if (broadcast && this.u8(s + 10) & 0x80) {
						add({
							kind: 'related',
							fields: ['Broadcast flag'],
							from: span(s + 10, 2),
							to: [span(es, 6), chaddr],
							target: eth,
							text: 'The reply goes to the broadcast address, as the broadcast flag asks: the client cannot take a unicast reply before it has an address. The client MAC field says whom it is for.',
						});
					} else if (this.same(es, s + 28, 6)) {
						add({ kind: 'related', fields: ['Client MAC'], from: chaddr, to: [span(es, 6)], target: eth, text: 'The reply goes straight to the client MAC, as the broadcast flag is not set.' });
					}
				}
				// Option 54, the server identifier, against the IP source of the reply.
				const ip = this.up(i, 'IPv4');
				for (let p = s + 240; p + 2 <= end && op === 2 && ip !== null; ) {
					const code = this.u8(p);
					if (code === 255) break;
					if (code === 0) {
						p++;
						continue;
					}
					const length = this.u8(p + 1);
					if (code === 54 && length === 4 && p + 6 <= end) {
						const source = this.addresses(ip).source;
						add({
							kind: 'related',
							fields: ['Server identifier'],
							from: span(p + 2, 4),
							to: [source],
							target: ip,
							text: this.same(p + 2, source.start, 4)
								? 'The server identifier repeats the IP source. The client names this server in its request, which also tells any other server that offered an address that its offer was declined (RFC 2131).'
								: `The server identifier, ${this.ip4(p + 2)}, is not the IP source, ${this.ip4(source.start)}: the client will name ${this.ip4(p + 2)} in its request.`,
						});
					}
					p += 2 + length;
				}
				return;
			}
			case 'ESP': {
				if (end - s < 8) return;
				const value = (name: string) => layer.fields.find((f) => f.name === name)?.value ?? '';
				add({
					kind: 'related',
					fields: ['SPI'],
					from: span(s, 4),
					to: [span(s + 8, end - s - 8)],
					text: `SPI ${value('SPI')} names the security association this packet belongs to: the receiver looks it up to find the keys and the algorithm for what follows. Security associations are one-way (RFC 4301), so the reply carries an SPI of its own.`,
				});
				add({
					kind: 'related',
					fields: ['Sequence number'],
					from: span(s + 4, 4),
					to: [],
					text: `Sequence number ${value('Sequence number')} counts the packets sent on this security association, so the receiver can drop a copy replayed later (RFC 4303).`,
				});
				if (end - s > 8) {
					add({
						kind: 'related',
						fields: ['Encrypted data'],
						from: span(s + 8, end - s - 8),
						to: [],
						text: `The other ${end - s - 8} bytes are the encrypted payload, with its padding and next header, then the integrity check when one is used (RFC 4303), so nothing after this point can be read without the keys.`,
					});
				}
				return;
			}
			case 'LACP': {
				if (end - s < 42) return;
				const actor = this.u8(s + 18);
				const partner = this.u8(s + 38);
				const ready = (state: number) => (state & 0x38) === 0x38;
				const unheard = this.b.subarray(s + 26, s + 32).every((x) => x === 0);
				add({
					kind: 'related',
					fields: ['Actor state', 'Partner state'],
					from: span(s + 18, 1),
					to: [span(s + 38, 1)],
					text: `${ready(actor) && ready(partner) ? 'Both states read in sync, collecting and distributing: this link carries traffic in the bundle.' : `The link carries traffic in the bundle only once both states read in sync, collecting and distributing; here the ${ready(actor) ? 'partner' : 'actor'} does not.`} The partner fields repeat what this side last heard from the other${unheard ? '; a partner system of all zeros means it has heard nothing yet' : ''}.`,
				});
				return;
			}
			case 'LLDP': {
				if (end - s < 2) return;
				const first = this.u16(s);
				const length = first & 0x1ff;
				const names: Record<number, string> = { 1: 'the chassis ID', 2: 'the port ID', 3: 'the time to live' };
				const closed = this.u16(end - 2) === 0;
				add({
					kind: 'length',
					fields: layer.fields[0] ? [layer.fields[0].name] : [],
					from: span(s, 2),
					to: [span(s + 2, Math.min(length, end - s - 2))],
					text: `Each item is a TLV: two bytes holding a 7-bit type and a 9-bit length, then the value. This first one is type ${first >> 9}, ${names[first >> 9] ?? 'an item'}, with ${length} bytes of value.${closed ? ' The list ends with type 0 and length 0.' : ''}`,
				});
				for (let p = s; p + 2 <= end; ) {
					const type = this.u16(p) >> 9;
					const size = this.u16(p) & 0x1ff;
					if (type === 0 || p + 2 + size > end) break;
					if (type === 3 && size === 2) {
						const ttl = this.u16(p + 2);
						add({
							kind: 'related',
							fields: ['Time to live'],
							from: span(p + 2, 2),
							to: [],
							text: `Time to live ${ttl} s: the neighbor keeps what this message says for ${ttl} seconds unless a new message comes. A time to live of 0 removes it at once, as a port does when LLDP is turned off on it (IEEE 802.1AB).`,
						});
					}
					if (type === 1 && size === 7 && this.u8(p + 2) === 4 && eth !== null) {
						add({
							kind: 'related',
							fields: ['Chassis ID'],
							from: span(p + 3, 6),
							to: [span(es + 6, 6)],
							target: eth,
							text: this.same(p + 3, es + 6, 6)
								? 'The chassis ID is a MAC address, here the same as the Ethernet source.'
								: `The chassis ID is a MAC address, ${this.mac(p + 3)}, not the Ethernet source, ${this.mac(es + 6)}: LLDP names the device and the port in its own fields.`,
						});
					}
					p += 2 + size;
				}
				return;
			}
			case 'Spanning tree': {
				if (end - s < 35) return;
				const root = span(s + 5, 8);
				const sender = span(s + 17, 8);
				const isRoot = this.same(root.start, sender.start, 8);
				const id = (at: number) => `${this.u16(at)} / ${this.mac(at + 2)}`;
				add({
					kind: 'related',
					fields: ['Root bridge', 'Sending bridge'],
					from: root,
					to: [sender],
					text: isRoot
						? 'The root bridge and the sending bridge are the same: the sender is the root, so its root path cost is 0.'
						: `The sender, ${id(sender.start)}, is not the root, ${id(root.start)}. Root path cost ${(this.u16(s + 13) * 65536 + this.u16(s + 15)).toString()} is the total cost of the links between them, from the sender’s root port.`,
				});
				add({
					kind: 'related',
					fields: ['Root bridge'],
					from: span(root.start, 2),
					to: [span(root.start + 2, 6)],
					text: 'A bridge ID is 2 bytes of priority, then a MAC address. Since IEEE 802.1t the priority takes 4 bits and the other 12 carry a system ID extension, often the VLAN. The lowest ID becomes the root, so the MAC address decides only between equal priorities.',
				});
				add({
					kind: 'related',
					fields: ['Message age', 'Max age', 'Hello time', 'Forward delay'],
					from: span(s + 27, 8),
					to: [],
					text: 'Max age, hello time and forward delay are the root’s settings, passed down the tree unchanged, so every bridge times out alike. Message age grows at each bridge on the way from the root.',
				});
				return;
			}
			case 'CDP': {
				if (end - s < 8) return;
				add({
					kind: 'length',
					fields: layer.fields.find((f) => f.name === 'Device ID') && this.u16(s + 4) === 1 ? ['Device ID'] : [],
					from: span(s + 4, 4),
					to: [span(s + 8, Math.min(this.u16(s + 6) - 4, end - s - 8))],
					text: `After the version, hold time and checksum, each item is a TLV: 2 bytes of type, 2 bytes of length counting those 4, then the value. The first is type ${this.u16(s + 4)}${this.u16(s + 4) === 1 ? ', the device ID' : ''}, ${this.u16(s + 6)} bytes in all.`,
				});
				add({
					kind: 'related',
					fields: ['Hold time'],
					from: span(s + 1, 1),
					to: [],
					text: `Hold time ${this.u8(s + 1)} s: the neighbor keeps this entry for ${this.u8(s + 1)} seconds unless a new message comes.`,
				});
				return;
			}
			case 'TCP': {
				if (end - s < 20) return;
				const flags = this.u8(s + 13);
				const syn = (flags & 0x02) !== 0;
				const ack = (flags & 0x10) !== 0;
				const seq = this.u16(s + 4) * 65536 + this.u16(s + 6);
				const acked = this.u16(s + 8) * 65536 + this.u16(s + 10);
				if (syn && !ack) {
					add({
						kind: 'related',
						fields: ['Sequence number'],
						from: span(s + 4, 4),
						to: [],
						text: `The sender picks its first sequence number, ${seq}, at random. A SYN uses up one number though it carries no data, so the answer acknowledges ${(seq + 1) % 2 ** 32}.`,
					});
				} else if (syn) {
					add({
						kind: 'related',
						fields: ['Sequence number', 'Acknowledgment'],
						from: span(s + 4, 8),
						to: [],
						text: `This side picks its own first sequence number, ${seq}, and acknowledges ${acked}: the other side’s SYN, ${(acked + 2 ** 32 - 1) % 2 ** 32}, plus one.`,
					});
				} else if (ack) {
					add({
						kind: 'related',
						fields: ['Acknowledgment'],
						from: span(s + 8, 4),
						to: [],
						text: `Acknowledgment ${acked} is the next byte this side expects from the other: everything before it has arrived.`,
					});
				}
				const header = Math.min((this.u8(s + 12) >> 4) * 4, end - s);
				const ip = e.parent === null ? null : this.env[e.parent];
				for (let p = s + 20; p + 1 < s + header; ) {
					const kind = this.u8(p);
					if (kind === 0) break;
					if (kind === 1) {
						p++;
						continue;
					}
					const size = this.u8(p + 1);
					if (size < 2 || p + size > s + header) break;
					if (kind === 2 && size === 4 && ip && IP.has(ip.name)) {
						const mss = this.u16(p + 2);
						const below = ip.name === 'IPv4' ? 20 : 40;
						add({
							kind: 'related',
							fields: ['Option: MSS'],
							from: span(p + 2, 2),
							to: [],
							text: `MSS ${mss} bytes is the largest segment this side will take; with the ${below}-byte ${ip.name} header and the 20-byte TCP header that is a ${mss + below + 20}-byte packet. Each side states its own and sends no more than the other’s. A router on the path may lower it (MSS clamping).`,
						});
					}
					p += size;
				}
				return;
			}
			case 'ICMP':
			case 'ICMPv6': {
				const type = this.u8(s);
				const request = e.name === 'ICMP' ? type === 8 : type === 128;
				const reply = e.name === 'ICMP' ? type === 0 : type === 129;
				if (!(request || reply) || end - s < 8) return;
				const data = e.child === null ? [] : [{ start: this.layer(e.child).start, end: this.layer(e.child).end }];
				add({
					kind: 'related',
					fields: ['Identifier', 'Sequence number'],
					from: span(s + 4, 4),
					to: data,
					target: e.child ?? undefined,
					text: request
						? 'The reply must carry the same identifier and sequence number and send the data back unchanged: that is how ping pairs a reply with its request.'
						: 'The identifier and sequence number repeat the request’s, and the data comes back unchanged, so ping can pair this reply with its request.',
				});
				return;
			}
		}
	}
}

export function explain(packet: Packet): Explanation {
	const env = envelopes(packet);
	const builder = new Builder(packet, env);
	for (let i = 0; i < env.length; i++) {
		builder.nextLinks(i);
		builder.lengthLinks(i);
		builder.checksumLinks(i);
		builder.relatedLinks(i);
		builder.tunnelLinks(i);
		builder.protocolLinks(i);
	}
	return {
		envelopes: env.map(({ parent: _p, child: _c, declared: _d, ...rest }) => rest),
		links: builder.links,
	};
}
