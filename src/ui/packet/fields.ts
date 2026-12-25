// A packet's Fields view: its headers one after another with each field's value, then its bytes.

import { copier, facts, make, makeButton, scrollRegion } from '../../lib/dom';
import type { Packet } from '../../lib/packet';
import { explain } from '../../lib/packet-explain';
import { fieldNote } from '../../lib/packet-fields';
import type { Result as FilterResult } from '../../lib/packet-filter';
import { fieldValue, hexText, issueNotes, rangeText, smooth, touch } from './shared';

// The bytes in rows of 16, each tinted by the layer it belongs to, with the text beside them.
function hexDump(packet: Packet, n: number): HTMLElement {
	const owner = new Int16Array(packet.bytes.length).fill(-1);
	packet.layers.forEach((layer, i) => owner.fill(i, layer.start, layer.end));
	const cell = (i: number, text: string, gap = false) => {
		const span = make('span', `b${owner[i] >= 0 && owner[i] % 2 ? ' alt' : ''}${gap ? ' gap' : ''}`, text);
		span.dataset.l = String(owner[i]);
		return span;
	};
	const pre = make('pre', 'dump');
	for (let row = 0; row < packet.bytes.length; row += 16) {
		const bytes = [...packet.bytes.subarray(row, row + 16)];
		pre.append(
			make('span', 'off', row.toString(16).padStart(4, '0')),
			'  ',
			...bytes.map((b, i) => cell(row + i, b.toString(16).padStart(2, '0'), i === 8)),
			' '.repeat((16 - bytes.length) * 3 + (bytes.length <= 8 ? 1 : 0) + 2),
			...bytes.map((b, i) => {
				const span = cell(row + i, b >= 32 && b < 127 ? String.fromCharCode(b) : '.');
				span.classList.add('t');
				return span;
			}),
			'\n',
		);
	}
	return scrollRegion(pre, `Bytes of packet ${n}`);
}

// Marks a field or a layer's heading as matched by the filter, for screen readers too.
function setMatched(element: Element, on: boolean) {
	element.classList.toggle('matched', on);
	const said = element.querySelector(':scope > .matched-said');
	if (on && !said) element.append(make('span', 'sr-only matched-said', ' (matches the filter)'));
	if (!on) said?.remove();
}

// The view, and what marks in it the fields and headers a display filter matched.
export function fieldsView(packet: Packet, n: number): { nodes: Node[]; markMatches: (result: FilterResult | null) => void } {
	const dump = hexDump(packet, n);
	const cells = [...dump.querySelectorAll<HTMLElement>('.b')];
	const bytes = make('section', 'layer', make('h4', '', 'Bytes', make('span', 'range', `tinted by header; ${touch ? 'tap' : 'point at or click'} a header’s name above to mark it`)), dump);
	// Outer and inner, as Explain names them, so a tunnel's two IPv4 headers are told apart.
	const roles = new Map(explain(packet).envelopes.map((e) => [e.layer, e.role]));
	// The layer whose bytes are marked: the one pointed at or focused, else the one chosen.
	let pinned: number | null = null;
	const mark = (layer: number | null) => {
		for (const cell of cells) cell.classList.toggle('hot', layer !== null && cell.dataset.l === String(layer));
	};

	const layers = packet.layers.map((layer, i) => {
		// The name is a button, so a keyboard or a tap can mark the layer's bytes too.
		const name = makeButton('pick-bytes', layer.name, () => {
			pinned = pinned === i ? null : i;
			layers.forEach((l, j) => l.name.setAttribute('aria-pressed', String(j === pinned)));
			mark(pinned);
			// The dump is at the end of the packet, so the marked bytes are brought into view.
			if (pinned !== null) bytes.scrollIntoView({ block: 'nearest', behavior: smooth() });
		});
		name.setAttribute('aria-pressed', 'false');
		name.title = 'Mark its bytes in the dump below';
		name.addEventListener('focus', () => mark(i));
		name.addEventListener('blur', () => mark(pinned));
		const role = roles.get(i);
		const range = rangeText(layer.start, layer.end);
		const heading = make(
			'h4',
			'',
			name,
			make('span', 'range', role ? `${role}, ${range}` : range),
			copier(() => hexText(packet.bytes.subarray(layer.start, layer.end)), 'Copy hex', `of the ${layer.name} header`),
		);
		const list = facts(
			layer.fields.map((field) => {
				const note = fieldNote(layer.name, field.name);
				return [field.name, make('span', '', fieldValue(field), touch ? null : copier(() => field.value, 'Copy', field.name), note && make('span', 'what', note))];
			}),
		);
		const section = make('section', 'layer', heading, list);
		if (!touch) {
			section.addEventListener('pointerenter', () => mark(i));
			section.addEventListener('pointerleave', () => mark(pinned));
		}
		// Each field's label and value, by its name.
		const fields = new Map(layer.fields.map((field, j): [string, Element[]] => [field.name, [list.children[2 * j], list.children[2 * j + 1]]]));
		return { name, heading, fields, section };
	});

	const markMatches = (result: FilterResult | null) => {
		for (const { heading, fields } of layers) for (const element of [heading, ...[...fields.values()].flat()]) setMatched(element, false);
		if (!result?.match) return;
		for (const hit of result.hits) {
			const layer = layers[hit.layer]; // none for a hit on the packet as a whole
			// A field the decoder shows, or else the header it is in.
			const targets = hit.decoderField ? layer?.fields.get(hit.decoderField) : layer && [layer.heading];
			for (const element of targets ?? []) setMatched(element, true);
		}
	};
	return {
		nodes: [make('p', 'path', packet.path.join(' › ') || 'Not decoded'), ...issueNotes(packet), ...layers.map((l) => l.section), bytes],
		markMatches,
	};
}
