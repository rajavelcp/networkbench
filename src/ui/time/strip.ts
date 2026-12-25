// The strip of the time tool: the day in the first zone as 24 hours, with a row for each zone, on
// which a moment or a window is shown and dragged.

import { make, makeButton } from '../../lib/dom';
import { lineIcon } from '../../lib/svg';
import { formatClock, formatDay, formatSpan, longName, partsIn } from '../../lib/time';
import { type Grip, HALF, HOUR, type Place, aheadOf, cover, dayLabel, dragTo, gripFor, hourLabel, inWords, marked, withOffset, zoneTags } from '../../lib/time-plan';
import { trace } from './trace';

const DAY = 24 * HOUR;

export interface StripView {
	places: Place[];
	// The moment shown, whether it is now, and the length of the window from it (0 for none).
	at: Date;
	live: boolean;
	minutes: number;
	twelve: boolean; // 12-hour times
	dayStart: Date;
	// Set on a phone, where the names column would leave room for five hours: each zone has a line
	// for its name across the strip, then a row of hours. The width of the part in view.
	stackedWidth: number | null;
}

export interface StripActions {
	moveZone: (from: number, to: number) => void;
	removeZone: (index: number) => void;
	// A moment picked with the pointer, and the length of the window when that changed too.
	pick: (at: Date, minutes?: number) => void;
}

// Marks the stretch from one moment to another on a strip: cursor A at its start and B at its
// end, through every row. A single moment shows A alone; a window under an hour has no room
// for both letters, so it shows A only.
function paint(grid: HTMLElement, from: number, to: number, single = false) {
	grid.classList.toggle('single', single);
	grid.classList.toggle('short', to - from < HOUR);
	// On a phone the name lines run across the strip, so the band crosses them too, placed
	// as a share of the 24 hours.
	const start = Number(grid.querySelector<HTMLElement>('.hour')?.dataset.start);
	const share = (time: number) => `${Math.min(100, Math.max(0, ((time - start) / DAY) * 100))}%`;
	grid.style.setProperty('--wfrom', share(from));
	grid.style.setProperty('--wto', share(to));
	for (const cell of grid.querySelectorAll<HTMLElement>('.hour')) {
		const { left, right, selected, first, last } = cover(Number(cell.dataset.start), from, to);
		cell.classList.toggle('sel', selected);
		cell.classList.toggle('start', first);
		cell.classList.toggle('end', last);
		cell.style.setProperty('--from', `${left * 100}%`);
		cell.style.setProperty('--to', `${right * 100}%`);
	}
	spaceLabels(grid);
}

// A clock change's offset sits after its hairline, unless a cursor would run through it; then
// it goes before the line, as cursor lines never cross a label. Measured, so it runs again
// once the strip is on the page.
export function spaceLabels(grid: HTMLElement) {
	const at = (name: string) => parseFloat(grid.style.getPropertyValue(name)) / 100;
	const shares = grid.classList.contains('single') ? [at('--wfrom')] : [at('--wfrom'), at('--wto')];
	for (const mark of grid.querySelectorAll<HTMLElement>('.trace .change')) {
		const width = mark.parentElement!.clientWidth;
		const label = mark.firstElementChild as HTMLElement;
		if (!width || !label.offsetWidth) continue;
		const x = mark.offsetLeft;
		const room = label.offsetWidth + 8;
		const hits = (a: number, b: number) => shares.some((share) => share * width > a && share * width < b);
		const flip = hits(x - 2, x + room) && !hits(x - room, x + 2);
		mark.classList.toggle('flip', flip);
		// Inside the window its background is the band's, so it shows no patch.
		const [a, b] = flip ? [x - room, x] : [x, x + room];
		mark.classList.toggle('inband', shares.length > 1 && a >= shares[0] * width - 1 && b <= shares[1] * width + 1);
	}
}

// Reordering: a zone's handle drags its row up or down, with a line where it will go, or
// moves it one place with the arrow keys. The handle takes touch too, so a drag on it
// moves the row instead of scrolling the page.
function reordering(grid: HTMLElement, count: number, moveZone: StripActions['moveZone']) {
	const line = make('div', 'dropline');
	line.hidden = true;
	grid.append(line);
	let lifted: number | null = null;
	let target = 0;
	return (handle: HTMLElement, index: number) => {
		const cells = () => grid.querySelectorAll<HTMLElement>(`[data-zone="${index}"]`);
		handle.addEventListener('pointerdown', (event) => {
			if (event.button !== 0) return;
			event.preventDefault();
			handle.setPointerCapture(event.pointerId);
			[lifted, target] = [index, index];
			grid.classList.add('reordering');
			for (const cell of cells()) cell.classList.add('lifted');
		});
		handle.addEventListener('pointermove', (event) => {
			if (lifted !== index) return;
			// Each zone runs from the top of its name to the top of the next zone's name.
			const tops = [...grid.querySelectorAll<HTMLElement>('.place:not(.head)')].map((cell) => cell.getBoundingClientRect().top);
			const { top: gridTop, bottom } = grid.getBoundingClientRect();
			// The gap the pointer is nearest, 0 (above the first zone) to the number of zones.
			const gap = tops.filter((top, i) => event.clientY > (top + (tops[i + 1] ?? bottom)) / 2).length;
			target = gap > index ? gap - 1 : gap;
			line.hidden = target === index;
			line.style.top = `${(tops[gap] ?? bottom) - gridTop}px`;
		});
		const drop = (move: boolean) => {
			if (lifted !== index) return;
			lifted = null;
			line.hidden = true;
			grid.classList.remove('reordering');
			for (const cell of cells()) cell.classList.remove('lifted');
			if (move) moveZone(index, target);
		};
		handle.addEventListener('pointerup', () => drop(true));
		handle.addEventListener('pointercancel', () => drop(false));
		handle.addEventListener('keydown', (event) => {
			const to = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: count - 1 }[event.key];
			if (to === undefined) return;
			event.preventDefault();
			moveZone(index, to);
		});
	};
}

// A zone's name, its clock, how far it is from the first zone, and the buttons that move and
// remove it. A button knows its zone's place in the list, so the page can give it the focus back.
function placeCell(view: StripView, index: number, lift: (handle: HTMLElement, index: number) => void, { moveZone, removeZone }: StripActions): HTMLElement {
	const { places, at, twelve } = view;
	const place = places[index];
	const control = (kind: string, icon: string, name: string, onClick?: () => void) => {
		const button = makeButton(`x ${kind}`, lineIcon(icon), onClick);
		button.setAttribute('aria-label', name);
		button.dataset.index = String(index);
		return button;
	};
	const remove = control('remove', 'M4 4l8 8M12 4l-8 8', `Remove ${place.name}`, () => removeZone(index));
	remove.hidden = places.length === 1;
	const up = control('up', 'M8 13V3M3.5 7.5L8 3l4.5 4.5', `Move ${place.name} up`, () => moveZone(index, index - 1));
	up.title = index === 1 ? 'Move up to the top. Times are laid out on the first zone’s day.' : 'Move up';
	up.hidden = index === 0;
	const down = control('down', 'M8 3v10M3.5 8.5L8 13l4.5-4.5', `Move ${place.name} down`, () => moveZone(index, index + 1));
	down.title = index === 0 ? 'Move down. Times will be laid out on the next zone’s day.' : 'Move down';
	down.hidden = index === places.length - 1;
	// The handle: dragged to reorder, or moved with the arrow keys.
	const grip = control('grip', 'M6 4h0M10 4h0M6 8h0M10 8h0M6 12h0M10 12h0', `Move ${place.name}, ${index + 1} of ${places.length}`);
	grip.setAttribute('aria-describedby', 'reorder-help');
	grip.title = 'Drag to reorder, or use the arrow keys';
	grip.hidden = places.length === 1;
	lift(grip, index);

	// How far from the first zone, never from UTC, so it says which. On a phone it shares
	// the line of the zone's abbreviation and offset.
	let fromFirst: HTMLElement | null = null;
	if (index) {
		const ahead = aheadOf(at, place.zone, places[0].zone);
		fromFirst = make('span', 'ahead', ahead ? `${ahead} from ${inWords(places[0])}` : places[0].local ? 'Same as local time' : `Same time as ${places[0].name}`);
	} else if (places.length > 1) {
		fromFirst = make('span', 'ahead first', 'Reference zone');
		fromFirst.title = 'The other zones are counted from this one, and the strip shows its day. Move another zone to the top to change it.';
	}
	const [name, offset = ''] = zoneTags(at, place.zone);
	const tags = make('span', '', withOffset(name, offset));
	const long = longName(at, place.zone);
	if (long) tags.title = long;
	return make(
		'div',
		'place',
		make(
			'div',
			'pin',
			make('div', 'name', grip, make('b', '', place.name)),
			make('span', 'actions', up, remove, down),
			make('div', 'clock', make('span', 'now', formatClock(partsIn(at, place.zone), twelve)), make('span', '', ` ${dayLabel(at, place.zone)}`)),
			make('div', 'zone', tags, fromFirst),
		),
	);
}

// The 24 hours of one zone's row.
function hourCells(place: Place, dayStart: Date, twelve: boolean): HTMLElement[] {
	// Each hour of the row and the one before it.
	const hours = Array.from({ length: 25 }, (_, i) => {
		const moment = new Date(dayStart.getTime() + (i - 1) * HOUR);
		return { moment, parts: partsIn(moment, place.zone) };
	});
	const wraps = (column: number) => hours[column + 1].parts.hour < hours[column].parts.hour;
	// The minute every hour of the row turns at, written on the row's first hour ("12:30")
	// rather than in every cell; a cell that turns at another minute shows its own.
	const turn = hours[1].parts.minute;
	// The row's first hour is labelled with its date too, so a strip that starts at noon
	// still says which day it is, unless a new day starts within three hours and would
	// share the room.
	const labelFirst = ![1, 2, 3].some(wraps);
	return hours.slice(1).map(({ moment, parts }, column) => {
		const newDay = parts.hour === 0 || (column > 0 && wraps(column));
		const cell = make(
			'div',
			`hour${newDay ? ' newday' : ''}`,
			newDay || (column === 0 && labelFirst) ? make('small', 'day', dayLabel(moment, place.zone)) : null,
			make('span', 'h', hourLabel(parts.hour, twelve), parts.minute !== turn || (column === 0 && turn) ? make('sup', '', `:${String(parts.minute).padStart(2, '0')}`) : null),
			// am and pm where they start and on the row's first hour, not under every hour.
			twelve && (column === 0 || parts.hour === 0 || parts.hour === 12) ? make('small', 'ampm', parts.hour < 12 ? 'am' : 'pm') : null,
		);
		cell.title = `${place.name}: ${formatDay(parts)} ${formatClock(parts, twelve)}`;
		return cell;
	});
}

// Dragging on the strip marks, stretches or moves a window, in half-hour steps, and a click picks
// a half hour. On a touch screen a drag scrolls instead. [from, to]: what the pointer takes hold
// of, the window, or the half hour a single moment is in.
function dragging(grid: HTMLElement, { at, minutes, dayStart }: StripView, [from, to]: [number, number], repaint: () => void, pick: StripActions['pick']) {
	const start = dayStart.getTime();
	// The hour cell under the pointer, and where in it the pointer is, from 0 to 1.
	const under = (event: MouseEvent) => {
		const cell = (document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null)?.closest<HTMLElement>('.hour');
		if (!cell || !grid.contains(cell)) return null;
		const box = cell.getBoundingClientRect();
		return { column: Number(cell.dataset.column), x: (event.clientX - box.left) / box.width };
	};
	// The half hour under the pointer, counted from the start of the day: 0 to 47.
	const slotAt = (event: MouseEvent) => {
		const hit = under(event);
		return hit && hit.column * 2 + (hit.x > 0.5 ? 1 : 0);
	};
	// The line between half hours nearest the pointer: 0 to 48.
	const lineAt = (event: MouseEvent) => {
		const hit = under(event);
		return hit && hit.column * 2 + Math.round(hit.x * 2);
	};
	const moment = (slot: number) => start + slot * HALF;

	// How far the pointer is from a moment on screen. The columns are the hours from the start of
	// the day, the same in every row, so the first row's cells give the position.
	const distance = (event: MouseEvent, time: number) => {
		const hours = (time - start) / HOUR;
		if (hours < 0 || hours > 24) return Infinity;
		const column = Math.min(23, Math.floor(hours));
		const cell = grid.querySelector<HTMLElement>(`.hour[data-column="${column}"]`);
		if (!cell) return Infinity;
		const box = cell.getBoundingClientRect();
		return Math.abs(event.clientX - (box.left + (hours - column) * box.width));
	};
	const gripAt = (event: MouseEvent, slot: number | null) =>
		gripFor(minutes ? [distance(event, from), distance(event, to)] : [Infinity, distance(event, at.getTime())], slot === null ? null : [moment(slot), moment(slot + 1)], [from, to]);

	// An end follows the half-hour line nearest the pointer; the rest go by the half hour under it.
	const placeAt = (grip: Grip, event: MouseEvent) => (grip === 'start' || grip === 'end' ? lineAt(event) : slotAt(event));

	let anchor: number | null = null;
	let grip: Grip = 'new';
	let span: [number, number] = [from, to];
	let dragged = false;
	const showGrip = (shown: Grip | '') => {
		if (shown) grid.dataset.grip = shown;
		else delete grid.dataset.grip;
	};
	grid.addEventListener('pointerdown', (event) => {
		if (event.pointerType === 'touch' || event.button !== 0) return;
		const slot = slotAt(event);
		dragged = false;
		anchor = null;
		if (slot === null) return;
		grip = gripAt(event, slot);
		anchor = placeAt(grip, event);
		if (anchor === null) return;
		showGrip(grip);
		grid.setPointerCapture(event.pointerId);
	});
	grid.addEventListener('pointermove', (event) => {
		if (event.pointerType === 'touch') return;
		if (anchor === null) return showGrip(gripAt(event, slotAt(event)));
		const place = placeAt(grip, event);
		if (place === null || (place === anchor && !dragged)) return;
		dragged = true;
		grid.classList.add('dragging');
		span = dragTo(grip, anchor, place, [from, to], start);
		paint(grid, ...span);
	});
	grid.addEventListener('pointerup', () => {
		grid.classList.remove('dragging');
		const picked = anchor !== null && dragged;
		anchor = null;
		if (picked) pick(new Date(span[0]), grip === 'move' ? undefined : (span[1] - span[0]) / 60000);
	});
	grid.addEventListener('pointercancel', () => {
		anchor = null;
		grid.classList.remove('dragging');
		if (dragged) repaint();
		dragged = false;
	});
	// A click without a drag picks that half hour and keeps the window length.
	grid.addEventListener('click', (event) => {
		if (dragged) {
			dragged = false;
			return;
		}
		const slot = slotAt(event);
		if (slot !== null) pick(new Date(moment(slot)));
	});
	// Light up the whole column under the pointer.
	const light = (column?: string) => {
		for (const cell of grid.querySelectorAll<HTMLElement>('.hour')) cell.classList.toggle('hover', cell.dataset.column === column);
	};
	grid.addEventListener('mouseover', (event) => light((event.target as HTMLElement).closest<HTMLElement>('.hour')?.dataset.column));
	grid.addEventListener('mouseleave', () => {
		light();
		if (anchor === null) showGrip('');
	});
}

// One row per zone: its name and the time there, then 24 hours of the day in the first zone,
// with the zone's working hours, early and late hours and night drawn as a trace under them.
export function drawStrip(view: StripView, actions: StripActions): HTMLElement {
	const { places, at, live, minutes, twelve, dayStart, stackedWidth } = view;
	const stacked = stackedWidth !== null;
	const grid = make('div', `planner${twelve ? ' twelve' : ''}${stacked ? ' stacked' : ''}`);
	grid.setAttribute('role', 'presentation');
	// The pinned name line is as wide as the visible part of the strip.
	if (stacked) grid.style.setProperty('--view', `${stackedWidth}px`);

	// Puts an element in the grid, and says which zone it belongs to (none for the cursors' row,
	// which is row 1). On a wide screen each zone has one row, its name in column 1 and the 24
	// hours after it; stacked, a row for its name and a row of hours.
	const put = (el: HTMLElement, row: number, column: number | string, zone?: number) => {
		el.style.gridRow = String(row);
		el.style.gridColumn = String(column);
		if (zone !== undefined) el.dataset.zone = String(zone);
		grid.append(el);
	};
	const firstColumn = stacked ? 1 : 2;
	const putHours = (cells: HTMLElement[], row: number, zone?: number) =>
		cells.forEach((cell, column) => {
			cell.dataset.column = String(column);
			cell.dataset.start = String(dayStart.getTime() + column * HOUR);
			put(cell, row, firstColumn + column, zone);
		});

	const lift = reordering(grid, places.length, actions.moveZone);
	// The cursors' row names what they mark, so it does not read as a missing header.
	if (!stacked) put(make('div', 'place head', minutes ? `A to B, ${formatSpan(minutes)}` : live ? 'Now' : 'The moment'), 1, 1);
	putHours(Array.from({ length: 24 }, () => make('div', 'hour head')), 1);
	places.forEach((place, index) => {
		const nameRow = stacked ? 2 + 2 * index : 2 + index;
		const hourRow = stacked ? nameRow + 1 : nameRow;
		put(placeCell(view, index, lift, actions), nameRow, stacked ? '1 / -1' : 1, index);
		putHours(hourCells(place, dayStart, twelve), hourRow, index);
		put(trace(dayStart, place.zone), hourRow, `${firstColumn} / -1`, index);
	});

	const [from, to] = marked(at, new Date(at.getTime() + minutes * 60000));
	// The window, or a single moment's cursor at its exact time.
	const repaint = () => (minutes ? paint(grid, from, to) : paint(grid, at.getTime(), at.getTime(), true));
	repaint();
	dragging(grid, view, [from, to], repaint, actions.pick);
	return grid;
}
