// How the packets of one capture relate: which packet answers which, and which earlier packet an
// ICMP error is about. A link is made only when the bytes prove it, and only when exactly one
// earlier packet fits; when two could, there is no link, rather than a guess.
//
// A request and its reply have the same key, with the addresses the other way round:
// - ICMP and ICMPv6 echo: the identifier and sequence number (RFC 792, RFC 4443 4.2);
// - DNS over UDP: the transaction ID and the ports (RFC 1035 4.1.1);
// - TCP: a SYN-ACK acknowledges the SYN's sequence number plus one (RFC 9293 3.5);
// - ARP: the reply's sender is the address the request asked for (RFC 826); gratuitous ARP and
//   probes expect no reply;
// - neighbor discovery: a solicited advertisement for the target, sent to the soliciting address
//   (RFC 4861 7.2.4); a probe from :: is answered to all nodes, so it is not paired;
// - DHCP: the transaction ID and the client's MAC, an offer to a discover and an ACK or NAK to a
//   request or inform (RFC 2131 3.1).
// An ICMP error quotes the IP header and at least 8 bytes after it of the packet it is about
// (RFC 792, RFC 4443 2.4). The earlier packet must have an IP header with the same addresses,
// protocol and (IPv4) identification, and the same 8 bytes after the header. A router on the
// way changes the TTL and checksum, which are left out; one that rewrites addresses (NAT) breaks
// the link, which is then left out.
//
// Packets are taken in the order given, which is the order of the capture.

import type { Packet } from './packet';

export interface Relation {
	// The request this packet answers, and the reply that answers this one, by index.
	replyTo?: number;
	answeredBy?: number;
	// The packet an ICMP error is about.
	about?: number;
}

const QUOTED = 'Original ';

// The innermost layer of a name that is not inside an ICMP error, with the nearest IP layer
// before it.
function find(packet: Packet, names: string[]) {
	const { layers } = packet;
	for (let i = layers.length - 1; i >= 0; i--) {
		if (!names.includes(layers[i].name)) continue;
		let ip = -1;
		for (let j = i - 1; j >= 0; j--) {
			if (layers[j].name === 'IPv4' || layers[j].name === 'IPv6') {
				ip = j;
				break;
			}
		}
		return { at: i, ip };
	}
	return null;
}

const isCut = (packet: Packet, i: number) => packet.layers[i].fields.length === 1 && packet.layers[i].fields[0].name === 'Captured';

interface Keys {
	// The key a reply to this packet will have.
	asks?: string;
	// The key of the request this packet answers.
	answers?: string;
}

function hex(b: Uint8Array, start: number, end: number): string {
	return Array.from(b.subarray(start, end), (x) => x.toString(16).padStart(2, '0')).join('');
}

// The addresses of an IP layer, as hex.
function addresses(packet: Packet, ip: number): [string, string] | null {
	if (ip < 0) return null;
	const { start, name } = packet.layers[ip];
	const b = packet.bytes;
	return name === 'IPv4' ? [hex(b, start + 12, start + 16), hex(b, start + 16, start + 20)] : [hex(b, start + 8, start + 24), hex(b, start + 24, start + 40)];
}

function keysOf(packet: Packet): Keys {
	const b = packet.bytes;
	const u16 = (at: number) => (b[at] << 8) | b[at + 1];
	const u32 = (at: number) => ((b[at] << 24) | (b[at + 1] << 16) | u16(at + 2)) >>> 0;

	// The application or control layer decides; checked from the most specific.
	const dns = find(packet, ['DNS']);
	if (dns && !isCut(packet, dns.at)) {
		const s = packet.layers[dns.at].start;
		const udp = packet.layers[dns.at - 1];
		const ends = addresses(packet, dns.ip);
		if (!ends || udp?.name !== 'UDP') return {};
		const [src, dst] = ends;
		const [sport, dport] = [u16(udp.start), u16(udp.start + 2)];
		const id = u16(s);
		return b[s + 2] & 0x80 ? { answers: `dns ${dst} ${dport} ${src} ${sport} ${id}` } : { asks: `dns ${src} ${sport} ${dst} ${dport} ${id}` };
	}

	const dhcp = find(packet, ['DHCP']);
	if (dhcp && !isCut(packet, dhcp.at)) {
		const s = packet.layers[dhcp.at].start;
		const end = packet.layers[dhcp.at].end;
		let type = 0;
		for (let p = s + 240; p + 1 < end; ) {
			if (b[p] === 255) break;
			if (b[p] === 0) {
				p++;
				continue;
			}
			if (b[p] === 53 && b[p + 1] >= 1 && p + 2 < end) type = b[p + 2];
			p += 2 + b[p + 1];
		}
		const key = (stage: string) => `dhcp ${stage} ${u32(s + 4)} ${hex(b, s + 28, s + 34)}`;
		if (type === 1) return { asks: key('offer') };
		if (type === 3 || type === 8) return { asks: key('ack') };
		if (type === 2) return { answers: key('offer') };
		if (type === 5 || type === 6) return { answers: key('ack') };
		return {};
	}

	const tcp = find(packet, ['TCP']);
	if (tcp && !isCut(packet, tcp.at)) {
		const s = packet.layers[tcp.at].start;
		const ends = addresses(packet, tcp.ip);
		if (!ends) return {};
		const [src, dst] = ends;
		const flags = b[s + 13];
		const syn = !!(flags & 2);
		const ack = !!(flags & 16);
		const rst = !!(flags & 4);
		if (!syn || rst) return {};
		const [sport, dport] = [u16(s), u16(s + 2)];
		if (!ack) return { asks: `tcp ${src} ${sport} ${dst} ${dport} ${(u32(s + 4) + 1) >>> 0}` };
		return { answers: `tcp ${dst} ${dport} ${src} ${sport} ${u32(s + 8)}` };
	}

	const icmp = find(packet, ['ICMP', 'ICMPv6']);
	if (icmp && !isCut(packet, icmp.at)) {
		const s = packet.layers[icmp.at].start;
		const ends = addresses(packet, icmp.ip);
		if (!ends) return {};
		const [src, dst] = ends;
		const type = b[s];
		const v6 = packet.layers[icmp.at].name === 'ICMPv6';
		const echo = `${u16(s + 4)} ${u16(s + 6)}`;
		if (type === (v6 ? 128 : 8)) return { asks: `echo ${src} ${dst} ${echo}` };
		if (type === (v6 ? 129 : 0)) return { answers: `echo ${dst} ${src} ${echo}` };
		if (v6 && (type === 135 || type === 136) && s + 24 <= packet.layers[icmp.at].end) {
			const target = hex(b, s + 8, s + 24);
			if (type === 135) return /^0+$/.test(src) ? {} : { asks: `nd ${target} ${src}` };
			// Only a solicited advertisement answers a solicitation.
			return b[s + 4] & 0x40 ? { answers: `nd ${target} ${dst}` } : {};
		}
		return {};
	}

	const arp = find(packet, ['ARP']);
	if (arp && !isCut(packet, arp.at)) {
		const s = packet.layers[arp.at].start;
		// Ethernet and IPv4 only, as the decoder reads.
		if (u16(s) !== 1 || u16(s + 2) !== 0x0800) return {};
		const op = u16(s + 6);
		const sender = hex(b, s + 14, s + 18);
		const target = hex(b, s + 24, s + 28);
		if (op === 1) return sender === target || /^0+$/.test(sender) ? {} : { asks: `arp ${target} ${sender}` };
		if (op === 2) return { answers: `arp ${sender} ${target}` };
	}
	return {};
}

// An ICMP error's quote: the quoted IP header's addresses, protocol and identification, and the
// 8 bytes after it, as the key an earlier packet's IP header must have.
function quoteOf(packet: Packet): string | null {
	const { layers, bytes: b } = packet;
	const i = layers.findIndex((l) => l.name === `${QUOTED}IPv4` || l.name === `${QUOTED}IPv6`);
	if (i < 0 || isCut(packet, i)) return null;
	const { start, end, name } = layers[i];
	const after = end;
	if (after + 8 > b.length) return null;
	return name === `${QUOTED}IPv4` ? ipv4Key(b, start, after) : ipv6Key(b, start);
}

const ipv4Key = (b: Uint8Array, start: number, after: number) =>
	`4 ${hex(b, start + 12, start + 20)} ${b[start + 9]} ${hex(b, start + 4, start + 6)} ${hex(b, after, after + 8)}`;
// The next header of the fixed header, and the 8 bytes after it.
const ipv6Key = (b: Uint8Array, start: number) => `6 ${hex(b, start + 8, start + 40)} ${b[start + 6]} ${hex(b, start + 40, start + 48)}`;

// The keys a packet's own IP headers have, for an ICMP error that quotes one of them.
function ipKeys(packet: Packet): string[] {
	const { layers, bytes: b } = packet;
	const keys: string[] = [];
	layers.forEach((layer, i) => {
		if (isCut(packet, i) || layer.end + 8 > b.length) return;
		if (layer.name === 'IPv4') keys.push(ipv4Key(b, layer.start, layer.end));
		if (layer.name === 'IPv6') keys.push(ipv6Key(b, layer.start));
	});
	return keys;
}

export function relate(packets: Packet[]): Relation[] {
	const relations: Relation[] = packets.map(() => ({}));
	const asked = new Map<string, number[]>();
	const sent = new Map<string, number[]>();
	packets.forEach((packet, i) => {
		const quote = quoteOf(packet);
		if (quote) {
			const earlier = sent.get(quote) ?? [];
			if (earlier.length === 1) relations[i].about = earlier[0];
		}
		const keys = keysOf(packet);
		if (keys.answers) {
			const requests = asked.get(keys.answers) ?? [];
			const open = requests.filter((r) => relations[r].answeredBy === undefined);
			const request = requests.length === 1 ? requests[0] : open.length === 1 ? open[0] : undefined;
			if (request !== undefined) {
				relations[i].replyTo = request;
				relations[request].answeredBy ??= i;
			}
		}
		if (keys.asks) asked.set(keys.asks, [...(asked.get(keys.asks) ?? []), i]);
		for (const key of new Set(ipKeys(packet))) sent.set(key, [...(sent.get(key) ?? []), i]);
	});
	return relations;
}
