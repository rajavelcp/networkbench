// "How could path N win?" on the BGP best path tool: each single change that makes it the best
// path.

import { copyButton, make, makeButton, scrollRegion } from '../../lib/dom';
import { capital } from '../../lib/format';
import type { Suggestion, WhatIf } from '../../lib/bestpath/whatif';

function suggestionItem(s: Suggestion, tryIt: (s: Suggestion) => void) {
	const lines = s.lines?.join('\n');
	return make(
		'li',
		'',
		make('div', 'suggestion-head', make('strong', '', capital(s.summary)), !s.allOrders && make('span', 'badge warn', 'only in some orders')),
		make('p', 'muted', `Where: ${s.where}.`),
		(s.changes.length > 1 || s.lever === 'prepend') && make('p', 'muted', s.changes.map((c) => `Path ${c.id}: ${c.text}`).join('; ')),
		lines !== undefined && make('div', 'lines', scrollRegion(make('pre', 'output', lines), 'Commands'), copyButton(() => lines)),
		makeButton('btn-quiet try-it', 'Try it in the table', () => tryIt(s)),
	);
}

export function whatIfPanel(w: WhatIf, { close, tryIt }: { close: () => void; tryIt: (s: Suggestion) => void }): HTMLElement {
	const title = `How could path ${w.target} win?`;
	const answer =
		w.status === 'best' ? make('p', 'note ok', `Path ${w.target} is the best path already.`) : w.status !== 'found' && w.reason && make('p', 'note', w.reason);
	const panel = make(
		'section',
		'whatif',
		make('div', 'whatif-head', make('h3', '', title), makeButton('link-btn', 'Close', close)),
		answer,
		w.fixed && make('p', 'muted', w.fixed),
	);
	panel.setAttribute('aria-label', title);
	if (w.suggestions.length)
		panel.append(
			make('ol', 'suggestions', ...w.suggestions.map((s) => suggestionItem(s, tryIt))),
			make(
				'p',
				'hint',
				'Each change was checked by running the comparison again with it. The lines go in the inbound route-map for that neighbor, before any line that would match the route first; they are not a route-map of their own, which would drop every other route.',
			),
		);
	return panel;
}
