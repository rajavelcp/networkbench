// The trace under a zone's hours: when its working day, its early and late hours and its night are.

import { make } from '../../lib/dom';
import { svg } from '../../lib/svg';
import { clockChanges, formatOffset, partsIn } from '../../lib/time';
import { HOUR, hourKind } from '../../lib/time-plan';

const DAY = 24 * HOUR;
const QUARTERS = 96;

// Where the trace sits for a stretch of the day, from the top of its box (0) to the bottom
// (10): high in working hours, half way early and late, low at night. Working hours are
// filled in solid on weekdays and hatched at weekends, so a Saturday keeps its shape but
// does not read as a working day.
const LEVEL = { work: 1, edge: 5.5, night: 9.25 };
function stretchAt(time: number, zone: string): { level: number; fill: '' | 'work' | 'weekend' } {
	const parts = partsIn(new Date(time), zone);
	const kind = hourKind(parts.hour);
	const weekend = parts.weekday === 0 || parts.weekday === 6;
	return { level: LEVEL[kind], fill: kind === 'work' ? (weekend ? 'weekend' : 'work') : '' };
}

// One zone's day as a step trace, read every quarter hour so a zone at :30 or :45, or one
// that changes its clocks that day, steps where its own hours turn. The line is drawn in SVG;
// the working hours under it are blocks, so their hatching is not stretched with the line.
export function trace(dayStart: Date, zone: string): HTMLElement {
	const start = dayStart.getTime();
	const box = make('div', 'trace');
	let now = stretchAt(start, zone);
	let line = `M0 ${now.level}`;
	let since = 0;
	const block = (to: number) => {
		if (!now.fill) return;
		const el = make('span', `block ${now.fill}`);
		el.style.left = `${(since / QUARTERS) * 100}%`;
		el.style.width = `${((to - since) / QUARTERS) * 100}%`;
		box.append(el);
	};
	for (let i = 1; i < QUARTERS; i++) {
		const next = stretchAt(start + (i * HOUR) / 4, zone);
		if (next.level !== now.level) line += `H${i / 4}V${next.level}`;
		if (next.level !== now.level || next.fill !== now.fill) {
			block(i);
			since = i;
		}
		now = next;
	}
	block(QUARTERS);
	box.append(svg('svg', { viewBox: '0 0 24 10', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, svg('path', { d: `${line}H24`, 'vector-effect': 'non-scaling-stroke' })));
	// A clock change: an amber hairline where it happens, with the offset after it, so a
	// repeated or missing hour above it is explained. The notes above the strip say it in words.
	for (const change of clockChanges(dayStart, new Date(start + DAY), zone)) {
		const mark = make('span', 'change', make('small', '', `→ ${formatOffset(change.after)}`));
		mark.style.left = `${((change.at.getTime() - start) / DAY) * 100}%`;
		mark.setAttribute('aria-hidden', 'true');
		box.append(mark);
	}
	return box;
}
