// One packet in the decoder's list: a line that opens on its Fields or its Explain view.

import { make } from '../../lib/dom';
import { pluralCount } from '../../lib/format';
import type { Packet } from '../../lib/packet';
import { type Result as FilterResult, hitWords } from '../../lib/packet-filter';
import { type Request, explainView } from './explain';
import { fieldsView } from './fields';
import { toolLinks } from './handoff';

// Fields or Explain, one choice for every packet.
export type View = 'fields' | 'explain';

export interface RowContext {
	// Seconds since the first packet with a time, and how it relates to others.
	since?: string;
	related: string;
	links: Node | null;
	// For a reply, the request it answers, for Explain.
	request?: Request;
	// Explain opens with a sentence marked: the first packet of an example.
	preset?: boolean;
	goTo: (index: number) => void;
	announce: (text: string) => void;
}

export interface PacketRow {
	item: HTMLDetailsElement;
	show: (view: View) => void;
	// What the display filter said of this packet, or null with no filter.
	setResult: (result: FilterResult | null) => void;
}

// "TCP 51514 → 443 [SYN]", but not "DNS DNS query". A capture that stops inside a header says so,
// rather than naming a protocol the path above it does not reach.
const CUT = /^The capture ends inside the (.+) header/;
function infoOf(packet: Packet): string {
	const proto = packet.path.at(-1) ?? '';
	const cut = packet.issues.map((issue) => CUT.exec(issue.text)).find(Boolean);
	const info = cut ? `Cut off inside the ${cut[1]} header` : packet.info.startsWith(proto.split(' ')[0]) ? packet.info : `${proto} ${packet.info}`;
	// The last word stays with the one before it, so "seq 1" never wraps apart.
	return info
		.trim()
		.replace(/ (?=\S+$)/, '\u00a0')
		.trim();
}

// The line under a packet's info: why the filter cannot tell, or which header matched when the
// packet has more than one that could (a tunnel, or a header quoted in an ICMP error).
function whyText(result: FilterResult | null): string {
	if (!result) return '';
	if (result.match === null) return `Cannot tell: ${result.reasons[0]}`;
	if (!result.match || !result.hits.some((h) => h.role)) return '';
	const hits = result.hits.filter((h) => h.layer >= 0);
	const shown = hits.slice(0, 3).map(hitWords);
	return `Matched ${shown.join('; ')}${hits.length > 3 ? `; and ${hits.length - 3} more` : ''}`;
}

export function packetRow(packet: Packet, index: number, open: boolean, firstView: View, context: RowContext): PacketRow {
	const info = infoOf(packet);
	const title = `Packet ${index + 1}: ${packet.flow || 'Unknown'}`;
	const flagged = packet.issues.find((issue) => issue.kind);
	const badge = flagged && make('span', 'badge warn', 'Check', make('span', 'sr-only', `: ${flagged.text}`));
	if (badge) badge.title = flagged.text;
	// What the filter said of this packet, when that is worth a line.
	const why = make('span', 'why');
	why.hidden = true;
	const time = context.since && make('span', 'time', context.since, make('span', 'sr-only', ' seconds after the first packet'));
	if (time) time.title = 'Seconds since the first packet';
	const body = make('div', 'body', make('h3', 'sr-only', `${title}, ${info}`), context.links);
	const item = make(
		'details',
		'packet',
		make(
			'summary',
			'',
			make('span', 'no', String(index + 1)),
			make('span', 'what', make('span', 'flow', packet.flow || 'Unknown'), make('span', 'info', info), context.related && make('span', 'related', context.related), why),
			make('span', 'side', time, make('span', 'size', badge, ` ${pluralCount(packet.bytes.length, 'byte')}`)),
		),
		body,
	);

	let view = firstView;
	let result: FilterResult | null = null;
	let markMatches = (_: FilterResult | null) => {};
	// The links to the other tools come first in Fields, where an engineer works, and after the
	// sentences in Explain, where they would stand between a learner and the map.
	const build: Record<View, () => Node[]> = {
		fields() {
			const fields = fieldsView(packet, index + 1);
			markMatches = fields.markMatches;
			markMatches(result);
			return [...toolLinks(packet), ...fields.nodes];
		},
		explain() {
			const others = toolLinks(packet);
			return [...explainView(packet, { ...context, n: index + 1, title }), ...(others.length ? [make('div', 'handoff-after', ...others)] : [])];
		},
	};
	const panels: Record<View, HTMLElement> = { fields: make('div', 'view'), explain: make('div', 'view') };
	// A packet is laid out the first time it is opened, so a long capture stays quick, and each
	// view the first time it is shown.
	const draw = () => {
		if (!item.open) return;
		if (!panels.fields.isConnected) body.append(panels.fields, panels.explain);
		panels.fields.hidden = view !== 'fields';
		panels.explain.hidden = view !== 'explain';
		if (!panels[view].childNodes.length) panels[view].append(...build[view]());
	};
	item.addEventListener('toggle', draw);
	item.open = open;
	draw();

	return {
		item,
		show(next) {
			view = next;
			draw();
		},
		setResult(next) {
			result = next;
			item.hidden = result?.match === false;
			item.classList.toggle('unsure', result?.match === null);
			why.textContent = whyText(result);
			why.hidden = !why.textContent;
			why.classList.toggle('cannot', result?.match === null);
			markMatches(result);
		},
	};
}
