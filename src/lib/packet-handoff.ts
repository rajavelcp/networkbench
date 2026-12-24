// What the packet decoder hands to the other tools: a capture flow from a packet's bytes, and the
// flows a display filter describes, for the capture builder; and a packet for the ACL analyzer's
// packet test.
//
// A flow is handed on only when it matches exactly the packets meant: a packet's own addresses,
// protocol and ports, never one widened to "any" (which end is the client would be a guess), and
// a filter's flows only when the capture builder's description of them catches the same packets
// as the filter does, with one IP header. In tunnels and ICMP errors, Wireshark matches a field in
// any header; the capture builder's own notes say so.

import { DEFAULTS, type FlowInput, type Protocol, buildCapture } from './capture/build';
import { type TryPacket, encodeTryPacket } from './acl/packet-param';
import { MAX_FLOWS, encodeFlows } from './capture/state';
import { type Family, bitsOf, formatAddress, maskFromPrefix } from './ip';
import type { Packet } from './packet';
import { type Role, layerRoles } from './packet-explain';
import type { Node, Test } from './packet-filter';

/* ---------- A packet's flow ---------- */

export interface PacketFlow {
	// Which header the flow is read from: '' when the packet has one IP header.
	role: Role;
	flow: FlowInput;
	// What the flow cannot say exactly, in plain words.
	notes: string[];
	// The packet for the ACL analyzer's packet test, or why there is none.
	acl: TryPacket | null;
	aclReason?: string;
}

const EXTENSIONS = [0, 43, 44, 51, 60];

// The flow of each IP header the packet carries, not counting a header quoted in an ICMP error:
// the outer and the innermost, when it is tunneled.
export function packetFlows(packet: Packet): PacketFlow[] {
	const b = packet.bytes;
	const roles = layerRoles(packet);
	const u16 = (at: number) => (b[at] << 8) | b[at + 1];
	const read = (at: number, length: number) => {
		let value = 0n;
		for (let i = 0; i < length; i++) value = (value << 8n) | BigInt(b[at + i]);
		return value;
	};
	const found: PacketFlow[] = [];
	packet.layers.forEach((layer, index) => {
		if (layer.name !== 'IPv4' && layer.name !== 'IPv6') return;
		if (layer.fields.length === 1 && layer.fields[0].name === 'Captured') return;
		const family: Family = layer.name === 'IPv4' ? 4 : 6;
		const s = layer.start;
		const src = formatAddress(read(s + (family === 4 ? 12 : 8), family === 4 ? 4 : 16), family);
		const dst = formatAddress(read(s + (family === 4 ? 16 : 24), family === 4 ? 4 : 16), family);
		let number = b[s + (family === 4 ? 9 : 6)];
		let at = family === 4 ? s + (b[s] & 0x0f) * 4 : s + 40;
		let fragment = family === 4 && (u16(s + 6) & 0x3fff) !== 0;
		let extensions = false;
		if (family === 6) {
			while (EXTENSIONS.includes(number) && at + 8 <= b.length) {
				extensions = true;
				if (number === 44) fragment = true;
				const size = number === 44 ? 8 : number === 51 ? (b[at + 1] + 2) * 4 : (b[at + 1] + 1) * 8;
				number = b[at];
				at += size;
			}
		}
		const notes: string[] = [];
		const protocol: Protocol =
			number === 6 ? 'tcp' : number === 17 ? 'udp' : (family === 4 && number === 1) || (family === 6 && number === 58) ? 'icmp' : 'ip';
		const flow: FlowInput = { protocol, a: { address: src, ports: '' }, b: { address: dst, ports: '' }, oneWay: false };
		if (fragment) {
			flow.protocol = 'ip';
			notes.push('This packet is a fragment, and only the first fragment carries the ports, so the flow has the two addresses and takes every protocol between them.');
		} else if (protocol === 'ip') {
			notes.push(`The capture builder takes TCP, UDP and ICMP flows, and this packet is IP protocol ${number}, so the flow takes every protocol between the two addresses.`);
		} else if (protocol === 'tcp' || protocol === 'udp') {
			if (EXTENSIONS.includes(number) || at + 4 > b.length) {
				notes.push(`The ${protocol.toUpperCase()} header is cut short in this capture, so the flow has no ports.`);
			} else {
				flow.a.ports = String(u16(at));
				flow.b.ports = String(u16(at + 2));
			}
		}
		// The packet test takes the protocol, addresses, ports or ICMP type and code, whether ACK or
		// RST is set, and the DSCP (the top six bits of the IPv4 ToS byte or the IPv6 traffic
		// class); anything it does not model gets no test.
		const dscp = family === 4 ? b[s + 1] >> 2 : (((b[s] & 0x0f) << 4) | (b[s + 1] >> 4)) >> 2;
		const cos = cosOf(packet, index);
		let acl: TryPacket | null = null;
		let aclReason: string | undefined;
		const cut = (what: string) => `The ${what} is cut short in this capture, so the packet test cannot be filled in.`;
		if (fragment) aclReason = 'This packet is a fragment, and the ACL analyzer’s packet test assumes a packet that is not one.';
		else if (extensions) aclReason = 'This IPv6 packet has extension headers, which the ACL analyzer’s packet test does not model.';
		else if (number === 6 || number === 17) {
			const name = number === 6 ? 'TCP header' : 'UDP header';
			if (at + (number === 6 ? 14 : 4) > b.length) aclReason = cut(name);
			else acl = { protocol: number, src, dst, sport: u16(at), dport: u16(at + 2), ...(number === 6 ? { established: (b[at + 13] & 0x14) !== 0 } : {}), dscp, ...cos };
		} else if ((family === 4 && number === 1) || (family === 6 && number === 58)) {
			if (at + 2 > b.length) aclReason = cut(number === 1 ? 'ICMP header' : 'ICMPv6 header');
			else acl = { protocol: number, src, dst, icmpType: b[at], icmpCode: b[at + 1], dscp, ...cos };
		} else {
			acl = { protocol: number, src, dst, dscp, ...cos };
		}
		found.push({ role: roles[index] ?? '', flow, notes, acl, ...(aclReason ? { aclReason } : {}) });
	});
	// A header quoted in an ICMP error is part of the error, not a flow of its own.
	const own = found.filter((f) => f.role !== 'quoted');
	return own.length > 2 ? [own[0], own[own.length - 1]] : own;
}

// The CoS of the frame an IP header came in, for "match cos": the priority of the outer 802.1Q or
// QinQ tag ("match cos inner" is the other), or untagged, when only tags stand between the header
// and its Ethernet frame. Behind anything else (GRE, MPLS), or with no Ethernet frame in the
// capture, it is not known and left out.
function cosOf(packet: Packet, index: number): { cos?: number | 'untagged' } {
	let outer: number | undefined;
	for (let i = index - 1; i >= 0; i--) {
		const layer = packet.layers[i];
		if (layer.name === 'Ethernet') return { cos: outer ?? 'untagged' };
		if (layer.name !== '802.1Q tag' && layer.name !== 'QinQ outer tag') return {};
		const priority = layer.fields.find((f) => f.name === 'Priority');
		if (!priority) return {};
		outer = Number(priority.value);
	}
	return {};
}

/* ---------- A filter's flows ---------- */

interface Range {
	lo: number;
	hi: number;
}

interface Net {
	value: bigint;
	prefix: number;
}

// The packets one flow direction matches, with one IP header. null means any.
interface Box {
	family: Family | null;
	protocol: 'tcp' | 'udp' | 'icmp' | null;
	src: Net | null;
	dst: Net | null;
	sport: Range[] | null;
	dport: Range[] | null;
}

const ANY: Box = { family: null, protocol: null, src: null, dst: null, sport: null, dport: null };

// So many combinations would not fit the capture builder anyway.
const MAX_BOXES = 256;

export type FilterFlows = { ok: true; flows: FlowInput[] } | { ok: false; reason: string };

class Refusal extends Error {}

const FLOW_WORDS = 'A capture flow has a protocol (TCP, UDP or ICMP), two addresses or prefixes, and ports';

const PROTOCOL_BOX: Record<string, Partial<Box>> = {
	ip: { family: 4 },
	ipv6: { family: 6 },
	tcp: { protocol: 'tcp' },
	udp: { protocol: 'udp' },
	icmp: { family: 4, protocol: 'icmp' },
	icmpv6: { family: 6, protocol: 'icmp' },
};

const fieldFamily = (name: string): Family => (name.startsWith('ipv6.') ? 6 : 4);

function contains(outer: Net | null, inner: Net | null, family: Family | null): boolean {
	if (!outer) return true;
	if (!inner || !family) return false;
	return inner.prefix >= outer.prefix && (inner.value & maskFromPrefix(outer.prefix, bitsOf(family))) === outer.value;
}

function intersectNets(x: Net | null, y: Net | null, family: Family | null): Net | null | undefined {
	if (!x) return y;
	if (!y) return x;
	if (contains(x, y, family)) return y;
	if (contains(y, x, family)) return x;
	return undefined;
}

function normalize(ranges: Range[]): Range[] {
	const sorted = [...ranges].sort((x, y) => x.lo - y.lo);
	const out: Range[] = [];
	for (const r of sorted) {
		const last = out[out.length - 1];
		if (last && r.lo <= last.hi + 1) last.hi = Math.max(last.hi, r.hi);
		else out.push({ ...r });
	}
	return out;
}

const isAll = (ranges: Range[]) => ranges.length === 1 && ranges[0].lo === 0 && ranges[0].hi === 65535;

function intersectPorts(x: Range[] | null, y: Range[] | null): Range[] | null | undefined {
	if (!x) return y;
	if (!y) return x;
	const out: Range[] = [];
	for (const a of x) for (const b of y) if (Math.max(a.lo, b.lo) <= Math.min(a.hi, b.hi)) out.push({ lo: Math.max(a.lo, b.lo), hi: Math.min(a.hi, b.hi) });
	return out.length ? normalize(out) : undefined;
}

function intersect(x: Box, y: Box): Box | null {
	if (x.family && y.family && x.family !== y.family) return null;
	if (x.protocol && y.protocol && x.protocol !== y.protocol) return null;
	const family = x.family ?? y.family;
	const src = intersectNets(x.src, y.src, family);
	const dst = intersectNets(x.dst, y.dst, family);
	const sport = intersectPorts(x.sport, y.sport);
	const dport = intersectPorts(x.dport, y.dport);
	if (src === undefined || dst === undefined || sport === undefined || dport === undefined) return null;
	return { family, protocol: x.protocol ?? y.protocol, src, dst, sport, dport };
}

const portsWithin = (inner: Range[] | null, outer: Range[] | null) => !outer || (!!inner && inner.every((r) => outer.some((o) => o.lo <= r.lo && r.hi <= o.hi)));

// Whether every packet in x is in y.
const within = (x: Box, y: Box) =>
	(!y.family || x.family === y.family) &&
	(!y.protocol || x.protocol === y.protocol) &&
	contains(y.src, x.src, x.family) &&
	contains(y.dst, x.dst, x.family) &&
	portsWithin(x.sport, y.sport) &&
	portsWithin(x.dport, y.dport);

const swap = (x: Box): Box => ({ ...x, src: x.dst, dst: x.src, sport: x.dport, dport: x.sport });
const same = (x: Box, y: Box) => within(x, y) && within(y, x);

function test(t: Test): Box[] {
	if (t.layer !== undefined) throw new Refusal(`A capture flow has one IP header, so the layer in “${t.name}#${t.layer}” has no place in it.`);
	if (t.proto) {
		const box = PROTOCOL_BOX[t.name];
		if (!box) throw new Refusal(`${FLOW_WORDS}; “${t.name}” names what a packet carries, which a flow cannot say.`);
		return [{ ...ANY, ...box }];
	}
	const [proto, part] = [t.name.slice(0, t.name.indexOf('.')), t.name.slice(t.name.indexOf('.') + 1)];
	const isAddress = (proto === 'ip' || proto === 'ipv6') && ['src', 'dst', 'addr'].includes(part);
	const isPort = (proto === 'tcp' || proto === 'udp') && ['srcport', 'dstport', 'port'].includes(part);
	if (!isAddress && !isPort) throw new Refusal(`${FLOW_WORDS}; “${t.name}” is none of these.`);
	const base: Box = isAddress ? { ...ANY, family: fieldFamily(t.name) } : { ...ANY, protocol: proto as 'tcp' | 'udp' };
	if (t.op === 'present') return [base];
	if (t.op === 'all_ne' || t.op === 'any_ne') throw new Refusal('A capture flow says what to capture, not what to leave out, so “!=” and “~=” have no place in one.');
	// With one header, === differs from == only on a field that is both ends.
	const both = t.op === 'all_eq' && (part === 'addr' || part === 'port');
	const sides: ('src' | 'dst')[] = part.startsWith('src') ? ['src'] : part.startsWith('dst') ? ['dst'] : ['src', 'dst'];
	if (isAddress) {
		if (!['eq', 'all_eq', 'in'].includes(t.op) || t.values.some((v) => v.hi !== undefined)) {
			throw new Refusal('A capture flow takes an address or a prefix, not a range of addresses or a comparison.');
		}
		const nets = t.values.map((v) => v.lo as Net);
		const boxes: Box[] = [];
		for (const net of nets) {
			if (both) boxes.push({ ...base, src: net, dst: net });
			else for (const side of sides) boxes.push({ ...base, [side]: net });
		}
		return boxes;
	}
	const value = (v: unknown) => Number(v);
	let ranges: Range[];
	if (t.op === 'eq' || t.op === 'all_eq' || t.op === 'in') {
		ranges = t.values.map((v) => ({ lo: value(v.lo), hi: value(v.hi ?? v.lo) })).filter((r) => r.lo <= r.hi);
	} else {
		const n = value(t.values[0].lo);
		const range = t.op === 'lt' ? { lo: 0, hi: n - 1 } : t.op === 'le' ? { lo: 0, hi: n } : t.op === 'gt' ? { lo: n + 1, hi: 65535 } : { lo: n, hi: 65535 };
		ranges = range.lo <= Math.min(range.hi, 65535) ? [{ lo: range.lo, hi: Math.min(range.hi, 65535) }] : [];
	}
	ranges = normalize(ranges);
	if (!ranges.length) return [];
	const key = (side: 'src' | 'dst') => (side === 'src' ? 'sport' : 'dport');
	if (both) return [{ ...base, sport: ranges, dport: ranges }];
	return sides.map((side) => ({ ...base, [key(side)]: ranges }));
}

function boxes(node: Node): Box[] {
	if (node.k === 'test') return test(node);
	if (node.k === 'not') throw new Refusal('A capture flow says what to capture, not what to leave out, so “not” has no place in one.');
	if (node.k === 'or') return simplify(node.items.flatMap(boxes));
	let out: Box[] = [ANY];
	for (const item of node.items) {
		const next: Box[] = [];
		for (const x of out) for (const y of boxes(item)) {
			const both = intersect(x, y);
			if (both) next.push(both);
		}
		out = simplify(next);
	}
	return out;
}

// Drops a box that another contains, and refuses past what a capture could hold.
function simplify(list: Box[]): Box[] {
	const kept: Box[] = [];
	list.forEach((box, i) => {
		const covered = list.some((other, j) => j !== i && within(box, other) && (!within(other, box) || j < i));
		if (!covered) kept.push(box);
	});
	if (kept.length > MAX_BOXES) throw new Refusal(`This filter makes more combinations than the capture builder takes (${MAX_FLOWS} flows).`);
	return kept;
}

const sameNet = (x: Net | null, y: Net | null) => (!x || !y ? x === y : x.value === y.value && x.prefix === y.prefix);
const samePorts = (x: Range[] | null, y: Range[] | null) =>
	!x || !y ? x === y : x.length === y.length && x.every((r, i) => r.lo === y[i].lo && r.hi === y[i].hi);

// Joins two boxes that differ only in one port set: their union is one box with both sets.
function merge(list: Box[]): Box[] {
	const out = [...list];
	for (let changed = true; changed; ) {
		changed = false;
		for (let i = 0; i < out.length && !changed; i++) {
			for (let j = i + 1; j < out.length && !changed; j++) {
				const [x, y] = [out[i], out[j]];
				if (x.family !== y.family || x.protocol !== y.protocol || !sameNet(x.src, y.src) || !sameNet(x.dst, y.dst)) continue;
				const sameS = samePorts(x.sport, y.sport);
				const sameD = samePorts(x.dport, y.dport);
				let joined: Box | null = null;
				if (sameS && x.dport && y.dport) joined = { ...x, dport: normalize([...x.dport, ...y.dport]) };
				else if (sameD && x.sport && y.sport) joined = { ...x, sport: normalize([...x.sport, ...y.sport]) };
				if (!joined) continue;
				out.splice(j, 1);
				out[i] = joined;
				changed = true;
			}
		}
	}
	return out;
}

const netText = (net: Net, family: Family) => {
	const address = formatAddress(net.value, family);
	return net.prefix === bitsOf(family) ? address : `${address}/${net.prefix}`;
};

const portsText = (ranges: Range[] | null) =>
	!ranges || isAll(ranges) ? '' : ranges.map((r) => (r.lo === r.hi ? String(r.lo) : `${r.lo}-${r.hi}`)).join(',');

function flowOf(box: Box, oneWay: boolean): FlowInput {
	const end = (net: Net | null) => (net && box.family ? netText(net, box.family) : box.family && !box.src && !box.dst ? (box.family === 4 ? '0.0.0.0/0' : '::/0') : 'any');
	return {
		protocol: box.protocol ?? 'ip',
		a: { address: end(box.src), ports: portsText(box.sport) },
		b: { address: end(box.dst), ports: portsText(box.dport) },
		oneWay,
	};
}

// The capture builder's flows for a filter, or why there are none.
export function filterFlows(filter: Node): FilterFlows {
	let list: Box[];
	try {
		list = boxes(filter);
	} catch (error) {
		if (error instanceof Refusal) return { ok: false, reason: error.message };
		throw error;
	}
	if (!list.length) return { ok: false, reason: 'This filter matches no IP packet, so there is nothing to capture.' };
	list = simplify(merge(list));
	const flows: FlowInput[] = [];
	const used = new Set<number>();
	list.forEach((box, i) => {
		if (used.has(i)) return;
		used.add(i);
		const mirror = swap(box);
		if (same(box, mirror)) return flows.push(flowOf(box, false));
		const j = list.findIndex((other, k) => !used.has(k) && same(other, mirror));
		if (j >= 0) used.add(j);
		flows.push(flowOf(box, j < 0));
	});
	if (flows.length > MAX_FLOWS) return { ok: false, reason: `This filter takes ${flows.length} capture flows, and the capture builder takes at most ${MAX_FLOWS}.` };
	const { errors } = buildCapture({ ...DEFAULTS, flows });
	if (errors.length) return { ok: false, reason: errors[0] };
	return { ok: true, flows };
}

// A flow in words, as the display filter's reading lists it: "TCP between 192.0.2.0/24 and
// 198.51.100.20 port 80 or 443, both ways".
export function flowWords(flow: FlowInput): string {
	const family = [flow.a.address, flow.b.address].map((text) => (text === 'any' ? null : text.includes(':') ? 6 : 4)).find(Boolean) ?? null;
	const protocol =
		flow.protocol === 'ip' ? 'Any protocol' : flow.protocol === 'icmp' ? (family === 6 ? 'ICMPv6' : family === 4 ? 'ICMP' : 'ICMP or ICMPv6') : flow.protocol.toUpperCase();
	const end = (text: string) => (text === 'any' ? 'any address' : text === '0.0.0.0/0' ? 'any IPv4 address' : text === '::/0' ? 'any IPv6 address' : text);
	const ports = (text = '') => {
		const list = text.split(',').filter(Boolean);
		if (!list.length) return '';
		const last = list.pop()!;
		return ` port${list.length ? 's' : ''} ${list.length ? `${list.join(', ')} or ${last}` : last}`;
	};
	return flow.oneWay
		? `${protocol} from ${end(flow.a.address)}${ports(flow.a.ports)} to ${end(flow.b.address)}${ports(flow.b.ports)}, that way only`
		: `${protocol} between ${end(flow.a.address)}${ports(flow.a.ports)} and ${end(flow.b.address)}${ports(flow.b.ports)}, both ways`;
}

// The ACL analyzer's page, with this packet waiting for its packet test.
export const aclLink = (packet: TryPacket) => `/tools/acl-analyzer/?${new URLSearchParams({ packet: encodeTryPacket(packet) })}`;
export const qosLink = (packet: TryPacket) => `/tools/qos/?${new URLSearchParams({ packet: encodeTryPacket(packet) })}`;

// The capture builder's page with these flows.
export const captureLink = (flows: FlowInput[]) => `/tools/capture/?${new URLSearchParams({ f: encodeFlows(flows) })}`;
