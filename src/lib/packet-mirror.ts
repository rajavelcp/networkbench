// What a reply repeats from its request, for the packet decoder's Explain map: each field of the
// reply whose bytes are a field of the request, the same or swapped. `relate` in
// `packet-pairs.ts` decides which packet answers which; this file only compares the two, and
// states a relation only when the bytes show it. Nothing is said where they differ: a DHCP offer
// is not sent back to the discover's 0.0.0.0, so its addresses get no sentence.
//
// What each protocol repeats, and where it says so:
// - addresses and ports come back the other way round when the reply is sent to the sender;
// - ICMP and ICMPv6 echo: the identifier, sequence number and data (RFC 792, RFC 4443 4.2);
// - DNS: the ID and the question (RFC 1035 4.1.1);
// - DHCP: the transaction ID and the client's hardware address (RFC 2131 4.3.1);
// - TCP: a SYN-ACK acknowledges the SYN's sequence number plus one (RFC 9293 3.5);
// - ARP: the reply's sender is the address the request asked for, sent to the request's sender
//   (RFC 826);
// - neighbor discovery: an advertisement names the target the solicitation asked about
//   (RFC 4861 7.2.4).

import type { Packet } from './packet';
import { type Span, layerRoles } from './packet-explain';

export type How = 'same' | 'swapped' | 'back' | 'plus one';

export interface Mirror {
	how: How;
	// The reply's layer the fields are in, for its group of sentences.
	layer: number;
	// Each field of the request and the reply's field it is.
	pairs: { request: Span; reply: Span }[];
	text: string;
}

const span = (start: number, length: number): Span => ({ start, end: start + length });

function equal(a: Uint8Array, s: Span, b: Uint8Array, t: Span): boolean {
	if (s.end - s.start !== t.end - t.start || s.end > a.length || t.end > b.length || s.end <= s.start) return false;
	for (let i = 0; i < s.end - s.start; i++) if (a[s.start + i] !== b[t.start + i]) return false;
	return true;
}

// Every layer of a name, outside any ICMP error's quote and not cut short, outermost first.
function every(packet: Packet, name: string): number[] {
	return packet.layers.flatMap((l, i) => (l.name === name && !(l.fields.length === 1 && l.fields[0].name === 'Captured') ? [i] : []));
}
const first = (packet: Packet, name: string) => every(packet, name)[0] ?? -1;

// Where a DNS question ends: its name (labels, or a pointer), then type and class.
function questionEnd(b: Uint8Array, start: number, end: number): number | null {
	let p = start + 12;
	while (p < end) {
		const length = b[p];
		if (length === 0) return p + 5 <= end ? p + 5 : null;
		if ((length & 0xc0) === 0xc0) return p + 6 <= end ? p + 6 : null;
		p += 1 + length;
	}
	return null;
}

// `n` is the request's number in the list, for the sentences.
export function mirror(request: Packet, reply: Packet, n: number): Mirror[] {
	const a = request.bytes;
	const b = reply.bytes;
	const out: Mirror[] = [];
	const theirs = `packet ${n}’s`;

	// Source and destination, at `src` and `dst` in a layer: swapped when both come back the other
	// way round, "back" when only the reply's destination is the request's source (a request to a
	// broadcast or multicast address, answered from the host's own).
	// A tunnel's headers are compared outer with outer and inner with inner, by their order.
	const roles = layerRoles(reply);
	const ends = (name: string, src: number, dst: number, length: number, bothWords: string, oneWords: string) => {
		const theirLayers = every(request, name);
		const ourLayers = every(reply, name);
		if (theirLayers.length !== ourLayers.length) return;
		theirLayers.forEach((i, k) => pair(i, ourLayers[k], src, dst, length, bothWords, oneWords));
	};
	const pair = (i: number, j: number, src: number, dst: number, length: number, bothWords: string, oneWords: string) => {
		const inner = roles[j] === 'inner';
		const both = inner ? `Inner ${bothWords.charAt(0).toLowerCase()}${bothWords.slice(1)}` : bothWords;
		const one = inner ? `Inner ${oneWords.charAt(0).toLowerCase()}${oneWords.slice(1)}` : oneWords;
		const s = request.layers[i].start;
		const t = reply.layers[j].start;
		const back = equal(a, span(s + src, length), b, span(t + dst, length));
		const forth = equal(a, span(s + dst, length), b, span(t + src, length));
		if (back && forth) {
			out.push({
				how: 'swapped',
				layer: j,
				pairs: [
					{ request: span(s + src, length), reply: span(t + dst, length) },
					{ request: span(s + dst, length), reply: span(t + src, length) },
				],
				text: `${both}: ${theirs}, swapped. The reply comes from where the request went and goes back to where it came from.`,
			});
		} else if (back) {
			out.push({ how: 'back', layer: j, pairs: [{ request: span(s + src, length), reply: span(t + dst, length) }], text: `${one}: ${theirs} source, so the reply goes back to the sender. Its source is not where the request went: the request was sent to a broadcast, multicast or other shared address, or another host answered.` });
		}
	};
	ends('Ethernet', 6, 0, 6, 'Source and destination MAC addresses', 'Destination MAC address');
	ends('IPv4', 12, 16, 4, 'Source and destination addresses', 'Destination address');
	ends('IPv6', 8, 24, 16, 'Source and destination addresses', 'Destination address');
	ends('UDP', 0, 2, 2, 'Source and destination ports', 'Destination port');
	ends('TCP', 0, 2, 2, 'Source and destination ports', 'Destination port');

	// A field that comes back unchanged.
	const same = (name: string, at: number, length: number | ((bytes: Uint8Array, start: number, end: number) => number | null), text: string) => {
		const i = first(request, name);
		const j = first(reply, name);
		if (i < 0 || j < 0) return;
		const { start: s, end: se } = request.layers[i];
		const { start: t, end: te } = reply.layers[j];
		const n1 = typeof length === 'number' ? length : length(a, s, se);
		const n2 = typeof length === 'number' ? length : length(b, t, te);
		if (n1 === null || n2 === null || n1 !== n2 || n1 <= 0) return;
		const from = span(s + at, n1);
		const to = span(t + at, n2);
		if (equal(a, from, b, to)) out.push({ how: 'same', layer: j, pairs: [{ request: from, reply: to }], text });
	};

	const echo = (name: string, rfc: string) => {
		const i = first(request, name);
		const j = first(reply, name);
		if (i < 0 || j < 0) return;
		same(name, 4, 4, `Identifier and sequence number: the same as ${theirs}, which is how ping pairs a reply with its request (${rfc}).`);
		const data = request.layers[i + 1];
		const back = reply.layers[j + 1];
		if (data && back && data.name.endsWith('data') && back.name.endsWith('data')) {
			const from = { start: data.start, end: data.end };
			const to = { start: back.start, end: back.end };
			if (equal(a, from, b, to)) out.push({ how: 'same', layer: j + 1, pairs: [{ request: from, reply: to }], text: `Data: the same ${from.end - from.start} bytes as ${theirs}; an echo reply returns the request’s data unchanged (${rfc}).` });
		}
	};
	// The packet's first layer of that name has a type (its first byte) in the list.
	const ofType = (packet: Packet, name: string, types: number[]) => {
		const i = first(packet, name);
		return i >= 0 && types.includes(packet.bytes[packet.layers[i].start]);
	};
	if (ofType(request, 'ICMP', [8]) && ofType(reply, 'ICMP', [0])) echo('ICMP', 'RFC 792');
	if (ofType(request, 'ICMPv6', [128]) && ofType(reply, 'ICMPv6', [129])) echo('ICMPv6', 'RFC 4443, 4.2');
	if (ofType(request, 'ICMPv6', [135]) && ofType(reply, 'ICMPv6', [136])) {
		same('ICMPv6', 8, 16, `Target: the same as ${theirs}; a neighbor advertisement names the address the solicitation asked about (RFC 4861, 7.2.4).`);
	}

	same('DNS', 0, 2, `Transaction ID: the same as ${theirs}, which is how the client matches the answer to its query (RFC 1035, 4.1.1).`);
	same('DNS', 12, (bytes, s, e) => {
		const q = questionEnd(bytes, s, e);
		return q === null ? null : q - s - 12;
	}, `Question: the same as ${theirs}; a response repeats the question it answers (RFC 1035, 4.1.1).`);

	same('DHCP', 4, 4, `Transaction ID: the same as ${theirs}, so the client knows the reply is to its message (RFC 2131, 4.3.1).`);
	same('DHCP', 28, 6, `Client MAC: the same as ${theirs}; the server copies the client’s hardware address into its reply (RFC 2131, 4.3.1).`);

	// A SYN-ACK acknowledges the SYN's sequence number plus one.
	const i = first(request, 'TCP');
	const j = first(reply, 'TCP');
	if (i >= 0 && j >= 0) {
		const s = request.layers[i].start;
		const t = reply.layers[j].start;
		if (t + 12 <= b.length && s + 8 <= a.length && (b[t + 13] & 0x12) === 0x12) {
			const u32 = (x: Uint8Array, at: number) => ((x[at] << 24) | (x[at + 1] << 16) | (x[at + 2] << 8) | x[at + 3]) >>> 0;
			if (((u32(a, s + 4) + 1) >>> 0) === u32(b, t + 8)) {
				out.push({ how: 'plus one', layer: j, pairs: [{ request: span(s + 4, 4), reply: span(t + 8, 4) }], text: `Acknowledgment number: ${theirs} sequence number plus one. The SYN counts as one byte, so acknowledging it takes the next number (RFC 9293, 3.5).` });
			}
		}
	}

	// ARP: the reply's sender is the address asked for, and its target is the request's sender.
	const ai = first(request, 'ARP');
	const aj = first(reply, 'ARP');
	if (ai >= 0 && aj >= 0) {
		const s = request.layers[ai].start;
		const t = reply.layers[aj].start;
		if (equal(a, span(s + 24, 4), b, span(t + 14, 4))) {
			out.push({ how: 'same', layer: aj, pairs: [{ request: span(s + 24, 4), reply: span(t + 14, 4) }], text: `Sender address: ${theirs} target address, the one it asked about. The sender MAC beside it is the answer (RFC 826).` });
		}
		if (equal(a, span(s + 8, 10), b, span(t + 18, 10))) {
			out.push({ how: 'swapped', layer: aj, pairs: [{ request: span(s + 8, 10), reply: span(t + 18, 10) }], text: `Target MAC and address: ${theirs} sender, so the reply goes to the host that asked (RFC 826).` });
		}
	}
	return out;
}
