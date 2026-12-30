// What the OSPF tool shows of a view: the drawing with its paths, then the routes and the routers.

import { copyButton, focusableTable, make, makeButton, resultHead } from '../../lib/dom';
import { capital } from '../../lib/format';
import { type HopRow, type OspfView, type RouteRow, findingsText } from '../../lib/ospf/view';
import { drawGraph, graphLegend } from './graph';

// The first cell of a row, which heads it.
export function rowHead(content: string | Node, className = '') {
	const th = make('th', className, content);
	th.scope = 'row';
	return th;
}

const note = (m: { text: string; tone?: string }) => make('p', m.tone ? `note ${m.tone}` : 'note', m.text);

const notRead = (v: OspfView): Node[] => (v.notReadNotes.length ? [make('h3', '', 'Not read'), make('ul', 'not-read', ...v.notReadNotes.map((n) => make('li', '', n)))] : []);

// The headline, the drawing, and the paths to the prefix chosen; or why there is none.
export function drawResult(v: OspfView, clearSelected: () => void): Node[] {
	if (v.problems.length) return [...v.problems.map((p) => make('p', 'note bad', p)), ...notRead(v)];
	const parts: Node[] = [];
	if (v.headline) {
		const headline = note(v.headline);
		headline.classList.add('headline');
		parts.push(resultHead(copyButton(() => findingsText(v), 'Copy findings')), make('div', 'messages', headline, ...v.messages.map(note)));
	}
	if (v.graph) parts.push(drawGraph(v.graph), graphLegend(v.graph));
	if (v.selected) {
		parts.push(
			make('div', 'paths-head', make('h3', '', `Paths to ${v.selected}`), makeButton('link-btn', 'Clear', clearSelected)),
			make('ul', 'paths', ...v.paths.map((p) => make('li', '', p))),
		);
		if (v.morePaths) parts.push(make('p', 'hint', `And ${v.morePaths} more, not written out.`));
	}
	return parts;
}

// Each route, and under it the ways it was reached that lost. A prefix is a button that draws its
// paths.
function routeTable(routes: RouteRow[], selected: string | null, choose: (prefix: string) => void) {
	// A Type column, with Cisco's codes, once there are routes from other areas or outside the AS.
	const typed = routes.some((r) => r.code !== 'O');
	const rows = routes.flatMap((r) => {
		const chosen = selected === r.prefix;
		const pick = makeButton('link-btn as-link prefix', r.prefix, () => choose(r.prefix));
		pick.setAttribute('aria-pressed', String(chosen));
		pick.title = chosen ? 'Shown in the drawing; select again to clear' : 'Show its paths in the drawing';
		// One line for each next hop, level across the columns.
		const hops = (read: (h: HopRow) => string) => make('td', 'mono', ...r.hops.map((h) => make('span', 'line', read(h) || '\u00a0')));
		const main = make(
			'tr',
			chosen ? 'chosen' : '',
			rowHead(pick),
			typed && make('td', 'mono code', r.code),
			make('td', 'num', String(r.cost)),
			hops((h) => h.nextHop),
			hops((h) => h.router),
			hops((h) => h.out),
		);
		const extra = [
			...(r.costNote ? [make('span', 'line made-of', `${capital(r.costNote)}.`)] : []),
			...r.lost.map((text) => make('span', 'line', text)),
			...(r.limited ? [make('span', 'line warn', r.limited)] : []),
		];
		if (!extra.length) return [main];
		const cell = make('td', 'lost', ...extra);
		cell.colSpan = typed ? 5 : 4;
		return [main, make('tr', chosen ? 'sub chosen' : 'sub', make('td'), cell)];
	});
	return focusableTable('Routes', 'routes', ['Prefix', ...(typed ? ['Type'] : []), make('th', 'num', 'Cost'), 'Next hop', 'Router', 'Out of'], rows);
}

function routerItem(r: OspfView['routerRows'][number]) {
	const via = r.hops.map((h) => (h.router ? `${h.nextHop} (${h.router})` : 'connected')).join(' and ');
	return make(
		'li',
		'',
		make('code', '', r.id),
		r.flags.length > 0 && make('span', 'muted', ` ${r.flags.join(', ')}`),
		r.cost === null ? ': not reached.' : `: cost ${r.cost}${via ? `, via ${via}` : ''}.`,
		...r.lost.map((text) => make('span', 'muted block', text)),
	);
}

export function drawTables(v: OspfView, selected: string | null, choose: (prefix: string) => void): Node[] {
	if (v.problems.length) return [];
	const after = v.whatIf?.changes.length ? ' With the changes above.' : '';
	const fold = (className: string, title: string, items: HTMLElement[]) => make('details', className, make('summary', '', title), make('ul', '', ...items));
	return [
		make('h3', '', 'Routes'),
		make('p', 'hint above', `Select a prefix to draw its paths. Under a route, the ways it was reached that lost.${after}`),
		routeTable(v.routes, selected, choose),
		fold('routers', 'Routers', v.routerRows.map(routerItem)),
		...(v.unused.length ? [fold('routers unused', `Summary and external LSAs not used (${v.unused.length})`, v.unused.map((u) => make('li', '', u)))] : []),
		...notRead(v),
	];
}
