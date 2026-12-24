// The drawing in a packet's Explain view: its bytes as a bar, a row for each header under it, and
// the arcs and brackets that show what a field points to or counts. A reply has its request's map
// beside its own.

import { plural } from '../../lib/format';
import type { Packet } from '../../lib/packet';
import type { Explanation, Link, Span } from '../../lib/packet-explain';
import { type Arc, COVERS, type MapRow, type PacketMap, arcLabels, fieldLabel, layoutMap, placeBeside } from '../../lib/packet-map';
import type { Mirror } from '../../lib/packet-mirror';
import { svg } from '../../lib/svg';

// Labels are 12px at every width: the map is read by people learning it, often on a phone.
const LABEL_SIZE = 12;
// Label widths, measured in the map's own type.
let ruler: CanvasRenderingContext2D | null = null;
export function measure(text: string): number {
	if (!ruler) {
		ruler = document.createElement('canvas').getContext('2d');
		if (ruler) ruler.font = `${LABEL_SIZE}px ${getComputedStyle(document.body).fontFamily}`;
	}
	return ruler ? ruler.measureText(text).width : text.length * (LABEL_SIZE * 0.6);
}

// The arcs and brackets need room above the byte bar, its byte numbers a line under it, and
// each layer a row under them. The arcs rise at most `LIFT`, leaving a line over them for
// the names of the fields that say what comes next.
const BAR = 54;
const LIFT = 38;
const BAR_HEIGHT = 12;
const OFFSETS = BAR + BAR_HEIGHT + 12;
// Where a bracket's line runs, with its byte count above it.
const BRACKET = BAR - 12;
const ROW = 26;
const FIRST_ROW = OFFSETS + 4;
// The room after the bar for the dashed end of what runs past the capture.
const TAIL = 16;
// For a reply, its request's map beside it (or above it, where two would not fit), each
// named in a line over it.
const NAME = 16;
const MIN_COLUMN = 360;
const GAP = 32;

// Whether two maps fit side by side.
export const fitsPair = (width: number) => width >= 2 * MIN_COLUMN + GAP;

// What one packet's map shows. `link` is the sentence drawn with its arcs or brackets; `marks`,
// fields marked without them (what a reply repeats, in both packets). Only the map of the packet
// whose sentences these are (`own`) carries its layers, so the pointer finds nothing in the
// request's.
interface Shown {
	packet: Packet;
	explained: Explanation;
	link: Link | null;
	marks: Span[] | null;
	own: boolean;
}

interface Drawn {
	map: PacketMap;
	height: number;
}

const middle = (a: number, b: number) => (a + b) / 2;
const middleOf = (map: PacketMap, span: Span) => middle(map.x(span.start), map.x(span.end));

// Data drawn against the end of the bar, where what runs past the capture goes on, dashed.
const atEnd = (map: PacketMap, size: number, x: number) => Math.abs(x - map.x(size)) < 1;

// The bar with a tick where each header starts, broken by a slanted gap where data is drawn
// shorter than it is, and the byte numbers under it.
function drawBar(map: PacketMap, size: number, own: boolean): SVGElement[] {
	const left = map.x(0);
	const top = BAR - 1.5;
	const bottom = BAR + BAR_HEIGHT + 1.5;
	return [
		svg('rect', { class: own ? 'byte-track' : 'byte-track still', x: left, y: BAR, width: map.x(size) - left, height: BAR_HEIGHT }),
		...map.ticks.map((x) => svg('line', { class: 'tick', x1: x, x2: x, y1: BAR, y2: BAR + BAR_HEIGHT })),
		...map.breaks.flatMap((b) => [
			svg('path', { class: 'break-gap', d: `M ${b - 4} ${top} H ${b + 1} L ${b + 4} ${bottom} H ${b - 1} Z` }),
			svg('path', { class: 'break', d: `M ${b - 4} ${top} L ${b - 1} ${bottom} M ${b + 1} ${top} L ${b + 4} ${bottom}` }),
		]),
		...map.offsets.map((o) => svg('text', { class: 'offset', x: o.x, y: OFFSETS, 'text-anchor': o.anchor }, String(o.byte))),
	];
}

const carriesBytes = (row: MapRow) => !!row.payload && row.payload[1] > row.payload[0];

let clips = 0;

// One header's row: its block and name, the line for the bytes it carries, and in it the fields
// marked. `sayCarries`: name that line, which only the first is, so the lines under it read the
// same way.
function drawRow({ packet, link, marks, own }: Shown, map: PacketMap, row: MapRow, y: number, width: number, defs: SVGDefsElement, sayCarries: boolean): SVGGElement {
	const layer = packet.layers[row.layer];
	const spans = marks ? marks.filter((span) => span.start >= layer.start && span.end <= layer.end) : link && row.layer === link.layer ? [link.from] : [];
	const on = link ? row.layer === link.layer || row.layer === link.target : spans.length > 0;
	const group = svg('g', { class: `row ${row.role}${on ? ' on' : ''}${own ? '' : ' still'}`, ...(own ? { 'data-layer': row.layer } : {}) });
	const [headStart, headEnd] = row.header;
	group.append(svg('rect', { class: 'head', x: headStart, y: y + 3, width: Math.max(1, headEnd - headStart), height: 18 }));
	if (row.payload && carriesBytes(row)) {
		const [from, to] = row.payload;
		group.append(
			svg('line', { class: 'carry', x1: from, x2: to, y1: y + 20.5, y2: y + 20.5 }),
			// A layer the capture cut short has no end mark: its line goes on, dashed, past the bar.
			row.cut && atEnd(map, packet.bytes.length, to)
				? svg('line', { class: 'carry beyond', x1: to + 2, x2: to + TAIL - 2, y1: y + 20.5, y2: y + 20.5 })
				: svg('line', { class: 'carry', x1: to - 0.5, x2: to - 0.5, y1: y + 15, y2: y + 21 }),
		);
	}

	let label = { class: row.label.inside ? 'name' : 'name out', x: row.label.x, y: y + 16, 'text-anchor': row.label.anchor };
	const boxes = spans.map((span) => ({ x: map.x(span.start), y: y + 3, width: Math.max(2, map.x(span.end) - map.x(span.start)), height: 18 }));
	const from = boxes[0] ?? null;
	// A marked field too narrow to show the letters over it: the name moves beside the row.
	const nameWidth = measure(row.name);
	if (from && row.label.inside && from.width < 14 && from.x < row.label.x + nameWidth && from.x + from.width > row.label.x) {
		const after = headEnd + 5 + nameWidth <= width - 1;
		label = { class: 'name out', x: after ? headEnd + 5 : headStart - 5, y: y + 16, 'text-anchor': after ? 'start' : 'end' };
	}
	group.append(svg('text', label, row.name));

	// The stretch of the row the block and its name take, for what goes beside them.
	let taken: [number, number] = [headStart, headEnd];
	const take = (anchor: 'start' | 'end', x: number, wide: number) => (taken = anchor === 'start' ? [taken[0], x + wide] : [x - wide, taken[1]]);
	if (label.class === 'name out') take(label['text-anchor'], label.x, nameWidth);
	// The marked field, named and valued beside its row.
	if (from && link) {
		const named = fieldLabel(packet, link);
		const said = placeBeside(named.text, taken, measure, width, 1, 1);
		if (said) {
			group.append(svg('text', { class: named.warn ? 'field-label warn' : 'field-label', x: said.x, y: y + 16, 'text-anchor': said.anchor }, said.text));
			take(said.anchor, said.x, measure(said.text));
		}
	}
	if (sayCarries && row.payload) {
		const words = `carries ${plural(row.carries, 'byte')}`;
		const right = row.payload[1] - 5;
		if (right - measure(words) >= taken[1] + 8) group.append(svg('text', { class: 'carries', x: right, y: y + 16, 'text-anchor': 'end' }, words));
	}

	// The field a chosen sentence is about. Where it lies under the name, the name is
	// drawn again over it in the page's color, clipped to the field, so it stays readable.
	for (const box of boxes) {
		const id = `map-clip-${++clips}`;
		defs.append(svg('clipPath', { id }, svg('rect', box)));
		const over = svg('g', { 'clip-path': `url(#${id})` }, svg('rect', { class: 'from', ...box }));
		if (label.class === 'name') over.append(svg('text', { ...label, class: 'name over' }, row.name));
		group.append(over);
	}
	return group;
}

// A box over a stretch of the bar, a little taller than it for the field itself.
function drawSpan(map: PacketMap, { start, end }: Span, kind: 'from' | 'to') {
	const [y, height] = kind === 'from' ? [BAR - 2, BAR_HEIGHT + 4] : [BAR, BAR_HEIGHT];
	return svg('rect', { class: kind, x: map.x(start), y, width: Math.max(2, map.x(end) - map.x(start)), height });
}

// From a field to what it names: a small square bracket where they are next to each other, else a
// curve, whose top is three quarters of its lift.
const NEAR = 24;
const liftOf = (span: number) => Math.min(LIFT, 12 + span / 3);
const arcPath = (from: number, to: number) => {
	const span = Math.abs(to - from);
	if (span < NEAR) return `M ${from} ${BAR - 2} V ${BAR - 8} H ${to} V ${BAR}`;
	const top = BAR - liftOf(span);
	return `M ${from} ${BAR - 2} C ${from} ${top} ${to} ${top} ${to} ${BAR}`;
};
const arcTop = (from: number, to: number) => {
	const span = Math.abs(to - from);
	return span < NEAR ? BAR - 8 : BAR - 0.75 * liftOf(span);
};

// With no sentence chosen, the chain of fields that say what comes next, each named over its arc
// where the name fits. An arc with no field to name (VXLAN's whole header) still keeps labels off
// it.
function drawChain({ packet, explained }: Shown, map: PacketMap, width: number): SVGElement[] {
	const arcs = explained.links
		.filter((l) => l.kind === 'next' && l.target !== undefined)
		.map((next): Arc => {
			const from = middleOf(map, next.from);
			const to = map.x(packet.layers[next.target!].start) + 1;
			return { name: next.fields[0] ?? '', from, to, top: arcTop(from, to) };
		});
	const labels = arcLabels(arcs, measure, width);
	// An arc whose name had no room is named under the pointer, on a wider line that catches it.
	const unnamed = arcs.filter((a) => a.name && !labels.some((l) => Math.abs(l.x - middle(a.from, a.to)) < 0.5));
	return [
		...arcs.map((a) => svg('path', { class: 'arc idle', d: arcPath(a.from, a.to) })),
		...labels.map((l) => svg('text', { class: 'arc-label', x: l.x, y: l.y, 'text-anchor': 'middle' }, l.text)),
		...unnamed.map((a) => svg('path', { class: 'arc-hit', d: arcPath(a.from, a.to) }, svg('title', {}, a.name))),
	];
}

// A bracket over each range a field counts or covers, the widest with its size, and a stem from
// the field up to the bracket it belongs to.
function drawBrackets({ packet }: Shown, map: PacketMap, link: Link, width: number): SVGElement[] {
	const out: SVGElement[] = [];
	const spans = link.to.map((span) => ({ span, a: map.x(span.start), b: map.x(span.end) }));
	const last = spans[spans.length - 1];
	// Ranges side by side (a checksum's addresses and its segment) keep a gap between them.
	const inset = spans.length > 1 ? 2.5 : 0.75;
	for (const { span, a, b } of spans) {
		const rise = `M ${a + inset} ${BAR - 1} V ${BRACKET}`;
		// A length that counts bytes the capture does not hold: its bracket runs on, dashed,
		// past the bar's end, and its size says how many are missing.
		if (link.beyond && span === last.span && atEnd(map, packet.bytes.length, b))
			out.push(svg('path', { class: 'arc', d: `${rise} H ${b}` }), svg('path', { class: 'arc beyond', d: `M ${b + 2} ${BRACKET} H ${b + TAIL - 2}` }));
		else out.push(svg('path', { class: 'arc', d: `${rise} H ${b - inset} V ${BAR - 1}` }));
	}

	const widest = spans.reduce((w, s) => (s.b - s.a > w.b - w.a ? s : w));
	const beyond = widest === last ? (link.beyond ?? 0) : 0;
	const counted = plural(widest.span.end - widest.span.start + beyond, 'byte');
	const words = beyond ? `${counted}, ${beyond} past the end` : counted;
	const half = measure(words) / 2;
	const mid = Math.max(half, Math.min(width - half, middle(widest.a, widest.b)));
	out.push(svg('text', { class: 'span-size', x: mid, y: BRACKET - 4, 'text-anchor': 'middle' }, words));

	const stem = middleOf(map, link.from);
	const away = (s: { a: number; b: number }) => Math.min(Math.abs(stem - s.a), Math.abs(stem - s.b));
	const near = spans.find((s) => stem >= s.a && stem <= s.b) ?? spans.reduce((n, s) => (away(s) < away(n) ? s : n));
	const reach = stem < near.a ? near.a + inset : stem > near.b ? near.b - inset : stem;
	out.push(svg('path', { class: 'arc', d: `M ${stem} ${BAR - 2} V ${BRACKET}${reach === stem ? '' : ` H ${reach}`}` }));
	return out;
}

// One packet's map, drawn into `g` at `width`: its bar, byte numbers, rows and arcs.
function drawMap(g: SVGGElement, defs: SVGDefsElement, shown: Shown, width: number): Drawn {
	const { packet, explained, link, marks, own } = shown;
	const size = packet.bytes.length;
	const map = layoutMap(explained, size, width, measure, 1, runsPastEnd(explained) ? TAIL : 1);
	const firstCarrier = map.rows.findIndex(carriesBytes);
	g.append(...drawBar(map, size, own), ...map.rows.map((row, i) => drawRow(shown, map, row, FIRST_ROW + i * ROW, width, defs, i === firstCarrier)));
	if (marks) g.append(...marks.map((span) => drawSpan(map, span, 'from')));
	else if (!link) g.append(...drawChain(shown, map, width));
	else {
		g.append(...link.to.map((span) => drawSpan(map, span, 'to')), drawSpan(map, link.from, 'from'));
		if (COVERS.has(link.kind) && link.to.length) g.append(...drawBrackets(shown, map, link, width));
		else g.append(...link.to.map((span) => svg('path', { class: 'arc', d: arcPath(middleOf(map, link.from), middleOf(map, span)) })));
	}
	return { map, height: FIRST_ROW + map.rows.length * ROW };
}

// Whether a length counts bytes past the end of the capture, which leaves room after the bar for a
// dashed end that says the bytes go on.
export const runsPastEnd = (x: Explanation) => x.envelopes.some((e) => e.cut) || x.links.some((l) => l.beyond);

// A packet's drawing, and where its own map is in it, for finding the field under the pointer.
export interface Drawing {
	root: SVGSVGElement;
	map: PacketMap;
	placed: { dx: number; dy: number; width: number };
}

export interface Subject {
	packet: Packet;
	n: number; // its number in the list
	explained: Explanation;
}

function frame() {
	const defs = svg('defs');
	const own = svg('g');
	const root = svg('svg', { 'aria-hidden': 'true' }, defs, own);
	const size = (width: number, height: number) => {
		for (const [name, value] of Object.entries({ width, height, viewBox: `0 0 ${width} ${height}` })) root.setAttribute(name, String(value));
	};
	return { root, defs, own, size };
}

export function drawPacket(self: Subject, width: number, link: Link | null): Drawing {
	const { root, defs, own, size } = frame();
	const { map, height } = drawMap(own, defs, { ...self, link, marks: null, own: true }, width);
	size(width, height);
	return { root, map, placed: { dx: 0, dy: 0, width } };
}

// A reply with the request it answers: side by side where both fit, the request's map above the
// reply's where they do not, each named over it. `repeated`: what a chosen sentence says the reply
// repeats, marked in both.
export function drawPair(self: Subject, request: Subject, width: number, link: Link | null, repeated: Mirror | undefined): Drawing {
	const { root, defs, own, size } = frame();
	const side = fitsPair(width);
	const column = side ? (width - GAP) / 2 : width;
	const theirs = svg('g', { transform: `translate(0 ${NAME})` });
	root.append(theirs);
	const before = drawMap(theirs, defs, { ...request, link: null, marks: repeated ? repeated.pairs.map((pair) => pair.request) : null, own: false }, column);
	const placed = { dx: side ? column + GAP : 0, dy: side ? NAME : NAME + before.height + NAME, width: column };
	own.setAttribute('transform', `translate(${placed.dx} ${placed.dy})`);
	const after = drawMap(own, defs, { ...self, link: repeated ? null : link, marks: repeated ? repeated.pairs.map((pair) => pair.reply) : null, own: true }, column);
	root.append(
		svg('text', { class: 'map-name', x: 1, y: NAME - 3 }, `packet ${request.n}, the request`),
		svg('text', { class: 'map-name', x: placed.dx + 1, y: placed.dy - 3 }, `packet ${self.n}, this reply`),
	);
	// Side by side, a line from each repeated field in the request to the same bytes in the
	// reply; swapped ones cross. Stacked, the line would run through the request's rows,
	// so the marks alone show it.
	if (repeated && side) {
		const y = NAME + BAR - 2;
		const top = NAME + BAR - LIFT;
		for (const pair of repeated.pairs) {
			const a = middleOf(before.map, pair.request);
			const b = placed.dx + middleOf(after.map, pair.reply);
			root.append(svg('path', { class: 'arc', d: `M ${a} ${y} C ${a} ${top} ${b} ${top} ${b} ${y}` }));
		}
	}
	size(width, side ? NAME + Math.max(before.height, after.height) : placed.dy + after.height);
	return { root, map: after.map, placed };
}

// Whether a point is on the bar, in a map's own coordinates.
export const onBar = (y: number) => y >= BAR - 2 && y <= BAR + BAR_HEIGHT + 2;

// What the map shows, for the legend above the packets: a sample of each mark, as the home page's
// key draws its arcs.
const swatch = (...shapes: SVGElement[]) => svg('svg', { class: 'swatch', viewBox: '0 0 32 14', 'aria-hidden': 'true' }, ...shapes);
export const LEGEND: [sample: () => SVGSVGElement, name: string, words: string][] = [
	[
		() => swatch(svg('rect', { class: 'byte-track', x: 0.5, y: 4.5, width: 31, height: 6 }), svg('line', { class: 'tick', x1: 12, x2: 12, y1: 4.5, y2: 10.5 })),
		'The bar',
		'is the whole packet, numbered in bytes where each header starts.',
	],
	[
		() =>
			swatch(
				svg('rect', { class: 'head', x: 0.5, y: 2.5, width: 11, height: 9 }),
				svg('line', { class: 'carry', x1: 11.5, x2: 31.5, y1: 11, y2: 11 }),
				svg('line', { class: 'carry', x1: 31, x2: 31, y1: 8, y2: 11.5 }),
			),
		'A row',
		'is one header, drawn where its bytes are, with a line for the bytes it carries.',
	],
	[() => swatch(svg('path', { class: 'arc', d: 'M 3 13 C 3 2 29 2 29 13' })), 'An arc', 'points from a field to the header or field it names.'],
	[() => swatch(svg('path', { class: 'arc', d: 'M 2 13 V 4 H 30 V 13' })), 'A bracket', 'covers the bytes a length counts or a checksum checks.'],
];
