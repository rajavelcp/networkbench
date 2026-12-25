// The neighbours section of IP WHOIS: every AS seen next to this one in RIS paths, ranked per
// family by routes.

import { type Cell, filterChips, make, makeButton, table } from '../../lib/dom';
import { type Neighbour, type NeighbourTable, type Position, filterNeighbours, positionShares } from '../../lib/neighbours';
import { asLink, countryOfAs, familyTabs, holderOfAs, regionName } from './shared';

const PAGE_ROWS = 25;
const NAME_REQUESTS = 5; // ASes whose name and country are asked for at once, two calls each
const POSITION_TEXT: Record<Position, string> = { upstream: 'Upstream', downstream: 'Downstream', uncertain: 'Uncertain' };

// The holder and country cells of the rows on screen, whose names are asked for a few ASes at a
// time. An AS whose name or country does not come back is tried once more; after that the missing
// one stays a dash until the list is drawn again.
function holderCells() {
	const names = new Map<number, string>();
	const codes = new Map<number, string>();
	const asked = new Set<number>();
	const retried = new Set<number>();
	const waiting: number[] = [];
	const cells = new Map<number, { holder: HTMLElement; country: HTMLElement }>();
	let running = 0;

	const showCountry = (el: HTMLElement, code: string) => {
		el.textContent = code;
		el.title = regionName(code);
	};

	async function ask(asn: number) {
		const [holder, code] = await Promise.all([names.get(asn) ?? holderOfAs(asn), codes.get(asn) ?? countryOfAs(asn)]);
		const cell = cells.get(asn);
		if (holder) {
			names.set(asn, holder);
			if (cell) cell.holder.textContent = holder;
		}
		if (code) {
			codes.set(asn, code);
			if (cell) showCountry(cell.country, code);
		}
		if (holder && code) return;
		if (!retried.has(asn) && cell) {
			// RIPEstat is now and then slow; one more try, at the back of the queue.
			retried.add(asn);
			waiting.push(asn);
		} else asked.delete(asn);
	}

	// Asks for what is waiting, NAME_REQUESTS at once.
	function fill() {
		while (running < NAME_REQUESTS && waiting.length) {
			const asn = waiting.shift()!;
			if (!cells.has(asn)) {
				asked.delete(asn); // scrolled out of the list before its turn
				continue;
			}
			running++;
			ask(asn).finally(() => {
				running--;
				fill();
			});
		}
	}

	return {
		// Before the list is drawn again.
		clear() {
			cells.clear();
			for (const asn of waiting.splice(0)) asked.delete(asn);
		},
		add(asn: number) {
			const cell = { holder: make('span', '', names.get(asn) ?? '–'), country: make('span', '', '–') };
			const code = codes.get(asn);
			if (code) showCountry(cell.country, code);
			cells.set(asn, cell);
			if (!(names.has(asn) && code) && !asked.has(asn)) {
				asked.add(asn);
				waiting.push(asn);
			}
			return cell;
		},
		fill,
	};
}

export function neighboursSection(t: NeighbourTable, origin: number, hasGraph: boolean) {
	const section = make('section', '', make('h2', '', 'Neighbors'));
	const count = (p: Position) => t.neighbours.filter((n) => n.positions.includes(p)).length;
	section.append(
		make(
			'p',
			'caption',
			`${t.neighbours.length.toLocaleString('en')} networks seen next to AS${origin} in the paths RIPE RIS collects: ${count('upstream').toLocaleString('en')} upstream, ${count('downstream').toLocaleString('en')} downstream, ${count('uncertain').toLocaleString('en')} uncertain.`,
		),
	);
	if (!t.ranked)
		section.append(
			make(
				'p',
				'note',
				`RIPEstat gives no route counts for AS${origin}'s neighbors, so they are listed by AS number, not ranked.${hasGraph ? ' The route propagation graph below shows the busiest in the paths to its largest prefixes.' : ''}`,
			),
		);

	const names = holderCells();
	let family: 4 | 6 = 4;
	let position: Position | '' = '';
	let query = '';
	let limit = PAGE_ROWS;
	const body = make('div', '');

	const row = (n: Neighbour, rank: number | undefined): Cell[] => {
		const { holder, country } = names.add(n.asn);
		// Most routes first, each with its share when there is more than one.
		const where = make(
			'span',
			'',
			...positionShares(n, t.ranked ? family : undefined).flatMap((p, i) => [i ? ', ' : '', make('span', 'position', POSITION_TEXT[p.position], p.share ? make('span', 'muted', ` ${p.share}`) : '')]),
		);
		const cellsOut: Cell[] = [asLink(n.asn), [holder, 'wrap-any'], country, where];
		if (!t.ranked) return cellsOut;
		const routes = n.routes ? n.routes[family].toLocaleString('en') : '–';
		return [[rank === undefined ? '' : String(rank), 'num'], ...cellsOut.slice(0, 3), [routes, 'num'], where];
	};

	const draw = () => {
		const ranks = new Map(filterNeighbours(t, { family }).map((n, i) => [n.asn, i + 1]));
		const list = filterNeighbours(t, { family, position: position || undefined, query });
		const shown = list.slice(0, limit);
		names.clear();
		const head = t.ranked ? ['#', 'AS', 'Holder', 'Country', `IPv${family} routes`, 'Position'] : ['AS', 'Holder', 'Country', 'Position'];
		const classes = t.ranked ? ['num', '', '', '', 'num', ''] : [];
		const parts: Node[] = [];
		const notNumber = !!query.trim() && !/^(as)?\s*\d+$/i.test(query.trim());
		if (shown.length) parts.push(table(head, shown.map((n) => row(n, ranks.get(n.asn))), classes, { stack: true }));
		else parts.push(make('p', 'note', notNumber ? 'Enter an AS number, such as 3356 or AS3356.' : 'None match.'));
		if (list.length > shown.length) {
			const more = makeButton('btn-quiet', `Show ${Math.min(PAGE_ROWS * 4, list.length - shown.length).toLocaleString('en')} more`, () => {
				limit += PAGE_ROWS * 4;
				draw();
			});
			parts.push(make('p', 'more', `${shown.length.toLocaleString('en')} of ${list.length.toLocaleString('en')} shown. `, more));
		}
		body.replaceChildren(...parts);
		names.fill();
	};
	const redraw = () => {
		limit = PAGE_ROWS;
		draw();
	};

	const controls = make('div', 'neighbour-controls');
	if (t.ranked) {
		// One table moves between the two panels, so each tab still controls a panel.
		const panels: [string, HTMLElement][] = [
			[`IPv4 (${t.counts[4].toLocaleString('en')})`, make('div', '')],
			[`IPv6 (${t.counts[6].toLocaleString('en')})`, make('div', '')],
		];
		controls.append(
			familyTabs(panels, (i) => {
				family = i === 0 ? 4 : 6;
				panels[i][1].append(body);
				redraw();
			}),
		);
		section.append(controls, ...panels.map(([, panel]) => panel));
	} else {
		section.append(controls, body);
	}
	const positions = (['upstream', 'downstream', 'uncertain'] as const).filter((p) => count(p) > 0);
	if (positions.length > 1)
		controls.append(
			filterChips(
				'Position',
				positions.map((p) => [p, POSITION_TEXT[p]]),
				'',
				(value) => {
					position = value as Position | '';
					redraw();
				},
			),
		);
	if (t.neighbours.length > PAGE_ROWS) {
		const search = make('input', 'mono-input neighbour-search');
		search.type = 'search';
		search.placeholder = 'Find an AS number: 3356 or AS3356';
		search.setAttribute('aria-label', 'Find a neighbor by AS number');
		search.addEventListener('input', () => {
			query = search.value;
			redraw();
		});
		controls.append(search);
	}
	if (!t.ranked) draw();

	section.append(
		make(
			'p',
			'legend',
			`${t.ranked ? 'Routes: how many routes of that family collected by RIPE RIS run through this adjacency, in either direction; a route seen by several RIS peers counts once for each. A network seen in more than one position has its share of those routes beside each. ' : ''}Upstream: seen on the side of AS${origin} nearer the RIS peer. Downstream: seen on the side nearer the origin of the route. Uncertain: seen at the start of a path, where one of the two networks is itself a peer of RIS, so RIS's own session with it may be what makes them look adjacent. The paths show which networks are next to each other, not whether they peer or buy transit. Country: where the regional registry has the holder on record, which need not be where the network runs.`,
		),
	);
	return section;
}
