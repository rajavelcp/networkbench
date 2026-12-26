// The drawing of an OSPF area: each router and LAN at its cost from the root.

import { make, scrollRegion } from '../../lib/dom';
import { type GraphLayout, NODE } from '../../lib/ospf/view';
import { svg } from '../../lib/svg';

const classes = (...names: (string | false)[]) => names.filter(Boolean).join(' ');

export function drawGraph(g: GraphLayout): HTMLElement {
	// The tree over the links it does not use, and the chosen path over both, as branches share a line.
	const rank = (e: GraphLayout['edges'][number]) => (e.onPath ? 2 : e.tree ? 1 : 0);
	const edges = [...g.edges].sort((a, b) => rank(a) - rank(b)).map((e) => {
		const [start, ...rest] = e.curve.map((p) => `${p.x},${p.y}`);
		return svg('path', {
			d: `M${start} C${rest.join(' ')}`,
			class: classes('edge', e.tree && 'tree', e.onPath && 'on-path', e.oneWay && 'one-way', e.removed && 'removed'),
		});
	});
	// Costs on top of every line, each on its own link near the end it belongs to.
	const costs = g.edges.flatMap((e) =>
		e.labels.flatMap((at, i) =>
			at && e.costs[i] !== null
				? [svg('text', { x: at.x, y: at.y, class: e.changed[i] ? 'cost changed' : 'cost', 'text-anchor': 'middle', 'dominant-baseline': 'middle' }, String(e.costs[i]))]
				: [],
		),
	);
	const nodes = g.nodes.map((n) => {
		const middle = n.x + g.nodeWidth / 2;
		return svg(
			'g',
			{ class: classes('node', n.kind, n.root && 'root', !n.reached && 'unreached', n.onPath && 'on-path', n.removed && 'removed') },
			svg('rect', { x: n.x, y: n.y, width: g.nodeWidth, height: NODE.height, rx: n.kind === 'network' ? NODE.height / 2 : 3 }),
			svg('text', { x: middle, y: n.y + 17, class: 'name', 'text-anchor': 'middle' }, n.label),
			svg('text', { x: middle, y: n.y + 33, class: 'sub', 'text-anchor': 'middle' }, n.sub),
		);
	});
	return scrollRegion(make('div', 'graph-box', svg('svg', { viewBox: `0 0 ${g.width} ${g.height}`, width: g.width, height: g.height, class: 'graph', 'aria-hidden': 'true' }, ...edges, ...costs, ...nodes)), 'Drawing of the area');
}

// What the drawing's marks mean, naming only those it has.
export function graphLegend(g: GraphLayout): HTMLElement {
	const removed = [...g.edges, ...g.nodes].some((part) => part.removed);
	const changedCost = g.edges.some((e) => e.changed.some(Boolean));
	return make(
		'p',
		'hint legend',
		`Each router and LAN at its cost from the root; solid lines are the shortest-path tree, faint ones links it does not use, dashed ones listed by one end only${removed ? ', red dashed ones and boxes taken away' : ''}. Each number is that end’s cost for the link${changedCost ? ', in bold where it was changed' : ''}.`,
	);
}
