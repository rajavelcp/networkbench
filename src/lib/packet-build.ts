// Builds packets field by field, with lengths and checksums computed, for the packet decoder's
// examples (`packet-examples.ts`) and its tests, so no packet is hand-written hex. Addresses
// come from the documentation ranges (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24,
// 2001:db8::/32) and MACs from 00:00:5e:00:53:00/24 (RFC 7042), apart from multicast ones.

export type Bytes = number[];

export const u16 = (n: number): Bytes => [(n >> 8) & 255, n & 255];
export const u32 = (n: number): Bytes => [...u16(n >>> 16), ...u16(n & 0xffff)];
export const text = (value: string): Bytes => Array.from(value, (ch) => ch.charCodeAt(0));

export const mac = (text: string): Bytes => text.split(':').map((h) => parseInt(h, 16));
export const ip4 = (text: string): Bytes => text.split('.').map(Number);
export function ip6(text: string): Bytes {
	const [head, tail = ''] = text.split('::');
	const groups = (part: string) => (part ? part.split(':').map((g) => parseInt(g, 16)) : []);
	const left = groups(head);
	const right = text.includes('::') ? groups(tail) : [];
	const all = [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
	return all.flatMap(u16);
}

export function sum(bytes: Bytes): number {
	let total = 0;
	for (let i = 0; i < bytes.length; i += 2) total += (bytes[i] << 8) | (bytes[i + 1] ?? 0);
	while (total > 0xffff) total = (total & 0xffff) + (total >>> 16);
	return ~total & 0xffff;
}

function setChecksum(bytes: Bytes, at: number, pseudo: Bytes) {
	const value = sum([...pseudo, ...bytes]) || 0xffff;
	bytes[at] = value >> 8;
	bytes[at + 1] = value & 255;
}

// Where the checksum sits in each transport header, and whether it covers a pseudo-header.
const CHECKSUM: Record<number, [number, boolean]> = { 6: [16, true], 17: [6, true], 1: [2, false], 58: [2, true] };

export const ethernet = (dst: string, src: string, type: number, payload: Bytes): Bytes => [...mac(dst), ...mac(src), ...u16(type), ...payload];
export const dot1q = (vlan: number, type: number, payload: Bytes, priority = 0): Bytes => [...u16((priority << 13) | vlan), ...u16(type), ...payload];

export interface Ip4 {
	src: string;
	dst: string;
	proto: number;
	ttl?: number;
	dscp?: number;
	id?: number;
	df?: boolean;
	// Leave the transport checksum as the payload has it (zero for UDP means none).
	keepChecksum?: boolean;
}

export function ipv4(o: Ip4, payload: Bytes): Bytes {
	const body = [...payload];
	const [at, pseudo] = CHECKSUM[o.proto] ?? [-1, false];
	if (at >= 0 && !o.keepChecksum && body.length >= at + 2) setChecksum(body, at, pseudo ? [...ip4(o.src), ...ip4(o.dst), 0, o.proto, ...u16(body.length)] : []);
	const header = [0x45, (o.dscp ?? 0) << 2, ...u16(20 + body.length), ...u16(o.id ?? 0), o.df === false ? 0 : 0x40, 0, o.ttl ?? 64, o.proto, 0, 0, ...ip4(o.src), ...ip4(o.dst)];
	setChecksum(header, 10, []);
	return [...header, ...body];
}

export interface Ip6 {
	src: string;
	dst: string;
	next: number;
	hops?: number;
	dscp?: number;
	keepChecksum?: boolean;
}

export function ipv6(o: Ip6, payload: Bytes): Bytes {
	const body = [...payload];
	const [at, pseudo] = CHECKSUM[o.next] ?? [-1, false];
	if (at >= 0 && pseudo && !o.keepChecksum && body.length >= at + 2) setChecksum(body, at, [...ip6(o.src), ...ip6(o.dst), ...u32(body.length), 0, 0, 0, o.next]);
	const tc = (o.dscp ?? 0) << 2;
	return [0x60 | (tc >> 4), (tc & 15) << 4, 0, 0, ...u16(body.length), o.next, o.hops ?? 64, ...ip6(o.src), ...ip6(o.dst), ...body];
}

export const udp = (sport: number, dport: number, payload: Bytes): Bytes => [...u16(sport), ...u16(dport), ...u16(8 + payload.length), 0, 0, ...payload];

export function tcp(sport: number, dport: number, o: { seq?: number; ack?: number; flags: number; window?: number; options?: Bytes }, payload: Bytes = []): Bytes {
	const options = o.options ?? [];
	return [...u16(sport), ...u16(dport), ...u32(o.seq ?? 0), ...u32(o.ack ?? 0), ((20 + options.length) / 4) << 4, o.flags, ...u16(o.window ?? 64240), 0, 0, 0, 0, ...options, ...payload];
}

export const icmp = (type: number, code: number, rest: Bytes, payload: Bytes = []): Bytes => [type, code, 0, 0, ...rest, ...payload];
export const vxlan = (vni: number, frame: Bytes): Bytes => [0x08, 0, 0, 0, ...u32(vni << 8), ...frame];
export const gre = (protocol: number, payload: Bytes): Bytes => [0, 0, ...u16(protocol), ...payload];

export const arp = (op: number, senderMac: string, senderIp: string, targetMac: string, targetIp: string): Bytes => [
	...u16(1),
	...u16(0x0800),
	6,
	4,
	...u16(op),
	...mac(senderMac),
	...ip4(senderIp),
	...mac(targetMac),
	...ip4(targetIp),
];

// Pads an Ethernet frame to the 60 bytes a switch sends, before the frame check sequence.
export const padded = (frame: Bytes): Bytes => [...frame, ...Array(Math.max(0, 60 - frame.length)).fill(0)];

export const bytes = (b: Bytes) => Uint8Array.from(b);
