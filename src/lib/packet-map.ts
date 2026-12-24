// The layout of the packet decoder's Explain map: one row per layer, its header drawn as a
// block where its bytes are and a line after it for the bytes it carries, so the rows step down
// like the layers nest. The page draws it as SVG; this file only does the arithmetic.
//
// Headers are drawn to scale, a byte to a unit. Data with no header in it (a ping's data, a DNS
// message, a trailer) is drawn at most `DATA_UNITS` wide, so a 1500-byte packet does not shrink
// its headers to slivers; `squeezed` says when that happened, for the page to say so.

import type { Packet } from './packet';
import type { Explanation, Link, LinkKind, Role } from './packet-explain';

export const DATA_UNITS = 48;

// Links that cover a range of bytes (what a length counts, what a checksum covers) are drawn as
// a bracket over that range; the others point to a field or a header, and are drawn as an arc.
export const COVERS: ReadonlySet<LinkKind> = new Set(['length', 'checksum']);

export interface MapRow {
	layer: number;
	name: string;
	role: Role;
	header: [number, number];
	payload: [number, number] | null;
	// The bytes the payload line stands for, which squeezed data draws shorter.
	carries: number;
	// The layer's length says it runs past the end of the capture.
	cut: boolean;
	// Where the name goes: inside the block when it fits, else beside it.
	label: { x: number; anchor: 'start' | 'end'; inside: boolean };
}

export interface PacketMap {
	// Packet byte offset to x, for any offset from 0 to the packet's length.
	x: (byte: number) => number;
	rows: MapRow[];
	// Where each layer's header starts, for the ticks on the byte track.
	ticks: number[];
	// Byte numbers under the bar, where a header starts and where the packet ends.
	offsets: Offset[];
	// Where data is drawn shorter than it is: the middle of each such stretch, for a break mark.
	breaks: number[];
	squeezed: boolean;
}

export interface Offset {
	byte: number;
	x: number;
	anchor: 'start' | 'middle' | 'end';
}

export interface Placed {
	text: string;
	x: number;
	anchor: 'start' | 'end';
}

const GAP = 6;

// `measure` gives a label's width; `left` and `right` keep the drawing off the edges.
export function layoutMap(x: Explanation, size: number, width: number, measure: (text: string) => number, left = 0, right = 0): PacketMap {
	// Knots: byte offset and the units before it.
	const knots: [number, number][] = [[0, 0]];
	let units = 0;
	let at = 0;
	let squeezed = false;
	// The middle of each squeezed stretch, in units.
	const breakUnits: number[] = [];
	const add = (end: number, data: boolean) => {
		if (end <= at) return;
		const length = end - at;
		const drawn = data ? Math.min(length, DATA_UNITS) : length;
		if (drawn < length) {
			squeezed = true;
			breakUnits.push(units + drawn / 2);
		}
		units += drawn;
		at = end;
		knots.push([at, units]);
	};
	for (const e of [...x.envelopes].sort((a, b) => a.header.start - b.header.start)) {
		if (e.header.start < at) continue;
		add(e.header.start, true);
		add(e.header.end, e.payload === null);
	}
	add(size, true);
	const span = Math.max(1, width - left - right);
	const scale = span / Math.max(1, units);
	const toX = (byte: number) => {
		const b = Math.max(0, Math.min(size, byte));
		let k = 1;
		while (k < knots.length - 1 && knots[k][0] < b) k++;
		const [b0, u0] = knots[k - 1];
		const [b1, u1] = knots[k] ?? knots[k - 1];
		const u = b1 === b0 ? u1 : u0 + ((b - b0) / (b1 - b0)) * (u1 - u0);
		return left + u * scale;
	};

	const rows = x.envelopes.map((e): MapRow => {
		const header: [number, number] = [toX(e.header.start), toX(e.header.end)];
		const payload: [number, number] | null = e.payload ? [toX(e.payload.start), toX(e.payload.end)] : null;
		// "inner IPv4" and "quoted TCP", so a tunnel's two IPv4 rows are told apart on the map too.
		const name = e.role === 'inner' || e.role === 'quoted' ? `${e.role} ${e.name}` : e.name;
		const text = measure(name);
		const pad = 5;
		const label =
			header[1] - header[0] >= text + 2 * pad
				? { x: header[0] + pad, anchor: 'start' as const, inside: true }
				: header[1] + pad + text <= width - right
					? { x: header[1] + pad, anchor: 'start' as const, inside: false }
					: { x: header[0] - pad, anchor: 'end' as const, inside: false };
		return { layer: e.layer, name, role: e.role, header, payload, carries: e.payload ? e.payload.end - e.payload.start : 0, cut: e.cut, label };
	});
	return { x: toX, rows, ticks: x.envelopes.map((e) => toX(e.header.start)), offsets: offsets(x, size, toX, measure, width), breaks: breakUnits.map((u) => left + u * scale), squeezed };
}

// 0 and the packet's length are always shown, at the bar's ends; a header's start is left out
// where its number would touch one already placed (the narrow tags and headers on a phone).
function offsets(x: Explanation, size: number, toX: (byte: number) => number, measure: (text: string) => number, width: number): Offset[] {
	const extent = (o: Offset): [number, number] => {
		const w = measure(String(o.byte));
		return o.anchor === 'start' ? [o.x, o.x + w] : o.anchor === 'end' ? [o.x - w, o.x] : [o.x - w / 2, o.x + w / 2];
	};
	const first: Offset = { byte: 0, x: toX(0), anchor: 'start' };
	const last: Offset = { byte: size, x: toX(size), anchor: 'end' };
	const placed = [first];
	const starts = [...new Set(x.envelopes.map((e) => e.header.start))].filter((b) => b > 0 && b < size).sort((a, b) => a - b);
	for (const byte of starts) {
		const o: Offset = { byte, x: toX(byte), anchor: 'middle' };
		const [from, to] = extent(o);
		if (from >= extent(placed.at(-1)!)[1] + GAP && to + GAP <= extent(last)[0] && from >= 0 && to <= width) placed.push(o);
	}
	return size > 0 ? [...placed, last] : placed;
}

// What a marked field is, for its label on the map: "Total length = 298 bytes", and for a
// checksum the decoder verified, whether it is correct ("Checksum = 0xe94d, correct"); a wrong
// one is `warn`. A sentence about more than one field names them, without values, as two values
// would not fit beside a row.
export function fieldLabel(packet: Packet, link: Link): { text: string; warn: boolean } {
	if (link.fields.length !== 1) return { text: link.fields.join(' and '), warn: false };
	const field = packet.layers[link.layer]?.fields.find((f) => f.name === link.fields[0]);
	if (!field) return { text: link.fields[0], warn: false };
	const wrong = field.note?.startsWith('Wrong:') ?? false;
	const verdict = field.note === 'Correct' ? ', correct' : wrong ? ', wrong' : '';
	return { text: `${field.name} = ${field.value}${verdict}`, warn: wrong };
}

// How a marked field's bytes read as its value, for the caption: "0x012a = 298" for two bytes,
// "17" for one. Only when the bytes, read as one big-endian number, are exactly the number the
// decoder shows: a field of a few bits (a header length in "45", an MPLS label) or a value
// that is not a plain number (an address, a hex checksum) gets none, rather than a reading
// that does not match.
export function readAs(packet: Packet, link: Link): string | null {
	const { start, end } = link.from;
	if (link.fields.length !== 1 || end - start < 1 || end - start > 4 || end > packet.bytes.length) return null;
	const field = packet.layers[link.layer]?.fields.find((f) => f.name === link.fields[0]);
	const shown = field?.value.match(/^(\d+)(?=$|\s)/);
	if (!shown) return null;
	const bytes = [...packet.bytes.subarray(start, end)];
	const n = bytes.reduce((sum, b) => sum * 256 + b, 0);
	if (n !== Number(shown[1])) return null;
	return bytes.length === 1 ? String(n) : `0x${bytes.map((b) => b.toString(16).padStart(2, '0')).join('')} = ${n}`;
}

// Shorter names for an arc's label, tried when the field's own name has no room.
const SHORT: Record<string, string> = { 'Destination port': 'Port', 'Source port': 'Port', 'Destination SAP': 'SAP' };

export interface Arc {
	// The field's name, as the decoder writes it.
	name: string;
	// Where the arc's ends are, and how high its top is (y grows downward).
	from: number;
	to: number;
	top: number;
}

// The labels over the arcs that say what comes next, centered over each arc's top: the field's
// name ("EtherType", "Protocol"), or a shorter one ("Port") where that has no room. A label is
// left out (its arc still shows) when it would touch a label already placed, run off the
// drawing, or cross another arc that rises through the label's line.
export function arcLabels(arcs: Arc[], measure: (text: string) => number, width: number): { text: string; x: number; y: number }[] {
	const placed: { text: string; x: number; y: number; from: number; to: number }[] = [];
	const sorted = [...arcs].sort((a, b) => a.from + a.to - (b.from + b.to));
	for (const arc of sorted) {
		const x = (arc.from + arc.to) / 2;
		// The text's baseline sits 4 above the arc's top, so it reaches 2 below it.
		const y = arc.top - 4;
		for (const text of [arc.name, SHORT[arc.name]].filter(Boolean)) {
			const w = measure(text);
			const from = x - w / 2;
			const to = x + w / 2;
			if (from < 0 || to > width) continue;
			if (placed.some((p) => from < p.to + GAP && to > p.from - GAP)) continue;
			const crosses = arcs.some((other) => {
				if (other === arc) return false;
				const [a, b] = [Math.min(other.from, other.to), Math.max(other.from, other.to)];
				return other.top < y + 2 && from < b + GAP && to > a - GAP;
			});
			if (crosses) continue;
			placed.push({ text, x, y, from, to });
			break;
		}
	}
	return placed.map(({ text, x, y }) => ({ text, x, y }));
}

// Places a label in a row, beside its header block and its name when the name is outside the
// block (`taken` is the stretch of the row they cover): after them when it fits, else before
// them, else on the wider side cut short with "…". Null when neither side has room for a word.
export function placeBeside(text: string, taken: [number, number], measure: (text: string) => number, width: number, left = 0, right = 0): Placed | null {
	const after = width - right - (taken[1] + GAP);
	const before = taken[0] - GAP - left;
	const fits = (room: number, side: 'after' | 'before'): Placed | null => {
		let t = text;
		while (t.length > 1 && measure(t) > room) t = `${t.slice(0, -2).trimEnd()}…`;
		if (measure(t) > room || t.length < Math.min(text.length, 6)) return null;
		return side === 'after' ? { text: t, x: taken[1] + GAP, anchor: 'start' } : { text: t, x: taken[0] - GAP, anchor: 'end' };
	};
	if (measure(text) <= after) return fits(after, 'after');
	if (measure(text) <= before) return fits(before, 'before');
	return after >= before ? fits(after, 'after') : fits(before, 'before');
}

// The sentence about the field under the pointer, for a click or a point on the map: within a
// row, that layer's fields only; on the bar (`layer` null), every layer's, the narrowest field
// first, as it is the most particular. A field the pointer is not on counts when it is within
// `reach` pixels, as a 1-byte field is a few pixels wide on a phone; then the nearest wins.
// Null when no sentence starts from a field there.
export function linkAt(x: Explanation, map: Pick<PacketMap, 'x'>, layer: number | null, px: number, reach = 6): number | null {
	let best: { i: number; distance: number; width: number } | null = null;
	x.links.forEach((link, i) => {
		if (layer !== null && link.layer !== layer) return;
		const a = map.x(link.from.start);
		const b = map.x(link.from.end);
		const distance = px < a ? a - px : px > b ? px - b : 0;
		if (distance > reach) return;
		const width = b - a;
		if (!best || distance < best.distance || (distance === best.distance && width < best.width)) best = { i, distance, width };
	});
	return best === null ? null : (best as { i: number }).i;
}
