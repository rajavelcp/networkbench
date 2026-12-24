// The packet decoder's Explain caption, for fields that share their bytes with others: the
// marked bytes in binary, split into the fields they hold, with each field's value
// ("45 = 0100 0101: version 4, header length 5 × 4 = 20 bytes"). `readAs` in `packet-map.ts`
// covers fields that are whole bytes; this covers the ones it leaves out.
//
// Layouts follow each protocol's own document: IPv4 (RFC 791, with DSCP and ECN from RFC 2474
// and RFC 3168), IPv6 (RFC 8200), TCP (RFC 9293), MPLS (RFC 3032), DHCP (RFC 2131), LACP
// (IEEE 802.1AX, bit 0 is Activity) and DNS name pointers (RFC 1035, 4.1.4). The part a sentence
// is about is checked against the value the decoder shows; when they differ there is no reading,
// never one that does not match.

import type { Packet } from './packet';
import type { Link } from './packet-explain';

interface Part {
	// As written in the caption.
	say: string;
	bits: number;
	// What the stored number is multiplied by, and in what unit (a header length in 4-byte words).
	scale?: number;
	unit?: string;
	// The decoder's field this part is, checked against its value and marked in the caption.
	field?: string | RegExp;
	// Checked but not marked: the decoder's field names the whole of the bytes (an MPLS "Label
	// 2" is the whole stack entry, and a sentence about it may be about its bottom-of-stack bit).
	unmarked?: boolean;
}

interface Layout {
	parts: Part[];
	// All one-bit flags, read as the names of those set.
	flags?: boolean;
}

export interface BitReading {
	// The bits, one group per part, the part the sentence is about marked.
	groups: { bits: string; marked: boolean }[];
	words: string;
}

const LACP_STATE: Layout = {
	flags: true,
	parts: ['Expired', 'Defaulted', 'Distributing', 'Collecting', 'Synchronization', 'Aggregation', 'Timeout', 'Activity'].map((say) => ({ say, bits: 1 })),
};

// The layout of the bytes a sentence starts from: by the layer, where in it they start, and
// how many there are. Null for bytes that are one field, or that this file has no layout for.
function layoutFor(packet: Packet, link: Link, layer: string, offset: number, length: number): Layout | null {
	if (layer === 'IPv4' && offset === 0 && length === 1) {
		return { parts: [{ say: 'version', bits: 4 }, { say: 'header length', bits: 4, scale: 4, unit: 'bytes', field: 'Header length' }] };
	}
	if (layer === 'IPv4' && offset === 1 && length === 1) return { parts: [{ say: 'DSCP', bits: 6, field: 'DSCP' }, { say: 'ECN', bits: 2 }] };
	if (layer === 'IPv4' && offset === 6 && length === 2) {
		return { parts: [{ say: 'reserved', bits: 1 }, { say: 'DF', bits: 1 }, { say: 'MF', bits: 1 }, { say: 'fragment offset', bits: 13, scale: 8, unit: 'bytes', field: 'Fragment offset' }] };
	}
	if (layer === 'IPv6' && offset === 0 && length === 2) {
		return { parts: [{ say: 'version', bits: 4 }, { say: 'DSCP', bits: 6, field: 'DSCP' }, { say: 'ECN', bits: 2 }, { say: 'first 4 bits of the flow label', bits: 4 }] };
	}
	if (layer === 'TCP' && offset === 12 && length === 1) {
		return { parts: [{ say: 'header length', bits: 4, scale: 4, unit: 'bytes', field: 'Header length' }, { say: 'reserved', bits: 4 }] };
	}
	if (layer === 'MPLS' && offset % 4 === 0 && length === 4) {
		return { parts: [{ say: 'label', bits: 20, field: /^Label \d+$/, unmarked: true }, { say: 'traffic class', bits: 3 }, { say: 'bottom of stack', bits: 1 }, { say: 'TTL', bits: 8 }] };
	}
	if (layer === 'DHCP' && offset === 10 && length === 2) return { parts: [{ say: 'broadcast flag', bits: 1, field: 'Broadcast flag' }, { say: 'reserved', bits: 15 }] };
	if (layer === 'LACP' && (offset === 18 || offset === 38) && length === 1) return LACP_STATE;
	// A name that is a pointer: its top two bits set, then where the name is.
	if (layer === 'DNS' && length === 2 && link.fields.length === 0 && (packet.bytes[link.from.start] & 0xc0) === 0xc0) {
		return { parts: [{ say: 'pointer bits', bits: 2 }, { say: 'offset', bits: 14 }] };
	}
	return null;
}

const matches = (part: Part, name: string) => (part.field instanceof RegExp ? part.field.test(name) : part.field === name);

export function readBits(packet: Packet, link: Link): BitReading | null {
	const layer = packet.layers[link.layer];
	if (!layer) return null;
	const { start, end } = link.from;
	if (end > packet.bytes.length || end <= start) return null;
	const layout = layoutFor(packet, link, layer.name.replace(/^Original /, ''), start - layer.start, end - start);
	if (!layout) return null;
	const all = [...packet.bytes.subarray(start, end)].map((b) => b.toString(2).padStart(8, '0')).join('');
	let at = 0;
	const values = layout.parts.map((part) => {
		const bits = all.slice(at, (at += part.bits));
		return { part, bits, value: parseInt(bits, 2) };
	});
	// The part the sentence is about, checked against the decoder's value.
	const name = link.fields.length === 1 ? link.fields[0] : null;
	const marked = name === null ? undefined : values.find((v) => matches(v.part, name));
	if (marked) {
		const shown = layer.fields.find((f) => f.name === name)?.value ?? '';
		const number = shown.match(/^(\d+)(?=$|\s)/);
		const read = marked.value * (marked.part.scale ?? 1);
		const agrees = number ? Number(number[1]) === read : shown === 'Set' ? read === 1 : shown === 'Not set' ? read === 0 : false;
		if (!agrees) return null;
	}
	const groups = values.map((v) => ({ bits: v.bits, marked: v === marked && !v.part.unmarked }));
	if (layout.flags) {
		const set = values.filter((v) => v.value === 1).map((v) => v.part.say);
		return { groups, words: set.length ? `set: ${set.join(', ')}` : 'none set' };
	}
	const words = values
		.map(({ part, value }) => (part.scale ? `${part.say} ${value} × ${part.scale} = ${value * part.scale} ${part.unit}` : `${part.say} ${value}`))
		.join(', ');
	return { groups, words };
}
