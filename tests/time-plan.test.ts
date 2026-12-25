import { describe, expect, it } from 'vitest';
import { clockChanges } from '../src/lib/time';
import {
	HALF,
	HOUR,
	aheadOf,
	changeWords,
	clockNotices,
	cover,
	decodePlaces,
	defaultPlaces,
	dragTo,
	durationLabel,
	encodePlaces,
	homePlace,
	keepPlaces,
	endTags,
	gripFor,
	hourKind,
	hourLabel,
	linkedMinutes,
	marked,
	meaningLabel,
	offsetWords,
	onDate,
	pageParams,
	parseLength,
	readingPlace,
	readMoment,
	shareParams,
	LIVE_HINT,
	shiftDays,
	splitRange,
	startOfDay,
	startingPlaces,
	stepHalfHour,
	stripStart,
	wall,
	windowLine,
	windowText,
	withOffset,
	zoneTags,
} from '../src/lib/time-plan';

const utc = (iso: string) => new Date(iso);
const CPH = 'Europe/Copenhagen';
const CHENNAI = { name: 'Chennai', zone: 'Asia/Kolkata' };
const COPENHAGEN = { name: 'Copenhagen', zone: CPH };
const UTC = { name: 'UTC', zone: 'UTC' };
const PARIS = { name: 'Paris', zone: 'Europe/Paris' };
const LOCAL = { name: 'Local time', zone: 'Europe/Paris', local: true as const };
// Friday 13 November 2026, 12:00 UTC, 13:00 in Copenhagen.
const NOW = utc('2026-11-13T12:00:00Z');

describe('the list of zones', () => {
	it('writes a name only when it is not the zone’s own city', () => {
		const places = [COPENHAGEN, CHENNAI, UTC];
		expect(encodePlaces(places)).toBe('Europe/Copenhagen,Chennai~Asia/Kolkata,UTC');
		expect(decodePlaces(encodePlaces(places))).toEqual(places);
	});

	it('drops what is not a zone', () => {
		expect(decodePlaces('Europe/Copenhagen,Not/A_Zone,,X~Nowhere')).toEqual([COPENHAGEN]);
		expect(decodePlaces(null)).toEqual([]);
	});

	it('starts from the link, else the stored list, else local and UTC', () => {
		expect(startingPlaces('Asia/Kolkata', 'UTC', CPH, COPENHAGEN)).toEqual([{ name: 'Kolkata', zone: 'Asia/Kolkata' }]);
		expect(startingPlaces(null, 'UTC', CPH, COPENHAGEN)).toEqual([UTC]);
		expect(startingPlaces(null, null, CPH, COPENHAGEN)).toEqual([COPENHAGEN, UTC]);
		expect(startingPlaces('nonsense', '', 'UTC', UTC)).toEqual([UTC]);
		expect(defaultPlaces(UTC)).toEqual([UTC]);
	});

	it('replaces a stored browser city with the zone the languages point to', () => {
		// Windows in Denmark reports Paris; a list saved then starts with Paris.
		expect(startingPlaces(null, 'Europe/Paris,UTC', 'Europe/Paris', COPENHAGEN)).toEqual([COPENHAGEN, UTC]);
		// A Paris the visitor named, or added further down, is kept.
		expect(startingPlaces(null, 'Home~Europe/Paris', 'Europe/Paris', COPENHAGEN)).toEqual([{ name: 'Home', zone: 'Europe/Paris' }]);
		expect(startingPlaces(null, 'UTC,Europe/Paris', 'Europe/Paris', COPENHAGEN)).toEqual([UTC, { name: 'Paris', zone: 'Europe/Paris' }]);
	});

	it('names a zone whose city is a guess "Local time"', () => {
		expect(homePlace('Europe/Paris', true)).toEqual(LOCAL);
		expect(homePlace('Europe/Paris', false)).toEqual(PARIS);
		expect(homePlace('UTC', true)).toEqual(UTC);
		expect(startingPlaces(null, null, 'Europe/Paris', LOCAL)).toEqual([LOCAL, UTC]);
	});

	it('renames the browser city an older list starts with, not a city the visitor chose', () => {
		expect(startingPlaces(null, 'Europe/Paris,UTC', 'Europe/Paris', LOCAL)).toEqual([LOCAL, UTC]);
		expect(startingPlaces(null, 'Europe/Copenhagen,Europe/Paris', 'Europe/Paris', LOCAL)).toEqual([COPENHAGEN, PARIS]);
		// Kept under the zone's newer name, where the browser gives the older one.
		const india = homePlace('Asia/Kolkata', true);
		expect(startingPlaces(null, 'Asia/Kolkata,UTC', 'Asia/Calcutta', india)).toEqual([india, UTC]);
		// Paris added since, and moved to the top.
		for (const places of [[PARIS, UTC], [PARIS, LOCAL], [LOCAL, PARIS, CHENNAI]]) {
			expect(startingPlaces(null, keepPlaces(places), 'Europe/Paris', LOCAL)).toEqual(places);
		}
	});

	it('works out the local zone again on each visit', () => {
		const kept = keepPlaces([LOCAL, COPENHAGEN, UTC]);
		const india = homePlace('Asia/Kolkata', true);
		expect(startingPlaces(null, kept, 'Asia/Kolkata', india)).toEqual([india, COPENHAGEN, UTC]);
		// Danish added to the browser: the city is known, and is not listed twice.
		expect(startingPlaces(null, kept, 'Europe/Paris', COPENHAGEN)).toEqual([COPENHAGEN, UTC]);
	});

	it('gives others the zone, never "Local time"', () => {
		const places = [LOCAL, CHENNAI];
		const { z } = shareParams(NOW, false, 0, false, places);
		expect(z).toBe('Europe/Paris,Chennai~Asia/Kolkata');
		expect(startingPlaces(z, null, CPH, COPENHAGEN)).toEqual([PARIS, CHENNAI]);
		// The page's own address, on a reload, keeps the name.
		expect(pageParams('', 0, false, places, LOCAL).z).toBe(z);
		expect(startingPlaces(z, keepPlaces(places), 'Europe/Paris', LOCAL)).toEqual(places);
		expect(windowText(places, NOW, 60, false)).toBe(
			'Central European Time: Fri 13 Nov 2026 13:00 – 14:00 CET, UTC+01:00\nChennai: Fri 13 Nov 2026 17:30 – 18:30 IST, UTC+05:30',
		);
	});

	it('words the hints and notes for local time', () => {
		expect(readMoment('2026-10-25 02:30', LOCAL, NOW)).toMatchObject({
			hint: 'Read as date and time. No zone given, so taken as local time. That time happens twice in local time, as clocks go back then; this is the first, at UTC+02:00. Add UTC+01:00 after the time for the second.',
		});
		const note = (places: typeof COPENHAGEN[]) => clockNotices(places, utc('2026-10-20T10:00:00Z'), 0, false)[0].text;
		expect(note([LOCAL, COPENHAGEN])).toMatch(/^Local time and Copenhagen: clocks go back/);
		expect(note([COPENHAGEN, LOCAL])).toMatch(/^Copenhagen and local time: clocks go back/);
	});

	it('leaves defaults out of the address', () => {
		expect(pageParams(' Nov 13 16:40 ', 90, true, [COPENHAGEN, UTC], COPENHAGEN)).toEqual({ t: 'Nov 13 16:40', d: '90', h: '12', z: '', in: '', as: '' });
		expect(pageParams('', 0, false, [COPENHAGEN, CHENNAI], COPENHAGEN)).toEqual({ t: '', d: '', h: '', z: 'Europe/Copenhagen,Chennai~Asia/Kolkata', in: '', as: '' });
		expect(pageParams('Nov 13 16:40 CST', 0, false, [COPENHAGEN], COPENHAGEN, null, 480).as).toBe('480');
		// The zone text is read in, unless it is the first zone.
		expect(pageParams('Nov 13 16:40', 0, false, [COPENHAGEN, CHENNAI], COPENHAGEN, 'Asia/Kolkata').in).toBe('Asia/Kolkata');
		expect(pageParams('Nov 13 16:40', 0, false, [COPENHAGEN, CHENNAI], COPENHAGEN, CPH).in).toBe('');
	});

	it('shares a link that opens the same view for anyone, at any time', () => {
		const places = [COPENHAGEN, CHENNAI];
		// Now becomes the minute shown; the zones and the clock are named even when defaults.
		const live = shareParams(utc('2026-11-13T12:00:42.5Z'), true, 0, false, places);
		expect(live).toEqual({ t: '2026-11-13T13:00:00+01:00', d: '', h: '24', z: 'Europe/Copenhagen,Chennai~Asia/Kolkata', in: '', as: '' });
		expect(shareParams(NOW, false, 90, true, [COPENHAGEN]).z).toBe('Europe/Copenhagen');
		// A log line read without a year, and in another listed zone, opens on the same moment a
		// year later, wherever the opener is.
		const reading = readMoment('Nov 13 16:40:51', CHENNAI, NOW);
		if ('error' in reading) throw new Error(reading.error);
		const shared = shareParams(reading.at, false, 0, false, places);
		expect(shared.t).toBe('2026-11-13T12:10:51+01:00');
		const opened = readMoment(shared.t, decodePlaces(shared.z)[0], utc('2027-12-01T00:00:00Z'));
		expect('at' in opened && opened.at).toEqual(reading.at);
	});

	it('reads text in a listed zone, or the first', () => {
		expect(readingPlace([COPENHAGEN, CHENNAI], 'Asia/Kolkata')).toBe(CHENNAI);
		expect(readingPlace([COPENHAGEN, CHENNAI], 'America/New_York')).toBe(COPENHAGEN);
		expect(readingPlace([COPENHAGEN, CHENNAI], null)).toBe(COPENHAGEN);
	});
});

describe('the moment in the box', () => {
	it('is now when the box is empty', () => {
		expect(readMoment('  ', COPENHAGEN, NOW)).toEqual({ at: NOW, live: true, assumed: false, hint: LIVE_HINT });
	});

	it('takes a time with no zone as the first zone’s', () => {
		const reading = readMoment('2026-11-13 16:40', COPENHAGEN, NOW);
		expect(reading).toMatchObject({ live: false, assumed: true });
		expect('at' in reading && reading.at.toISOString()).toBe('2026-11-13T15:40:00.000Z');
		expect('hint' in reading && reading.hint).toMatch(/\. No zone given, so taken as Copenhagen time\.$/);
	});

	it('keeps a zone the text names', () => {
		const reading = readMoment('2026-11-13T16:40:00Z', COPENHAGEN, NOW);
		expect(reading).toMatchObject({ live: false, assumed: false });
		expect('hint' in reading && reading.hint).not.toContain('No zone given');
	});

	it('says what to type when nothing can be read', () => {
		expect(readMoment('no time here', COPENHAGEN, NOW)).toEqual({ error: 'No date or time found in that. Try 2026-11-13 16:40, Nov 13 16:40:51 or a Unix time.' });
	});

	it('writes a picked moment back as wall-clock time', () => {
		expect(wall(utc('2026-11-13T15:40:51Z'), CPH)).toBe('2026-11-13 16:40');
		expect(wall(utc('2026-11-13T15:40:51Z'), 'Asia/Kolkata')).toBe('2026-11-13 21:10');
	});
});

describe('steps', () => {
	it('moves by half hours onto :00 and :30', () => {
		const odd = utc('2026-11-13T17:37:00Z');
		expect(stepHalfHour(odd, 1).toISOString()).toBe('2026-11-13T18:00:00.000Z');
		expect(stepHalfHour(odd, -1).toISOString()).toBe('2026-11-13T17:30:00.000Z');
		const even = utc('2026-11-13T17:30:00Z');
		expect(stepHalfHour(even, 1).toISOString()).toBe('2026-11-13T18:00:00.000Z');
		expect(stepHalfHour(even, -1).toISOString()).toBe('2026-11-13T17:00:00.000Z');
	});

	it('keeps the wall-clock time across a change of daylight saving time', () => {
		// Copenhagen leaves summer time on Sunday 25 October 2026.
		const saturday = utc('2026-10-24T07:00:00Z'); // 09:00 CEST
		expect(shiftDays(saturday, CPH, 1).toISOString()).toBe('2026-10-25T08:00:00.000Z'); // 09:00 CET
		expect(shiftDays(saturday, CPH, -1).toISOString()).toBe('2026-10-23T07:00:00.000Z');
		expect(onDate(saturday, CPH, 2026, 12, 31).toISOString()).toBe('2026-12-31T08:00:00.000Z');
	});

	it('starts the strip at the first zone’s midnight', () => {
		expect(startOfDay(NOW, CPH).toISOString()).toBe('2026-11-12T23:00:00.000Z');
		expect(startOfDay(NOW, 'Asia/Kolkata').toISOString()).toBe('2026-11-12T18:30:00.000Z');
	});
});

describe('the window', () => {
	it('takes whole half hours up to a day from the link', () => {
		expect([linkedMinutes('90'), linkedMinutes('1440'), linkedMinutes('45'), linkedMinutes('1470'), linkedMinutes('-30'), linkedMinutes(null), linkedMinutes('x')]).toEqual([90, 1440, 0, 0, 0, 0, 0]);
	});

	it('names a length that is not on the list', () => {
		expect(durationLabel(150)).toBe('2 hours 30 minutes');
		expect(durationLabel(60)).toBe('1 hour');
		expect(durationLabel(30)).toBe('30 minutes');
		expect(durationLabel(61)).toBe('1 hour 1 minute');
	});

	it('reads a typed window length in half hours, up to a day', () => {
		for (const text of ['2:30', '2 h 30 min', '2h30', '2.5', '2.5 h', '150 min', '150m', ' 2:30 ']) expect(parseLength(text)).toBe(150);
		expect(parseLength('12')).toBe(720);
		expect(parseLength('24:00')).toBe(1440);
		expect(parseLength('2:15')).toBe('The strip works in half hours: try 2:00 or 2:30.');
		expect(parseLength('25')).toBe('A window runs from half an hour to a day.');
		expect(parseLength('0')).toBe('A window runs from half an hour to a day.');
		expect(parseLength('soon')).toBe('Give hours and minutes, such as 2:30 or 2 h 30 min.');
	});

	it('marks the half hour of a single moment, or the window', () => {
		const at = utc('2026-11-13T17:37:00Z');
		expect(marked(at, at)).toEqual([utc('2026-11-13T17:30:00Z').getTime(), utc('2026-11-13T18:00:00Z').getTime()]);
		const end = utc('2026-11-13T19:07:00Z');
		expect(marked(at, end)).toEqual([at.getTime(), end.getTime()]);
	});

	it('covers parts of hours', () => {
		const start = 0;
		expect(cover(start, 0.25 * HOUR, 0.75 * HOUR)).toEqual({ left: 0.25, right: 0.75, selected: true, first: true, last: true });
		expect(cover(start, -HOUR, 2 * HOUR)).toEqual({ left: 0, right: 1, selected: true, first: false, last: false });
		expect(cover(start, HOUR, 2 * HOUR)).toEqual({ left: 1, right: 1, selected: false, first: false, last: false });
		// A window ending on the hour's end ends in it; one starting on its start starts in it.
		expect(cover(start, 0, HOUR)).toMatchObject({ first: true, last: true });
		// A single moment has no length: it is in the hour it falls in, at its exact place.
		expect(cover(start, 0.7 * HOUR, 0.7 * HOUR)).toEqual({ left: 0.7, right: 0.7, selected: true, first: true, last: true });
		expect(cover(start, 0, 0)).toMatchObject({ selected: true });
		expect(cover(start, HOUR, HOUR)).toMatchObject({ selected: false });
	});

	it('shades night, working hours and the edges between', () => {
		expect([0, 5, 6, 7, 8, 16, 17, 21, 22, 23].map(hourKind)).toEqual(['night', 'night', 'edge', 'edge', 'work', 'work', 'edge', 'edge', 'night', 'night']);
		expect([0, 9, 12, 13, 23].map((h) => hourLabel(h, true))).toEqual(['12', '9', '12', '1', '11']);
		expect(hourLabel(13, false)).toBe('13');
	});
});

describe('dragging on the strip', () => {
	const window: [number, number] = [4 * HALF, 8 * HALF];
	const slot = (n: number): [number, number] => [n * HALF, (n + 1) * HALF];

	it('grabs an end near it, the window inside it, and marks a new one elsewhere', () => {
		expect(gripFor([3, 40], slot(4), window)).toBe('start');
		expect(gripFor([40, 6], slot(7), window)).toBe('end');
		expect(gripFor([5, 5], slot(4), window)).toBe('end');
		expect(gripFor([7, 40], slot(5), window)).toBe('move');
		expect(gripFor([60, 90], slot(1), window)).toBe('new');
		expect(gripFor([Infinity, Infinity], slot(9), window)).toBe('new');
		expect(gripFor([0, 0], null, window)).toBe('new');
	});

	it('moves an end, keeping at least half an hour', () => {
		expect(dragTo('start', 4, 2, window, 0)).toEqual([2 * HALF, 8 * HALF]);
		expect(dragTo('start', 4, 10, window, 0)).toEqual([7 * HALF, 8 * HALF]);
		expect(dragTo('end', 8, 11, window, 0)).toEqual([4 * HALF, 11 * HALF]);
		expect(dragTo('end', 8, 1, window, 0)).toEqual([4 * HALF, 5 * HALF]);
	});

	it('moves the window, or marks a new one from the anchor to the pointer', () => {
		expect(dragTo('move', 5, 7, window, 0)).toEqual([6 * HALF, 10 * HALF]);
		expect(dragTo('move', 5, 3, window, 0)).toEqual([2 * HALF, 6 * HALF]);
		expect(dragTo('new', 10, 12, window, 0)).toEqual([10 * HALF, 13 * HALF]);
		expect(dragTo('new', 12, 10, window, 1000)).toEqual([1000 + 10 * HALF, 1000 + 13 * HALF]);
	});
});

describe('text', () => {
	const at = utc('2026-11-13T15:40:51Z');

	it('writes a moment with seconds, and a window without', () => {
		expect(windowLine(CPH, at, 0, false)).toBe('Fri 13 Nov 2026 16:40:51');
		expect(windowLine(CPH, at, 90, false)).toBe('Fri 13 Nov 2026 16:40 – 18:10');
		expect(windowLine(CPH, utc('2026-11-13T22:00:00Z'), 240, false)).toBe('Fri 13 Nov 2026 23:00 – Sat 14 Nov 2026 03:00');
	});

	it('names the zone, and how far ahead of the first one it is', () => {
		expect(zoneTags(at, CPH)).toEqual(['CET', 'UTC+01:00']);
		// The same name twice is shown once.
		expect(zoneTags(at, 'UTC')).toEqual(['UTC']);
		// On the strip and in the add box, the offset in parentheses, never after a dot.
		expect(withOffset('CET', 'UTC+01:00')).toBe('CET (UTC+01:00)');
		expect(withOffset('UTC', 'UTC')).toBe('UTC');
		expect(withOffset('', 'UTC+05:45')).toBe('UTC+05:45');
		expect(withOffset('India Standard Time', '')).toBe('India Standard Time');
		// The tz database's name where the browser gives none, never an ambiguous one.
		expect(zoneTags(at, 'Asia/Tokyo')).toEqual(['JST', 'UTC+09:00']);
		expect(zoneTags(at, 'Asia/Seoul')).toEqual(['KST', 'UTC+09:00']);
		expect(zoneTags(at, 'Asia/Shanghai')).toEqual(['UTC+08:00']);
		expect(aheadOf(at, 'Asia/Kolkata', CPH)).toBe('+4 h 30 m');
		expect(aheadOf(at, 'UTC', CPH)).toBe('−1 h');
		expect(aheadOf(at, CPH, CPH)).toBe('');
	});

	it('copies every zone’s line', () => {
		expect(windowText([COPENHAGEN, CHENNAI], at, 60, false)).toBe(
			'Copenhagen: Fri 13 Nov 2026 16:40 – 17:40 CET, UTC+01:00\nChennai: Fri 13 Nov 2026 21:10 – 22:10 IST, UTC+05:30',
		);
	});
});

describe('a window across a clock change', () => {
	it('gives each end its own offset, going forward and back', () => {
		// 22:00 CET on 28 March for five hours ends at 04:00 CEST.
		const spring = utc('2026-03-28T21:00:00Z');
		expect(endTags(CPH, spring, 300)).toEqual([['CET', 'UTC+01:00'], ['CEST', 'UTC+02:00']]);
		expect(windowText([COPENHAGEN, CHENNAI], spring, 300, false)).toBe(
			'Copenhagen: Sat 28 Mar 2026 22:00 CET, UTC+01:00 – Sun 29 Mar 2026 04:00 CEST, UTC+02:00\nChennai: Sun 29 Mar 2026 02:30 – 07:30 IST, UTC+05:30',
		);
		expect(offsetWords(CPH, spring, 300)).toBe('CET, UTC+01:00 → CEST, UTC+02:00');
		// 01:30 CEST on 25 October for three hours ends at 03:30 CET.
		const autumn = utc('2026-10-24T23:30:00Z');
		expect(windowText([COPENHAGEN], autumn, 180, true)).toBe('Copenhagen: Sun 25 Oct 2026 1:30 am CEST, UTC+02:00 – 3:30 am CET, UTC+01:00');
	});

	it('keeps one offset when nothing changes, and for a single moment', () => {
		expect(endTags(CPH, utc('2026-11-13T21:00:00Z'), 300)).toBeNull();
		expect(endTags(CPH, utc('2026-03-29T00:30:00Z'), 0)).toBeNull();
		expect(offsetWords(CPH, utc('2026-11-13T21:00:00Z'), 300)).toBe('CET, UTC+01:00');
		expect(offsetWords('Asia/Kolkata', utc('2026-03-28T21:00:00Z'), 300)).toBe('IST, UTC+05:30');
	});
});

describe('a range typed in the box', () => {
	it('reads the start and the window to the end time, the next day if need be', () => {
		expect(splitRange('2026-11-13 22:00–02:00')).toEqual({ start: '2026-11-13 22:00', hour: 2, minute: 0 });
		const reading = readMoment('2026-11-13 22:00 – 01:30', COPENHAGEN, NOW);
		expect(reading).toMatchObject({ at: utc('2026-11-13T21:00:00Z'), minutes: 210 });
		expect('hint' in reading && reading.hint).toBe('Read as date and time. No zone given, so taken as Copenhagen time. A window to 01:30 the next day: 3 h 30 min.');
		expect(readMoment('Nov 13 16:00 to 17:30', COPENHAGEN, NOW)).toMatchObject({ at: utc('2026-11-13T15:00:00Z'), minutes: 90 });
		expect(readMoment('4:00 pm until 6:00 pm', COPENHAGEN, NOW)).toMatchObject({ at: utc('2026-11-13T15:00:00Z'), minutes: 120 });
	});

	it('takes a zone after the end for both ends, and keeps a stated offset', () => {
		expect(readMoment('2026-11-13 22:00–02:00 UTC', COPENHAGEN, NOW)).toMatchObject({ at: utc('2026-11-13T22:00:00Z'), minutes: 240 });
		expect(readMoment('2026-11-13T22:00:00-05:00 – 23:00', COPENHAGEN, NOW)).toMatchObject({ at: utc('2026-11-14T03:00:00Z'), minutes: 60 });
	});

	it('counts real time across a clock change', () => {
		// Copenhagen on 28 March: 22:00 CET to 04:00 CEST is five hours.
		expect(readMoment('2026-03-28 22:00–04:00', COPENHAGEN, NOW)).toMatchObject({ at: utc('2026-03-28T21:00:00Z'), minutes: 300 });
	});

	it('sets no length the strip cannot show, and leaves other text alone', () => {
		const odd = readMoment('2026-11-13 22:00–22:45', COPENHAGEN, NOW);
		expect(odd).toMatchObject({ at: utc('2026-11-13T21:00:00Z') });
		expect('minutes' in odd && odd.minutes).toBeFalsy();
		expect('hint' in odd && odd.hint).toContain('The window to 22:45 was not set: the strip works in half hours, up to a day.');
		// A time with an offset, a log message with a dash, a date: not ranges.
		expect(splitRange('2026-11-13 22:00-02:00')).toBeNull();
		expect(splitRange('Nov 13 16:40:51 %LINK-3-UPDOWN: Gi1/0/1 - changed')).toBeNull();
		expect(splitRange('2026-11-13')).toBeNull();
		expect('minutes' in readMoment('Nov 13 16:40:51', COPENHAGEN, NOW)).toBe(false);
	});
});

describe('abbreviations used for more than one zone', () => {
	it('takes the first meaning, says so and offers the others', () => {
		const reading = readMoment('*Nov 13 16:40:51.123 CST: %LINK-3-UPDOWN', COPENHAGEN, NOW);
		expect(reading).toMatchObject({
			at: utc('2026-11-13T22:40:51.123Z'),
			hint: 'Read as date and time, year not given, so 2026, CST (UTC-06:00). CST is taken as North American Central Standard Time.',
			others: [{ name: 'China Standard Time', offset: 480 }],
		});
	});

	it('reads it in another meaning when asked, and offers the first back', () => {
		const reading = readMoment('Nov 13 16:40:51 CST', COPENHAGEN, NOW, 480);
		expect(reading).toMatchObject({ at: utc('2026-11-13T08:40:51Z'), others: [{ name: 'North American Central Standard Time', offset: -360 }] });
		expect('hint' in reading && reading.hint).toContain('CST (UTC+08:00). CST is taken as China Standard Time.');
		// IST has two others, offered with their offsets.
		const ist = readMoment('Nov 13 16:40:51 IST', COPENHAGEN, NOW, 120);
		expect('others' in ist && ist.others!.map(meaningLabel)).toEqual(['India Standard Time, UTC+05:30', 'Irish Standard Time, UTC+01:00']);
	});

	it('ignores an offset that is not one of its meanings, and abbreviations with one meaning', () => {
		expect(readMoment('Nov 13 16:40:51 CST', COPENHAGEN, NOW, 330)).toMatchObject({ at: utc('2026-11-13T22:40:51Z') });
		const cet = readMoment('Nov 13 16:40:51 CET', COPENHAGEN, NOW, 480);
		expect(cet).toMatchObject({ at: utc('2026-11-13T15:40:51Z') });
		expect('others' in cet && cet.others).toBeFalsy();
	});
});

describe('clock changes', () => {
	const BERLIN = { name: 'Berlin', zone: 'Europe/Berlin' };
	const NEW_YORK = { name: 'New York', zone: 'America/New_York' };
	const YEAR = [utc('2026-01-01T00:00:00Z'), utc('2027-01-01T00:00:00Z')] as const;

	it('says what a change does to the clock', () => {
		const [spring, autumn] = clockChanges(...YEAR, CPH);
		expect(changeWords(spring, false)).toBe('clocks go forward 1 h on Sun 29 Mar: 02:00 becomes 03:00');
		expect(changeWords(autumn, false)).toBe('clocks go back 1 h on Sun 25 Oct: 03:00 becomes 02:00, so 02:00 to 03:00 happens twice');
		expect(changeWords(autumn, true)).toBe('clocks go back 1 h on Sun 25 Oct: 3:00 am becomes 2:00 am, so 2:00 am to 3:00 am happens twice');
		// Lord Howe Island goes back half an hour.
		expect(changeWords(clockChanges(...YEAR, 'Australia/Lord_Howe')[0], false)).toBe('clocks go back 30 min on Sun 5 Apr: 02:00 becomes 01:30, so 01:30 to 02:00 happens twice');
	});

	it("names changes from the strip's day to a week after, zones sharing one note", () => {
		const places = [COPENHAGEN, BERLIN, CHENNAI, NEW_YORK];
		// Tuesday 20 October: Copenhagen and Berlin change on the 25th, New York not until 1 November.
		expect(clockNotices(places, utc('2026-10-20T10:00:00Z'), 0, false)).toEqual([
			{ during: false, text: 'Copenhagen and Berlin: clocks go back 1 h on Sun 25 Oct: 03:00 becomes 02:00, so 02:00 to 03:00 happens twice.' },
		]);
		expect(clockNotices(places, utc('2026-10-26T10:00:00Z'), 0, false)).toEqual([
			{ during: false, text: 'New York: clocks go back 1 h on Sun 1 Nov: 02:00 becomes 01:00, so 01:00 to 02:00 happens twice.' },
		]);
		// A change earlier on the day shown on the strip is named too.
		expect(clockNotices([COPENHAGEN], utc('2026-10-25T20:00:00Z'), 0, false)).toHaveLength(1);
		expect(clockNotices([COPENHAGEN], utc('2026-10-26T00:00:00Z'), 0, false)).toEqual([]);
		expect(clockNotices([CHENNAI, UTC], utc('2026-10-20T10:00:00Z'), 60, false)).toEqual([]);
	});

	it('says how a window across a change runs by the clock, first', () => {
		// 23:30 UTC on 24 October for three hours: 01:30 summer time to 03:30 winter time.
		const notes = clockNotices([COPENHAGEN, NEW_YORK], utc('2026-10-24T23:30:00Z'), 180, false);
		expect(notes[0]).toEqual({
			during: true,
			text: 'Copenhagen: clocks go back 1 h on Sun 25 Oct: 03:00 becomes 02:00, so 02:00 to 03:00 happens twice. This is during the window: by the clock there it runs 01:30 to 03:30, 2 h on the clock for 3 h of real time.',
		});
		// New York changes on 1 November at 06:00 UTC, just over a week after the window ends.
		expect(notes).toHaveLength(1);
		// Going forward, the window is longer on the clock.
		expect(clockNotices([COPENHAGEN, BERLIN], utc('2026-03-29T00:30:00Z'), 60, false)[0].text).toMatch(
			/^Copenhagen and Berlin: .* by the clock in each it runs 01:30 to 03:30, 2 h on the clock for 1 h of real time\.$/,
		);
		// A window that ends as the clocks change has its end read in the new time, so it is
		// named too; one that starts as they change is wholly in the new time.
		expect(clockNotices([COPENHAGEN], utc('2026-10-25T00:00:00Z'), 60, false)[0]).toEqual({
			during: true,
			text: 'Copenhagen: clocks go back 1 h on Sun 25 Oct: 03:00 becomes 02:00, so 02:00 to 03:00 happens twice. The window ends as this happens, so its end is read in the new time: by the clock there it runs 02:00 to 02:00, 0 min on the clock for 1 h of real time.',
		});
		expect(clockNotices([COPENHAGEN], utc('2026-03-28T21:00:00Z'), 240, false)[0].text).toMatch(/ends as this happens.* runs 22:00 to 03:00, 5 h on the clock for 4 h of real time\.$/);
		expect(clockNotices([COPENHAGEN], utc('2026-10-25T01:00:00Z'), 60, false)[0].during).toBe(false);
	});

	it('explains a typed time the first zone skips or has twice', () => {
		expect(readMoment('2026-03-29 02:30', COPENHAGEN, NOW)).toMatchObject({
			at: utc('2026-03-29T01:30:00Z'),
			hint: 'Read as date and time. No zone given, so taken as Copenhagen time. That time does not happen in Copenhagen, as clocks go forward then, so it is read as 03:30.',
		});
		expect(readMoment('2026-10-25 02:30', COPENHAGEN, NOW)).toMatchObject({
			at: utc('2026-10-25T00:30:00Z'),
			hint: 'Read as date and time. No zone given, so taken as Copenhagen time. That time happens twice in Copenhagen, as clocks go back then; this is the first, at UTC+02:00. Add UTC+01:00 after the time for the second.',
		});
	});

	it('keeps which of a repeated time was picked', () => {
		expect(wall(utc('2026-10-25T00:30:00Z'), CPH)).toBe('2026-10-25 02:30 UTC+02:00');
		expect(wall(utc('2026-10-25T01:30:00Z'), CPH)).toBe('2026-10-25 02:30 UTC+01:00');
		expect(wall(utc('2026-10-25T02:30:00Z'), CPH)).toBe('2026-10-25 03:30');
		for (const at of [utc('2026-10-25T00:30:00Z'), utc('2026-10-25T01:30:00Z')]) {
			expect('at' in readMoment(wall(at, CPH), COPENHAGEN, NOW) && (readMoment(wall(at, CPH), COPENHAGEN, NOW) as { at: Date }).at).toEqual(at);
		}
	});
});

describe('where the strip starts', () => {
	// Copenhagen in December is UTC+01:00: midnight on 5 December is 23:00 UTC on the 4th.
	const MIDNIGHT = '2026-12-04T23:00:00.000Z';
	const NOON = '2026-12-05T11:00:00.000Z';
	const start = (iso: string, minutes = 0, current: string | null = null) => stripStart(utc(iso), minutes, CPH, current === null ? null : utc(current).getTime()).toISOString();

	it("starts at the first zone's midnight while the moment or window leaves an hour at the end", () => {
		expect(start('2026-12-05T08:00:00Z')).toBe(MIDNIGHT);
		expect(start('2026-12-05T21:59:00Z')).toBe(MIDNIGHT); // 22:59, more than an hour before midnight
		expect(start('2026-12-05T19:00:00Z', 120)).toBe(MIDNIGHT); // 20:00 to 22:00
	});

	it('starts at noon when the moment or window runs into the last hour or past midnight', () => {
		expect(start('2026-12-05T22:13:00Z')).toBe(NOON); // 23:13
		expect(start('2026-12-05T22:00:00Z')).toBe(NOON); // 23:00, the start of the last hour
		expect(start('2026-12-05T20:00:00Z', 240)).toBe(NOON); // 21:00 to 01:00
		// The next day at the same time starts at that day's noon, not at the edge.
		expect(start('2026-12-06T22:13:00Z')).toBe('2026-12-06T11:00:00.000Z');
	});

	it('keeps the start shown while the window fits in it', () => {
		// Shown from noon, a moment at 13:00 or the next morning stays where it is.
		expect(start('2026-12-05T12:00:00Z', 60, NOON)).toBe(NOON);
		expect(start('2026-12-06T08:00:00Z', 60, NOON)).toBe(NOON);
		// Before the start, or too near its end, it moves.
		expect(start('2026-12-05T08:00:00Z', 60, NOON)).toBe(MIDNIGHT);
		expect(start('2026-12-06T10:30:00Z', 0, NOON)).toBe('2026-12-05T23:00:00.000Z');
	});

	it('starts an hour before a window too long for midnight or noon', () => {
		// 10:00 for 20 hours ends at 06:00 the next day: past midnight's strip, and before noon.
		expect(start('2026-12-05T09:00:00Z', 1200)).toBe('2026-12-05T08:00:00.000Z');
	});

	it("starts on the first zone's own midnight and noon", () => {
		expect(stripStart(utc('2026-12-05T18:00:00Z'), 0, 'Asia/Kolkata').toISOString()).toBe('2026-12-05T06:30:00.000Z'); // 23:30 in Kolkata
	});
});
