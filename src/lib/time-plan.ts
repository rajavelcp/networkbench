// The time zone converter's logic that needs no page: its list of zones and how the link
// writes it, the moment typed in the box, the window marked on the strip and how a drag
// changes it, and the text written out for each zone. The page (src/pages/tools/time.astro)
// draws the strip and handles the pointer; tests/time-plan.test.ts covers this module.
import { plural } from './format';
import { AMBIGUOUS, type ClockChange, type Meaning, type Parts, abbreviation, cityOf, clockChanges, formatClock, formatDay, formatOffset, formatSpan, formatTime, fromZone, genericName, isZone, isoDay, isoIn, offsetAt, parseTimestamp, partsIn, wallFit } from './time';

export const HOUR = 3600000;
export const HALF = HOUR / 2;

// --- The list of zones

// `local` marks the visitor's own zone when its city is only a guess: it is named "Local time".
export interface Place {
	name: string;
	zone: string;
	local?: true;
}

// The visitor's own zone as a place: its city, or "Local time" when the browser's city cannot be
// trusted (`guessed`): Windows gives one city for several countries, so Denmark comes out as Paris.
export const homePlace = (zone: string, guessed: boolean): Place =>
	guessed && zone !== 'UTC' ? { name: 'Local time', zone, local: true } : { name: cityOf(zone), zone };

// A place's name inside a sentence, "local time" or "Paris"; the time there, "local time" or
// "Paris time"; and its day, "your own day" or "Paris's day".
export const inWords = (place: Place) => (place.local ? 'local time' : place.name);
export const timeThere = (place: Place) => (place.local ? 'local time' : `${place.name} time`);
export const dayThere = (place: Place) => (place.local ? 'your own day' : `${place.name}'s day`);

// In the link: "Europe/Copenhagen,Chennai~Asia/Kolkata", the name only when it is not the zone's
// own city. "Local time" is true only for the visitor, so it goes in as its zone.
export const encodePlaces = (places: Place[]) => places.map((p) => (p.local || p.name === cityOf(p.zone) ? p.zone : `${p.name}~${p.zone}`)).join(',');

export function decodePlaces(text: string | null): Place[] {
	return (text ?? '')
		.split(',')
		.map((item) => {
			const [first, second] = item.split('~');
			const zone = second ?? first;
			return { name: second ? first : cityOf(zone), zone };
		})
		.filter((p) => p.zone && isZone(p.zone));
}

// In this browser's storage: "local,Copenhagen~Europe/Copenhagen,UTC~UTC". "local" is worked out
// again on each visit, so it stays true when the computer moves to another zone. Every other place
// has its name, which tells a city the visitor chose from one in a list kept before 2026-12-25,
// when the browser's own city was kept by its zone alone.
export const keepPlaces = (places: Place[]) => places.map((p) => (p.local ? 'local' : `${p.name}~${p.zone}`)).join(',');

function keptPlaces(stored: string | null, browserZone: string, home: Place): Place[] {
	const items = (stored ?? '').split(',');
	// An older list starts with the browser's city, put there by the page.
	if (items[0] === browserZone || items[0] === home.zone) items[0] = 'local';
	const places = items.flatMap((item) => (item === 'local' ? [home] : decodePlaces(item)));
	// "local" can turn out to be a city that is in the list too.
	return places.filter((p, i) => places.findIndex((other) => other.name === p.name && other.zone === p.zone) === i);
}

// The visitor's own zone and UTC, or UTC alone.
export const defaultPlaces = (home: Place): Place[] => (home.zone === 'UTC' ? [home] : [home, { name: 'UTC', zone: 'UTC' }]);

// The zones to start with: from the link, else the list kept in this browser, else the
// defaults. The page's own address names "Local time" by its zone, so a link with the same zones
// as the kept list is taken as that list, and a reload keeps the name.
export function startingPlaces(link: string | null, stored: string | null, browserZone: string, home: Place): Place[] {
	const linked = decodePlaces(link);
	const kept = keptPlaces(stored, browserZone, home);
	if (linked.length && encodePlaces(linked) !== encodePlaces(kept)) return linked;
	return kept.length ? kept : defaultPlaces(home);
}

// The page's address: the typed text, the window length, a 12-hour clock, the zones and the
// zone text without one is read in, and the offset an ambiguous abbreviation is taken as, each
// left out when it is the default.
export function pageParams(text: string, minutes: number, twelve: boolean, places: Place[], home: Place, readIn: string | null = null, readAs: number | null = null): Record<string, string> {
	const list = encodePlaces(places);
	return {
		t: text.trim(),
		d: minutes ? String(minutes) : '',
		h: twelve ? '12' : '',
		z: list === encodePlaces(defaultPlaces(home)) ? '' : list,
		in: readIn && readIn !== places[0]?.zone ? readIn : '',
		as: readAs === null ? '' : String(readAs),
	};
}

// A link to the view as shown, for "Copy link". Unlike the address bar, it does not depend on
// who opens it or when: the moment is written out with its offset (now becomes the minute
// shown, a log line without a year gets its year), and the zones and the clock are always
// named, as the default list and clock are the opener's own.
export function shareParams(at: Date, live: boolean, minutes: number, twelve: boolean, places: Place[]): Record<string, string> {
	const moment = live ? new Date(Math.floor(at.getTime() / 60000) * 60000) : at;
	return {
		t: isoIn(moment, places[0].zone),
		d: minutes ? String(minutes) : '',
		h: twelve ? '12' : '24',
		z: encodePlaces(places),
		in: '',
		as: '',
	};
}

// The listed zone that text naming no zone is read in: the one asked for while it is still
// in the list, otherwise the first.
export const readingPlace = (places: Place[], readIn: string | null) => places.find((place) => place.zone === readIn) ?? places[0];

// --- The moment

// What the box says: a moment, whether it is "now", whether it names no zone (so it is read
// as the first zone's time), and the hint under the box. Text that cannot be read gives only
// the error, and the page keeps the moment it had. For an abbreviation used for more than one
// zone, `others` lists what else it could mean, for the page to offer. Text giving a range
// ("22:00–02:00") also gives the window's length, `minutes`.
export type Reading = { at: Date; live: boolean; assumed: boolean; hint: string; others?: Meaning[]; minutes?: number } | { error: string };

// A range typed in the box: a timestamp, a dash (or " - ", "to", "until") and the clock time it
// ends at, with an optional zone after it that holds for both ends: "2026-03-28 22:00–02:00",
// "Nov 13 22:00 to 01:30 CET". A hyphen without spaces is not a range, as "22:00-02:00" is a
// time with an offset.
export function splitRange(text: string): { start: string; hour: number; minute: number } | null {
	const match = text.match(/^(.*(?:\d|\b[ap]m))\s*(?:[–—]|\s-\s|\s(?:to|until)\s)\s*(\d{1,2}):(\d{2})\s*(am|pm)?(\s+(?:[A-Za-z]{1,5}|(?:UTC|GMT)?[+-]\d{1,2}(?::?\d{2})?))?\s*$/i);
	if (!match) return null;
	let hour = Number(match[2]);
	const minute = Number(match[3]);
	if (match[4]) {
		if (hour < 1 || hour > 12) return null;
		hour = (hour % 12) + (match[4].toLowerCase() === 'pm' ? 12 : 0);
	}
	if (hour > 23 || minute > 59) return null;
	return { start: `${match[1]}${match[5] ?? ''}`, hour, minute };
}

// When a range ends: the first moment after the start at the clock time given, read in the
// zone the start was (a fixed offset when the text stated one), so a range across a clock
// change keeps its real length.
function rangeEnd(start: Date, hour: number, minute: number, zone: string, offset: number | undefined) {
	if (offset !== undefined) {
		const p = partsIn(new Date(start.getTime() + offset * 60000), 'UTC');
		let end = Date.UTC(p.year, p.month - 1, p.day, hour, minute) - offset * 60000;
		if (end <= start.getTime()) end += 24 * HOUR;
		return new Date(end);
	}
	const p = partsIn(start, zone);
	const end = fromZone(p.year, p.month, p.day, hour, minute, 0, zone);
	if (end > start) return end;
	const next = partsIn(new Date(Date.UTC(p.year, p.month - 1, p.day + 1, 12)), 'UTC');
	return fromZone(next.year, next.month, next.day, hour, minute, 0, zone);
}

// What a range adds to the reading: the window's length, or why it was not set.
function rangeReading(start: Date, range: { hour: number; minute: number }, zone: string, offset: number | undefined) {
	const end = rangeEnd(start, range.hour, range.minute, zone, offset);
	const minutes = Math.round((end.getTime() - start.getTime()) / 60000);
	const local = (date: Date) => (offset !== undefined ? partsIn(new Date(date.getTime() + offset * 60000), 'UTC') : partsIn(date, zone));
	const ends = formatTime({ ...local(end), hour: range.hour, minute: range.minute });
	const nextDay = isoDay(local(end)) !== isoDay(local(start)) ? ' the next day' : '';
	if (minutes > 1440 || minutes % 30) return { note: `The window to ${ends}${nextDay} was not set: the strip works in half hours, up to a day.` };
	return { minutes, note: `A window to ${ends}${nextDay}: ${formatSpan(minutes)}.` };
}

// The hint while the box is empty: the page shows now and follows the clock each minute.
export const LIVE_HINT = 'The time now, moving with the clock each minute.';

export function readMoment(text: string, first: Place, now = new Date(), readAs: number | null = null): Reading {
	const trimmed = text.trim();
	if (!trimmed) return { at: now, live: true, assumed: false, hint: LIVE_HINT };
	const range = splitRange(trimmed);
	const parsed = (range && parseTimestamp(range.start, first.zone, now, readAs)) || parseTimestamp(trimmed, first.zone, now, readAs);
	if (!parsed) return { error: 'No date or time found in that. Try 2026-11-13 16:40, Nov 13 16:40:51 or a Unix time.' };
	const ranged = range && parseTimestamp(range.start, first.zone, now, readAs) ? rangeReading(parsed.date, range, first.zone, parsed.zone === 'stated' ? (parsed.offset ?? 0) : undefined) : null;
	const assumed = parsed.zone === 'assumed';
	const hint = `Read as ${parsed.read}${assumed ? `. No zone given, so taken as ${timeThere(first)}` : ''}.`;
	let reading: Extract<Reading, { at: Date }> = { at: parsed.date, live: false, assumed, hint: parsed.fit ? `${hint} ${fitHint(parsed.date, parsed.fit, first)}` : hint };
	if (ranged) reading = { ...reading, hint: `${reading.hint} ${ranged.note}`, ...(ranged.minutes ? { minutes: ranged.minutes } : {}) };
	if (!parsed.ambiguous) return reading;
	return { ...reading, ...meaningsHint(parsed.ambiguous, readAs, reading.hint) };
}

// "CST is taken as North American Central Standard Time." The meaning taken is the one asked
// for, if it is one, otherwise the first; the page offers the others after it ("Read it as
// China Standard Time, UTC+08:00 instead"), worded by `meaningLabel`.
function meaningsHint(name: string, readAs: number | null, hint: string) {
	const meanings = AMBIGUOUS[name];
	const taken = meanings.find((meaning) => meaning.offset === readAs) ?? meanings[0];
	return { hint: `${hint} ${name} is taken as ${taken.name}.`, others: meanings.filter((meaning) => meaning !== taken) };
}

// "China Standard Time, UTC+08:00", as each other meaning is offered.
export const meaningLabel = (meaning: Meaning) => `${meaning.name}, ${formatOffset(meaning.offset)}`;

// What the hint adds when the time typed is not on the first zone's clock, or is on it twice.
function fitHint(at: Date, fit: 'skipped' | 'repeated', first: Place) {
	if (fit === 'skipped') return `That time does not happen in ${inWords(first)}, as clocks go forward then, so it is read as ${formatTime(partsIn(at, first.zone))}.`;
	const second = clockChanges(at, new Date(at.getTime() + 3 * HOUR), first.zone)[0]?.after;
	const other = second === undefined ? '' : ` Add ${formatOffset(second)} after the time for the second.`;
	return `That time happens twice in ${inWords(first)}, as clocks go back then; this is the first, at ${formatOffset(offsetAt(at, first.zone))}.${other}`;
}

// A moment as the box shows it once picked on the strip: "2026-11-13 16:30" in the zone. In
// the hour that happens twice when clocks go back, the offset is added, so the text (and the
// link) keeps which of the two it is: "2026-10-25 02:30 UTC+01:00".
export function wall(date: Date, zone: string) {
	const parts = partsIn(date, zone);
	const text = `${isoDay(parts)} ${formatTime(parts)}`;
	return wallFit(parts.year, parts.month, parts.day, parts.hour, parts.minute, zone) === 'repeated' ? `${text} ${formatOffset(offsetAt(date, zone))}` : text;
}

// The hint for a moment picked on the strip or with the day controls.
export const pickedHint = (first: Place) => `${first.local ? first.name : timeThere(first)}.`;

// The first zone's midnight on the day of the moment: where the strip starts.
export function startOfDay(at: Date, zone: string) {
	const p = partsIn(at, zone);
	return fromZone(p.year, p.month, p.day, 0, 0, 0, zone);
}

// Where the strip starts. It shows 24 hours, from the first zone's midnight on the moment's
// day, so the hours read as that day. A moment or window ending in the last hour of it, or
// past it, would leave no room to stretch it, so the strip then starts at noon that day and runs
// to noon the next. A start already shown (`current`) is kept while the window fits in it, so
// the strip does not move under the pointer. A window too long for either starts the strip an
// hour before its own first hour.
export function stripStart(at: Date, minutes: number, zone: string, current: number | null = null): Date {
	const end = at.getTime() + minutes * 60000;
	const fits = (start: number) => at.getTime() >= start && end + HOUR < start + 24 * HOUR;
	if (current !== null && fits(current)) return new Date(current);
	const p = partsIn(at, zone);
	const midnight = fromZone(p.year, p.month, p.day, 0, 0, 0, zone);
	if (fits(midnight.getTime())) return midnight;
	const noon = fromZone(p.year, p.month, p.day, 12, 0, 0, zone);
	if (fits(noon.getTime())) return noon;
	return new Date(fromZone(p.year, p.month, p.day, p.hour, 0, 0, zone).getTime() - HOUR);
}

// Half-hour steps land on :00 and :30, also from a time such as 17:37.
export function stepHalfHour(at: Date, direction: 1 | -1) {
	const floor = Math.floor(at.getTime() / HALF) * HALF;
	return new Date(direction > 0 ? floor + HALF : floor === at.getTime() ? floor - HALF : floor);
}

// The same wall-clock time on another day in the zone, `days` away.
export function shiftDays(at: Date, zone: string, days: number) {
	const p = partsIn(at, zone);
	const moved = partsIn(new Date(Date.UTC(p.year, p.month - 1, p.day + days)), 'UTC');
	return fromZone(moved.year, moved.month, moved.day, p.hour, p.minute, p.second, zone);
}

// The same wall-clock time on a chosen date in the zone.
export function onDate(at: Date, zone: string, year: number, month: number, day: number) {
	const p = partsIn(at, zone);
	return fromZone(year, month, day, p.hour, p.minute, p.second, zone);
}

// --- The window

// A window length from the link: whole half hours, up to a day; 0 for anything else.
export const linkedMinutes = (text: string | null) => {
	const length = Number(text);
	return length > 0 && length <= 1440 && length % 30 === 0 ? length : 0;
};

// A window length typed by the visitor, in minutes, or what is wrong with it: "2:30",
// "2 h 30 min", "2h30", "2.5" or "2.5 h" (hours), "150 min". The strip works in half hours, up
// to a day, like a length in a link.
export function parseLength(text: string): number | string {
	const t = text.trim().toLowerCase().replace(/\s+/g, ' ');
	const HELP = 'Give hours and minutes, such as 2:30 or 2 h 30 min.';
	let minutes: number | null = null;
	let match: RegExpMatchArray | null;
	if ((match = t.match(/^(\d{1,2}):(\d{2})$/))) minutes = Number(match[1]) * 60 + Number(match[2]);
	else if ((match = t.match(/^(\d{1,2}(?:\.\d+)?) ?(?:h|hr|hrs|hours?)?$/))) minutes = Math.round(Number(match[1]) * 60);
	else if ((match = t.match(/^(\d{1,2}) ?(?:h|hr|hrs|hours?) ?(\d{1,2}) ?(?:m|min|mins|minutes?)?$/))) minutes = Number(match[1]) * 60 + Number(match[2]);
	else if ((match = t.match(/^(\d{1,4}) ?(?:m|min|mins|minutes?)$/))) minutes = Number(match[1]);
	if (minutes === null) return HELP;
	if (minutes <= 0 || minutes > 1440) return 'A window runs from half an hour to a day.';
	if (minutes % 30) return 'The strip works in half hours: try 2:00 or 2:30.';
	return minutes;
}

// "2 hours 30 minutes", for a window length that is not one of the usual choices.
export function durationLabel(minutes: number) {
	const hours = Math.floor(minutes / 60);
	return [hours ? plural(hours, 'hour') : '', minutes % 60 ? plural(minutes % 60, 'minute') : ''].filter(Boolean).join(' ');
}

// What the strip marks: the window, or for a single moment the half hour it falls in.
export function marked(at: Date, end: Date): [number, number] {
	if (end.getTime() !== at.getTime()) return [at.getTime(), end.getTime()];
	const from = Math.floor(at.getTime() / HALF) * HALF;
	return [from, from + HALF];
}

// How much of the hour starting at `start` a stretch covers, as fractions of its width: it can
// start and end part-way through an hour. `first` and `last` say the stretch starts or ends in it.
// A single moment is a stretch with no length, in the hour it falls in.
export function cover(start: number, from: number, to: number) {
	const left = Math.min(1, Math.max(0, (from - start) / HOUR));
	const right = Math.min(1, Math.max(0, (to - start) / HOUR));
	const selected = from === to ? from >= start && from < start + HOUR : right > left;
	return { left, right, selected, first: selected && from >= start, last: selected && to <= start + HOUR };
}

// How an hour on the strip is shaded, by its wall-clock hour.
export const hourKind = (hour: number) => (hour < 6 || hour >= 22 ? 'night' : hour >= 8 && hour < 17 ? 'work' : 'edge');

// The hour as written in its cell.
export const hourLabel = (hour: number, twelve: boolean) => String(twelve ? hour % 12 || 12 : hour);

// What a press on the strip does: near an end of the window (within GRIP pixels) it moves that
// end, inside the window it moves the whole window, and anywhere else it marks a new one.
export type Grip = 'new' | 'start' | 'end' | 'move';
export const GRIP = 6;

// `distances` are the pointer's distances in pixels to the window's start and end (Infinity
// when off screen), `slot` the half hour under the pointer as [start, end] times.
export function gripFor(distances: [number, number], slot: [number, number] | null, window: [number, number]): Grip {
	if (slot === null) return 'new';
	const [toStart, toEnd] = distances;
	if (Math.min(toStart, toEnd) <= GRIP) return toStart < toEnd ? 'start' : 'end';
	return slot[0] < window[1] && slot[1] > window[0] ? 'move' : 'new';
}

// The stretch a drag gives, from the half hour or line it started at (`anchor`) to the one
// under the pointer (`place`), both counted in half hours from `dayStart`. A moved end keeps the
// window a whole number of half hours long, at least one, and leaves the other end as it was.
export function dragTo(grip: Grip, anchor: number, place: number, [from, to]: [number, number], dayStart: number): [number, number] {
	const moment = (slot: number) => dayStart + slot * HALF;
	if (grip === 'start') return [to - Math.max(1, Math.round((to - moment(place)) / HALF)) * HALF, to];
	if (grip === 'end') return [from, from + Math.max(1, Math.round((moment(place) - from) / HALF)) * HALF];
	if (grip === 'move') return [from + (place - anchor) * HALF, to + (place - anchor) * HALF];
	return [moment(Math.min(anchor, place)), moment(Math.max(anchor, place) + 1)];
}

// --- Text

// "Fri 13 Nov", without the year, for the clock beside each zone.
export const dayLabel = (date: Date, zone: string) => formatDay(partsIn(date, zone)).replace(/ \d{4}$/, '');

// The zone's abbreviation and offset, once if they are the same: ["CET", "UTC+01:00"], ["UTC"].
export const zoneTags = (at: Date, zone: string) => [...new Set([abbreviation(at, zone), formatOffset(offsetAt(at, zone))])].filter(Boolean);

// A name with its offset as people write it in a ticket: "IST (UTC+05:30)",
// "India Standard Time (UTC+05:30)", or the one of them there is ("UTC").
export const withOffset = (name: string, offset: string) => (name && offset && name !== offset ? `${name} (${offset})` : name || offset);

// How far ahead of the first zone: "+4 h 30 m", "−1 h", or nothing when the same.
export function aheadOf(at: Date, zone: string, home: string) {
	const ahead = offsetAt(at, zone) - offsetAt(at, home);
	return ahead ? `${ahead > 0 ? '+' : '−'}${formatSpan(Math.abs(ahead)).replace(' min', ' m')}` : '';
}

// The moment, with seconds, or the window, without, written out in a zone:
// "Fri 13 Nov 2026 17:40:51", "Fri 13 Nov 2026 22:00 – 23:30",
// "Fri 13 Nov 2026 22:00 – Sat 14 Nov 2026 02:00".
// A window across a clock change has a different offset at each end; `ends` then names each
// one after its time: "Sat 28 Mar 2026 22:00 CET – Sun 29 Mar 2026 04:00 CEST".
export function windowLine(zone: string, at: Date, minutes: number, twelve: boolean, ends: EndTags = null) {
	const end = new Date(at.getTime() + minutes * 60000);
	const from = partsIn(at, zone);
	const to = partsIn(end, zone);
	const tag = (i: 0 | 1) => (ends ? ` ${ends[i].join(', ')}` : '');
	const until = minutes ? ` – ${isoDay(to) === isoDay(from) ? '' : `${formatDay(to)} `}${formatClock(to, twelve)}${tag(1)}` : '';
	return `${formatDay(from)} ${formatClock(from, twelve, !minutes)}${minutes ? tag(0) : ''}${until}`;
}

// The zone's tags at the start and the end of a window, when a clock change makes them differ;
// otherwise null, and the start's tags hold for the whole window.
export type EndTags = [string[], string[]] | null;
export function endTags(zone: string, at: Date, minutes: number): EndTags {
	const from = zoneTags(at, zone);
	const to = zoneTags(new Date(at.getTime() + minutes * 60000), zone);
	return minutes && from.join() !== to.join() ? [from, to] : null;
}

// The offset column: "CET, UTC+01:00", or "CET, UTC+01:00 → CEST, UTC+02:00" across a change.
export const offsetWords = (zone: string, at: Date, minutes: number) => {
	const ends = endTags(zone, at, minutes);
	return ends ? ends.map((tags) => tags.join(', ')).join(' → ') : zoneTags(at, zone).join(', ');
};

// Every zone's line, for the Copy button. Each end carries its own offset when they differ, as
// the text goes into change tickets, where the end must not be read in the start's offset. There
// "Local time" would be the reader's, so the line has the zone's own name: "Central European Time".
export const windowText = (places: Place[], at: Date, minutes: number, twelve: boolean) =>
	places
		.map((place) => {
			const ends = endTags(place.zone, at, minutes);
			const name = place.local ? genericName(at, place.zone) || cityOf(place.zone) : place.name;
			return `${name}: ${windowLine(place.zone, at, minutes, twelve, ends)}${ends ? '' : ` ${zoneTags(at, place.zone).join(', ')}`}`;
		})
		.join('\n');

// --- Clock changes

// How long a week is: changes up to a week after the moment or window are named.
export const NOTICE_DAYS = 7;

const shortDay = (parts: Parts) => formatDay(parts).replace(/ \d{4}$/, '');

// What a change does to the clock, in words: "clocks go forward 1 h on Sun 29 Mar: 02:00
// becomes 03:00", "clocks go back 1 h on Sun 25 Oct: 03:00 becomes 02:00, so 02:00 to 03:00
// happens twice".
export function changeWords(change: ClockChange, twelve: boolean) {
	const before = partsIn(new Date(change.at.getTime() + change.before * 60000), 'UTC');
	const after = partsIn(new Date(change.at.getTime() + change.after * 60000), 'UTC');
	const step = formatSpan(Math.abs(change.after - change.before));
	const turn = `${formatClock(before, twelve)} becomes ${formatClock(after, twelve)}`;
	if (change.after > change.before) return `clocks go forward ${step} on ${shortDay(before)}: ${turn}`;
	return `clocks go back ${step} on ${shortDay(before)}: ${turn}, so ${formatClock(after, twelve)} to ${formatClock(before, twelve)} happens twice`;
}

// "Paris", "Paris and Berlin", "Paris, Berlin and Rome".
const nameList = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

// A clock change in one or more of the zones, for the notes under the controls. `during` is
// set when it falls inside the window, which then lasts longer or shorter by the clock there.
export interface ClockNotice {
	during: boolean;
	text: string;
}

// The clock changes in the zones listed, from where the strip starts (`shown`, by default the
// first zone's midnight) to a week after the moment or window. Zones that change at the same moment between the
// same offsets share one note. Changes inside the window come first, then by time.
export function clockNotices(places: Place[], at: Date, minutes: number, twelve: boolean, shown = startOfDay(at, places[0].zone)): ClockNotice[] {
	const end = new Date(at.getTime() + minutes * 60000);
	const from = new Date(shown.getTime() - 60000);
	const to = new Date(end.getTime() + NOTICE_DAYS * 24 * HOUR);
	const groups = new Map<string, { change: ClockChange; zone: string; names: string[] }>();
	for (const place of places) {
		for (const change of clockChanges(from, to, place.zone)) {
			const key = `${change.at.getTime()} ${change.before} ${change.after}`;
			const group = groups.get(key) ?? { change, zone: place.zone, names: [] };
			if (!group.names.includes(inWords(place))) group.names.push(inWords(place));
			groups.set(key, group);
		}
	}
	return [...groups.values()]
		.map(({ change, zone, names }) => {
			// A change at the window's very end counts too: the end is then read in the new
			// offset, so the window looks longer or shorter by the clock. One at its very start
			// does not, as the whole window is then in the new offset.
			const atEnd = minutes > 0 && change.at.getTime() === end.getTime();
			const during = (change.at > at && change.at < end) || atEnd;
			const said = `${nameList(names).replace(/^local/, 'Local')}: ${changeWords(change, twelve)}.`;
			if (!during) return { during, time: change.at.getTime(), text: said };
			const clockMinutes = minutes + change.after - change.before;
			const runs = `${formatClock(partsIn(at, zone), twelve)} to ${formatClock(partsIn(end, zone), twelve)}`;
			const there = names.length > 1 ? 'in each' : 'there';
			const when = atEnd ? 'The window ends as this happens, so its end is read in the new time' : 'This is during the window';
			return {
				during,
				time: change.at.getTime(),
				text: `${said} ${when}: by the clock ${there} it runs ${runs}, ${formatSpan(clockMinutes)} on the clock for ${formatSpan(minutes)} of real time.`,
			};
		})
		.sort((a, b) => Number(b.during) - Number(a.during) || a.time - b.time)
		.map(({ during, text }) => ({ during, text }));
}
