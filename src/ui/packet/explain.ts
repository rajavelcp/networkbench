// A packet's Explain view: sentences on what its bytes say, and a map that marks the bytes a
// sentence is about. A reply comes with the request it answers.

import { make, makeButton } from '../../lib/dom';
import { listed } from '../../lib/format';
import type { Packet } from '../../lib/packet';
import { readBits } from '../../lib/packet-bits';
import { type Envelope, type Explanation, type Link, explain } from '../../lib/packet-explain';
import { fieldNote } from '../../lib/packet-fields';
import { layoutMap, linkAt, readAs } from '../../lib/packet-map';
import { type Mirror, mirror } from '../../lib/packet-mirror';
import { type Drawing, LEGEND, type Subject, drawPacket, drawPair, fitsPair, measure, onBar, runsPastEnd } from './map';
import { fieldValue, hexOf, issueNotes, rangeText, smooth, touch } from './shared';

// What the map shows, said once above the packets rather than under every map: a sample of each
// mark beside its meaning.
export function mapLegend(): HTMLElement {
	const how = touch
		? 'Tap a sentence to mark its bytes on the map, or a field on the map to find its sentence.'
		: 'Point at or click a sentence to mark its bytes on the map, or a field on the map to find its sentence. With the keyboard, Tab reaches a packet’s sentences, the arrow keys move between them, Enter marks one and Escape clears it.';
	return make(
		'div',
		'map-legend',
		make('ul', '', ...LEGEND.map(([sample, name, words]) => make('li', '', sample(), make('span', '', make('b', '', name), ` ${words}`)))),
		make('p', '', how),
	);
}

// A map stays at the top while its sentences scroll when it takes at most 60% of the
// window's height, so a few sentences always show under it. Measured without the packet's
// name and the padding and rule under it, which it has only while it sticks, so the choice
// cannot flip back and forth (a map just under the limit had stopped sticking once they were
// added, then stuck again).
// A reply's map with its request's stacked above it (a narrow screen) never stays: the two
// would take the screen that the sentences need.
function fitMap(map: HTMLElement) {
	const who = map.querySelector<HTMLElement>('.map-who');
	const stacked = map.classList.contains('pair') && !fitsPair(map.clientWidth);
	const style = getComputedStyle(map);
	const own = map.offsetHeight - (who?.offsetHeight ?? 0) - parseFloat(style.paddingBottom) - parseFloat(style.borderBottomWidth);
	map.classList.toggle('sticks', !stacked && own <= innerHeight * 0.6);
}
const mapSizes = new ResizeObserver((entries) => entries.forEach((e) => fitMap(e.target as HTMLElement)));
addEventListener('resize', () => document.querySelectorAll<HTMLElement>('.results .map').forEach(fitMap));

// The packet a reply answers, and its number in the list.
export interface Request {
	packet: Packet;
	n: number;
}

// The sentences of one packet: its own, then for a reply those on what it repeats from its
// request. A sentence is known by its place in `explained.links`.
interface Sentences {
	explained: Explanation;
	// How many are the packet's own.
	own: number;
	// What a sentence says the reply repeats: its links mark the reply's fields (`from` is the
	// first), and the request's are marked on the request's map.
	repeats: (i: number) => Mirror | undefined;
	mirrors: Mirror[];
}

function readSentences(packet: Packet, request: Request | undefined): Sentences {
	const explained = explain(packet);
	const own = explained.links.length;
	const mirrors = own && request ? mirror(request.packet, packet, request.n) : [];
	const links = [...explained.links, ...mirrors.map((m): Link => ({ kind: 'related', layer: m.layer, fields: [], from: m.pairs[0].reply, to: [], text: m.text }))];
	return { explained: { ...explained, links }, own, repeats: (i) => mirrors[i - own], mirrors };
}

// The sentences of a packet as a list of toggles: choosing one keeps its bytes marked on the map.
// One per packet is in the tab order; the arrow keys move between the others.
function sentenceItem(i: number, { text, flag = '' }: { text: string; flag?: string }) {
	const item = make('div', flag ? `sentence ${flag}` : 'sentence', text);
	item.tabIndex = -1;
	item.setAttribute('role', 'button');
	item.setAttribute('aria-pressed', 'false');
	item.dataset.link = String(i);
	return item;
}

// What each field of a header is for, whatever its value: closed, as the sentences come first.
function everyField({ name, fields }: { name: string; fields: Packet['layers'][number]['fields'] }) {
	return make(
		'details',
		'every',
		make('summary', '', fields.length === 1 ? fields[0].name : `Every field (${fields.length})`),
		make(
			'dl',
			'',
			...fields.flatMap((field) => {
				const note = fieldNote(name, field.name);
				return [make('dt', '', field.name), make('dd', '', fieldValue(field), note && make('span', 'what', note))];
			}),
		),
	);
}

// For each header of a request, the words of its sentences, to find those a reply only repeats:
// known by its name, its role and which one of those it is.
const headerKey = (x: Explanation, e: Envelope) => {
	const alike = x.envelopes.filter((f) => f.name === e.name && f.role === e.role);
	return `${e.name}|${e.role ?? ''}|${alike.indexOf(e)}`;
};
const wordsOf = (links: Link[], layer: number) =>
	links
		.filter((l) => l.layer === layer)
		.map((l) => l.text)
		.join('\n');

// The groups of sentences, one for each header, in the order they are read. `sectionOf` finds a
// header's group, for a row chosen on the map.
function sentenceGroups(packet: Packet, { explained, own, mirrors }: Sentences, request: Request | undefined, theirs: Explanation | null, goTo: (index: number) => void) {
	const sections = new Map<number, HTMLElement>();
	const asBefore = new Map((theirs?.envelopes ?? []).map((e) => [headerKey(theirs!, e), wordsOf(theirs!.links, e.layer)]));
	const ownLinks = explained.links.slice(0, own);
	const groups: HTMLElement[] = [];
	const same: { name: string; section: HTMLElement }[] = [];
	for (const e of explained.envelopes) {
		const items = ownLinks.flatMap((l, i) => (l.layer === e.layer ? [sentenceItem(i, l)] : []));
		const { fields } = packet.layers[e.layer];
		if (!items.length && !fields.length) continue;
		const where = rangeText(e.header.start, e.header.end);
		const section = make(
			'section',
			'group',
			make('h4', '', e.name, make('span', 'range', e.role ? `${e.role}, ${where}` : where)),
			items.length > 0 && make('div', '', ...items),
			fields.length > 0 && everyField({ name: e.name, fields }),
		);
		if (!sections.has(e.layer)) sections.set(e.layer, section);
		if (asBefore.get(headerKey(explained, e)) === wordsOf(ownLinks, e.layer)) same.push({ name: e.role ? `${e.role} ${e.name}` : e.name, section });
		else groups.push(section);
	}
	if (request && mirrors.length) {
		// What the reply repeats from its request, with a way to the request in the list. First, as
		// it is what only a reply has to say.
		const go = makeButton('link-btn', `Go to packet ${request.n}`, () => goTo(request.n - 1));
		groups.unshift(
			make('section', 'group mirrors', make('h4', '', `From packet ${request.n}, the request`, make('span', 'range', go)), make('div', '', ...mirrors.map((m, k) => sentenceItem(own + k, m)))),
		);
	}
	// For a reply, the headers whose sentences read word for word as in its request's: they are
	// folded under one line, so what is new in the reply comes first.
	const fold =
		same.length && request
			? make('details', 'same', make('summary', '', `Explained as in packet ${request.n}: ${listed(same.map((s) => s.name))}`), ...same.map((s) => s.section))
			: null;
	return { nodes: fold ? [...groups, fold] : groups, fold, sectionOf: (layer: number) => sections.get(layer) };
}

// What the bytes of a sentence's field read as. For a field that shares its bytes, the bits split
// into the fields they hold; else, for a field that is whole bytes, the number they make: 01 2a =
// 0x012a = 298.
const readingOf = (packet: Packet, link: Link) => {
	const bits = readBits(packet, link);
	return { bits, number: bits ? null : readAs(packet, link) };
};

// The chosen sentence's bytes, under the map.
function captionOf(packet: Packet, link: Link): HTMLElement {
	const { bits, number } = readingOf(packet, link);
	return make(
		'span',
		'bytes',
		make('span', 'where', `${rangeText(link.from.start, link.from.end)}:`),
		' ',
		make('code', '', hexOf(packet.bytes, link.from)),
		number && make('span', 'reads', ` = ${number}`),
		bits && make('span', 'reads', ' = ', ...bits.groups.flatMap((g, i) => [i ? ' ' : '', make('code', g.marked ? 'bits on' : 'bits', g.bits)]), `: ${bits.words}`),
	);
}

// For fields the reply repeats: their bytes, and where they are in the request.
function repeatedCaption(packet: Packet, { pairs, how }: Mirror, request: Request): HTMLElement {
	return make(
		'span',
		'bytes',
		...pairs.flatMap(({ reply, request: asked }, k) => {
			const there = `packet ${request.n}’s ${rangeText(asked.start, asked.end)}`;
			return [
				k ? '; ' : '',
				make('span', 'where', `${rangeText(reply.start, reply.end)}:`),
				' ',
				make('code', '', hexOf(packet.bytes, reply)),
				make('span', 'reads', how === 'plus one' ? `, ${there} (${hexOf(request.packet.bytes, asked)}) plus one` : `, from ${there}`),
			];
		}),
	);
}

// For a screen reader, what marking a sentence shows on the map.
function saidOf(packet: Packet, link: Link, repeated: Mirror | undefined, request: Request | undefined): string {
	if (repeated)
		return `Marked ${repeated.pairs.map((p) => `${rangeText(p.reply.start, p.reply.end)}, from packet ${request!.n}’s ${rangeText(p.request.start, p.request.end)}`).join('; ')}.`;
	const { bits, number } = readingOf(packet, link);
	const reading = number ? `, which reads as ${number}` : bits ? `, bits ${bits.groups.map((g) => g.bits).join(' ')}: ${bits.words}` : '';
	return `Marked ${rangeText(link.from.start, link.from.end)}: ${hexOf(packet.bytes, link.from)}${reading}.`;
}

// Only what differs from packet to packet; the rest of the key is above the packets.
function mapKey(packet: Packet, x: Explanation, request: Request | null): string {
	return [
		x.envelopes.some((e) => e.role === 'inner') && 'Rows inside the tunnel are named “inner” and have a stronger fill.',
		x.envelopes.some((e) => e.role === 'quoted') && 'Rows named “quoted”, with a dashed edge, are the packet the error quotes.',
		layoutMap(x, packet.bytes.length, 1000, measure).squeezed && 'Data is drawn shorter than it is, where the bar is broken, so the headers stay readable.',
		request &&
			`Packet ${request.n}, the request this packet answers, has its own map beside this one, or above it on a narrow screen; a sentence under “From packet ${request.n}” marks the bytes in both.`,
		runsPastEnd(x) && 'A line or bracket that goes on, dashed, past the bar counts bytes that are not in this packet.',
	]
		.filter(Boolean)
		.join(' ');
}

// The keyboard's way through the sentences: one is in the tab order, and the arrow keys, Home and
// End move between those that can be reached, which leaves out a closed fold's.
function roveSentences(list: HTMLElement, fold: HTMLDetailsElement | null) {
	const order = [...list.querySelectorAll<HTMLElement>('.sentence[data-link]')];
	const rest = (item: HTMLElement) => {
		for (const other of order) other.tabIndex = other === item ? 0 : -1;
	};
	// Closing the fold never leaves the packet's sentences out of the tab order.
	fold?.addEventListener('toggle', () => {
		if (!fold.open && order.some((item) => item.tabIndex === 0 && fold.contains(item))) rest(order[0]);
	});
	return {
		order,
		rest,
		// Whether the key moved the focus from `item`.
		move(key: string, item: HTMLElement): boolean {
			const open = order.filter((other) => !other.parentElement?.closest('details:not([open])'));
			const at = open.indexOf(item);
			const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: open.length - 1 }[key];
			if (to === undefined) return false;
			const target = open[Math.max(0, Math.min(open.length - 1, to))];
			if (target) {
				rest(target);
				target.focus();
			}
			return true;
		},
	};
}

interface Options {
	// This packet's number in the list, and its name.
	n: number;
	title: string;
	// For a reply, the packet it answers, drawn beside the reply's map with the fields the reply
	// repeats from it.
	request?: Request;
	// Open with a sentence marked, so a first look shows what a sentence does.
	preset?: boolean;
	goTo: (index: number) => void;
	// Tells a screen reader.
	announce: (text: string) => void;
}

export function explainView(packet: Packet, { n, title, request, preset = false, goTo, announce }: Options): HTMLElement[] {
	const sentences = readSentences(packet, request);
	const { explained, own, mirrors, repeats } = sentences;
	const { links } = explained;
	if (!own) return [make('p', 'note', 'There is nothing to explain in this packet: none of its headers could be read.')];
	const self: Subject = { packet, n, explained };
	// The request, when its map goes beside this one.
	const asked: Subject | null = request && mirrors.length ? { ...request, explained: explain(request.packet) } : null;

	// The map: which packet it is (shown while it stays at the top), the drawing, and the
	// chosen sentence with its bytes, so the mark always has its words beside it.
	const art = make('div', 'map-art');
	const who = make('p', 'map-who', title);
	who.setAttribute('aria-hidden', 'true');
	const caption = make('div', mirrors.length || links.some((l) => readBits(packet, l)) ? 'map-caption long' : 'map-caption');
	const figure = make('div', asked ? 'map pair breakout' : 'map', who, art, caption);
	mapSizes.observe(figure);
	const top = make('div', 'map-top');
	// Shows which packet the map is while it stays at the top and its own heading has gone.
	new IntersectionObserver(([entry]) => figure.classList.toggle('stuck', !entry.isIntersecting && entry.boundingClientRect.top < 0)).observe(top);

	const { nodes, fold, sectionOf } = sentenceGroups(packet, sentences, request, asked && asked.explained, goTo);
	// Arrow keys, Enter and Escape, for a screen reader on the first sentence it reaches.
	const keys = make('span', 'sr-only', 'The arrow keys move between the sentences, Enter marks one on the map and Escape clears it.');
	keys.id = `sentence-keys-${n}`;
	const list = make('div', 'links', keys, ...nodes);
	const { order, rest, move } = roveSentences(list, fold);
	const itemOf = new Map(order.map((item) => [Number(item.dataset.link), item]));
	if (order[0]) {
		order[0].tabIndex = 0;
		order[0].setAttribute('aria-describedby', keys.id);
	}

	// The sentence marked on the map: the one pointed at or focused, else the one chosen.
	let pinned: number | null = null;
	let pointed: number | null = null;
	// The map as last drawn, to find the field under the pointer.
	let drawing: Drawing | null = null;

	function showCaption(active: number | null) {
		if (active === null) {
			caption.replaceChildren(make('span', 'quiet', touch ? 'Tap a sentence to see its bytes here.' : 'Point at or click a sentence to see its bytes here.'));
			return;
		}
		const repeated = repeats(active);
		caption.replaceChildren(repeated && request ? repeatedCaption(packet, repeated, request) : captionOf(packet, links[active]));
		if (active === pinned) caption.append(makeButton('link-btn', 'Clear', () => pin(pinned)));
	}

	function render() {
		const active = pointed ?? pinned;
		for (const [i, item] of itemOf) {
			item.classList.toggle('on', i === active);
			item.setAttribute('aria-pressed', String(i === pinned));
		}
		showCaption(active);
		const width = art.clientWidth;
		if (!width) return;
		// A sentence brought into view by the keyboard stops below the map that stays at the top.
		list.style.setProperty('--map-h', `${figure.offsetHeight + 8}px`);
		const link = active === null ? null : links[active];
		if (asked) {
			// The pair is wider than the text, so its caption is lined up with the text again.
			const shift = top.getBoundingClientRect().left - figure.getBoundingClientRect().left;
			caption.style.marginLeft = `${Math.max(0, shift)}px`;
			caption.style.maxWidth = `${top.clientWidth}px`;
			drawing = drawPair(self, asked, width, link, active === null ? undefined : repeats(active));
		} else drawing = drawPacket(self, width, link);
		art.replaceChildren(drawing.root);
	}

	const point = (i: number | null) => {
		pointed = i;
		render();
	};
	const pin = (i: number | null) => {
		pinned = i === pinned ? null : i;
		render();
		announce(pinned === null ? 'Mark cleared.' : saidOf(packet, links[pinned], repeats(pinned), request));
	};

	const sentenceAt = (event: Event) => {
		const item = (event.target as Element).closest<HTMLElement>('.sentence[data-link]');
		return item ? Number(item.dataset.link) : null;
	};
	list.addEventListener('pointerover', (event) => point(sentenceAt(event)));
	list.addEventListener('pointerleave', () => point(null));
	list.addEventListener('focusin', (event) => {
		const i = sentenceAt(event);
		if (i !== null) rest(itemOf.get(i)!);
		point(i);
	});
	list.addEventListener('focusout', () => point(null));
	// A click or tap keeps the sentence marked after the pointer leaves.
	list.addEventListener('click', (event) => {
		const i = sentenceAt(event);
		if (i !== null) pin(i);
	});
	list.addEventListener('keydown', (event) => {
		const i = sentenceAt(event);
		if (i === null) return;
		if (move(event.key, itemOf.get(i)!)) event.preventDefault();
		else if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			pin(i);
		} else if (event.key === 'Escape' && pinned !== null) {
			event.preventDefault();
			pin(pinned);
		}
	});

	// The field under the pointer leads to its sentence: on the bar, any layer's field; in a
	// row, that layer's.
	const under = (event: MouseEvent): { link: number | null; layer: number | null } | null => {
		if (!drawing) return null;
		const { root, map, placed } = drawing;
		const box = root.getBoundingClientRect();
		const x = event.clientX - box.left - placed.dx;
		if (x < -6 || x > placed.width + 6) return null;
		if (onBar(event.clientY - box.top - placed.dy)) return { link: linkAt(explained, map, null, x), layer: null };
		const row = (event.target as Element).closest<SVGGElement>('g[data-layer]');
		if (!row) return null;
		const layer = Number(row.dataset.layer);
		return { link: linkAt(explained, map, layer, x), layer };
	};
	art.addEventListener('click', (event) => {
		const at = under(event);
		if (!at) return;
		// Where no sentence starts from a field there, a row leads to its layer's first sentence.
		const first = at.link ?? links.findIndex((l) => l.layer === at.layer);
		if (first < 0 && at.layer === null) return;
		pinned = first >= 0 ? first : null;
		pointed = null;
		render();
		const target = first >= 0 ? itemOf.get(first) : sectionOf(at.layer!);
		// The fold it may be in is opened before it is brought into view.
		if (fold && target && fold.contains(target)) fold.open = true;
		target?.scrollIntoView({ block: 'nearest', behavior: smooth() });
		if (pinned !== null) announce(`Marked ${rangeText(links[pinned].from.start, links[pinned].from.end)}: ${links[pinned].text}`);
	});
	// Pointing at a field shows its sentence's mark, as pointing at the sentence does.
	if (!touch) {
		art.addEventListener('pointermove', (event) => {
			const at = under(event)?.link ?? null;
			if (at !== pointed) point(at);
		});
		art.addEventListener('pointerleave', () => {
			if (pointed !== null) point(null);
		});
	}

	// An example opens with its first packet's first "what comes next" sentence marked, so the
	// arc, the field and the sentence are seen together before anything is clicked.
	if (preset) pinned = Math.max(0, links.slice(0, own).findIndex((l) => l.kind === 'next'));
	new ResizeObserver(render).observe(art);

	const key = mapKey(packet, explained, asked);
	return [top, figure, ...(key ? [make('p', 'map-key', key)] : []), ...issueNotes(packet), list];
}
