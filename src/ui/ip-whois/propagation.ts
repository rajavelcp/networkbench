// The route propagation section of IP WHOIS: the graph of who hands a prefix's routes to whom, as
// a drawing and a table.

import { type Cell, make, retryButton, scrollRegion, table } from '../../lib/dom';
import { BOX, type FamilyGraph, type RoutePath, buildPropagation, layoutGraph, shortName } from '../../lib/propagation';
import { ripestat } from '../../lib/ripestat';
import { describeFailure } from '../../lib/service';
import { svg } from '../../lib/svg';
import { asLink, familyTabs, holderOfAs, knowHolder, prefixesInline } from './shared';

// Each place a holder's name shows, filled in when the name arrives.
type NameSlots = Map<number, ((holder: string) => void)[]>;
const slot = (slots: NameSlots, asn: number, fill: (holder: string) => void) => slots.set(asn, [...(slots.get(asn) ?? []), fill]);

// An AS in column 1 seen only through its own RIS session: it peers with the origin, and
// whether it passes the routes on is not seen.
const ownViewOnly = (g: FamilyGraph, asn: number) => {
	const n = g.nodes.find((x) => x.asn === asn);
	return !!n && n.column === 1 && n.ownView === n.paths;
};

function drawGraph(g: FamilyGraph, slots: NameSlots): SVGElement {
	const layout = layoutGraph(g);
	const pad = 8;
	const out = svg('svg', {
		viewBox: `${-pad} ${-pad} ${layout.width + 2 * pad} ${layout.height + 2 * pad}`,
		width: layout.width + 2 * pad,
		height: layout.height + 2 * pad,
		role: 'img',
		'aria-label': `Route propagation graph, IPv${g.family}. The table under it lists the same.`,
	});
	const boxOf = new Map(layout.boxes.filter((b) => b.asn !== null).map((b) => [b.asn!, b]));
	for (const { edge, width, d } of layout.links) {
		const to = boxOf.get(edge.to)!;
		const [x, y] = [to.x, to.y + BOX.height / 2];
		out.append(
			svg(
				'g',
				{ class: ownViewOnly(g, edge.to) ? 'link own' : 'link' },
				svg('title', {}, `AS${edge.from} to AS${edge.to}: ${edge.paths.toLocaleString('en')} paths, from ${edge.peers.toLocaleString('en')} RIS peers`),
				svg('path', { d, 'stroke-width': width }),
				svg('polygon', { points: `${x},${y} ${x - 8},${y - 4.5} ${x - 8},${y + 4.5}` }),
			),
		);
	}
	const mid = (x: number) => x + BOX.width / 2;
	for (const box of layout.boxes) {
		if (box.asn === null) {
			const rest = g.others.find((o) => o.column === box.column)!;
			out.append(
				svg(
					'g',
					{ class: 'node rest' },
					svg('rect', { x: box.x, y: box.y, width: BOX.width, height: BOX.height, rx: 6 }),
					svg('text', { class: 'name', x: mid(box.x), y: box.y + 19 }, `${rest.ases.toLocaleString('en')} other AS${rest.ases === 1 ? '' : 'es'}`),
					svg('text', { class: 'name', x: mid(box.x), y: box.y + 35 }, `${rest.paths.toLocaleString('en')} paths`),
				),
			);
			continue;
		}
		const asn = box.asn;
		const title = svg('title', {}, `AS${asn}`);
		const name = svg('text', { class: 'name', x: mid(box.x), y: box.y + 35 });
		out.append(
			svg(
				'g',
				{ class: `node${box.column === 0 ? ' origin' : ''}${ownViewOnly(g, asn) ? ' own' : ''}`, 'data-asn': asn },
				title,
				svg('rect', { x: box.x, y: box.y, width: BOX.width, height: BOX.height, rx: 6 }),
				svg('text', { class: 'asn', x: mid(box.x), y: box.y + 18 }, `AS${asn}`),
				name,
			),
		);
		slot(slots, asn, (holder) => {
			title.textContent = `AS${asn} ${holder}`;
			name.textContent = shortName(holder);
		});
	}
	return out;
}

// The same graph as a table, with the links the drawing leaves out (within a column or back).
function graphTable(g: FamilyGraph, slots: NameSlots) {
	const rows: Cell[][] = g.nodes.map((n) => {
		const name = make('span', '', '–');
		slot(slots, n.asn, (holder) => (name.textContent = holder));
		const from = g.edges.filter((e) => e.to === n.asn);
		const own = ownViewOnly(g, n.asn) ? make('span', 'muted', `${from.length ? '; ' : ''}seen only as a RIS peer`) : '';
		const got = n.column === 0 ? 'Origin' : make('span', '', ...from.flatMap((e, i) => [i ? ', ' : '', `AS${e.from} (${e.paths.toLocaleString('en')})`]), own);
		const share = Math.round((100 * n.paths) / g.paths);
		return [asLink(n.asn), [name, 'wrap-any'], [String(n.column), 'num'], got, [`${n.paths.toLocaleString('en')} (${share}%)`, 'num']];
	});
	for (const o of g.others) rows.push([make('span', 'muted', `${o.ases.toLocaleString('en')} other ASes`), '', [String(o.column), 'num'], '', [o.paths.toLocaleString('en'), 'num']]);
	return table(['AS', 'Holder', 'Hop', 'Gets routes from (paths)', 'Paths'], rows, ['', '', 'num', '', 'num'], { stack: true });
}
const SKIPPED: Record<string, string> = { 'other-origin': 'from another origin AS', 'not-asn': 'with an AS set', loop: 'with a loop', empty: 'with no AS' };

// prefixes: what bgp-state is asked for. origin: an AS lookup's own AS; paths from other origins
// are left out. totals: how many prefixes the AS announces per family. known: names at hand.
export function propagationSection(prefixes: string[], { origin, totals, known }: { origin?: number; totals?: Record<4 | 6, number>; known: [number, string][] }) {
	const body = make('div', 'propagation');
	const section = make('section', '', make('h2', '', 'Route propagation'), body);
	section.dataset.filter = 'propagation';
	for (const [asn, holder] of known) knowHolder(asn, holder);

	const load = async () => {
		body.replaceChildren(make('p', 'note', 'Asking RIPEstat for the paths…'));
		try {
			const data = await ripestat('bgp-state', prefixes.join(','), { timeout: 20000 });
			const routes: RoutePath[] = (data.bgp_state ?? []).map((r: { target_prefix: string; source_id: string; path: unknown[] }) => ({ prefix: r.target_prefix, peer: r.source_id, path: r.path }));
			const result = buildPropagation(routes, { origin });
			const graphs = [result.v4, result.v6].filter((g): g is FamilyGraph => !!g && g.paths > 0);
			if (!graphs.length) {
				body.replaceChildren(make('p', 'note warn', 'No RIS peer has a path to it right now.'));
				return;
			}
			const slots: NameSlots = new Map();
			const panels = graphs.map((g): [string, HTMLElement] => {
				const total = totals?.[g.family];
				const what =
					total === undefined
						? ' to '
						: g.prefixes.length < total
							? ` to the ${g.prefixes.length} largest of its ${total.toLocaleString('en')} IPv${g.family} prefixes: `
							: total === 1
								? ` to its IPv${g.family} prefix, `
								: ` to all ${total} of its IPv${g.family} prefixes: `;
				const panel = make(
					'div',
					'',
					make('p', 'caption', `${g.paths.toLocaleString('en')} paths from ${g.peers.toLocaleString('en')} RIS peers${what}`, prefixesInline(g.prefixes), '.'),
					g.notes.length ? make('ul', 'path-notes', ...g.notes.map((n) => make('li', '', n.text))) : '',
					scrollRegion(make('div', 'graph breakout', drawGraph(g, slots)), `Route propagation drawing, IPv${g.family}`),
				);
				if (g.skipped.length)
					panel.append(make('p', 'legend', `Left out: ${g.skipped.map((s) => `${s.paths.toLocaleString('en')} ${s.paths === 1 ? 'path' : 'paths'} ${SKIPPED[s.reason]}`).join(', ')}.`));
				panel.append(make('details', 'raw', make('summary', '', 'As a table'), graphTable(g, slots)));
				return [`IPv${g.family}`, panel];
			});
			body.replaceChildren(
				...(panels.length > 1 ? [familyTabs(panels)] : []),
				...panels.map(([, panel]) => panel),
				make(
					'p',
					'legend',
					'Read from left to right: the origin, the networks it hands its routes to, and the networks they hand them to. The thicker a line, the more paths run through it. A dashed box is a network seen only through its own session with RIPE RIS: it peers with the origin, and whether it passes the routes on is not seen. This is what the RIS route collectors see, so a link that none of their peers sees does not show.',
				),
			);
			for (const [asn, fills] of slots) holderOfAs(asn).then((holder) => holder && fills.forEach((fill) => fill(holder)));
		} catch (error) {
			console.error('Route propagation failed', error);
			body.replaceChildren(make('p', 'note warn', `The graph is missing. ${describeFailure(error)} `, retryButton(load)));
		}
	};
	load();
	return section;
}
