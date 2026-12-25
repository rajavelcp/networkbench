import { describe, expect, it } from 'vitest';
import { abbreviation, cityOf, clockChanges, formatClock, formatDay, formatOffset, formatSpan, formatTime, fromZone, homeZone, isZone, isoIn, languageZone, longName, offsetAt, parseTimestamp, partsIn, relativeTo, searchZones, wallFit, zoneIndex } from '../src/lib/time';

const utc = (iso: string) => new Date(iso);
const CPH = 'Europe/Copenhagen';
// Friday 13 November 2026, 12:00 UTC.
const NOW = utc('2026-11-13T12:00:00Z');
const read = (text: string, zone = CPH) => parseTimestamp(text, zone, NOW)?.date.toISOString();

describe('zones', () => {
	it('gives the wall-clock time in a zone', () => {
		expect(partsIn(utc('2026-11-13T21:00:00Z'), CPH)).toEqual({ year: 2026, month: 11, day: 13, hour: 22, minute: 0, second: 0, weekday: 5 });
		expect(partsIn(utc('2026-11-13T21:00:00Z'), 'Asia/Kolkata')).toMatchObject({ day: 14, hour: 2, minute: 30, weekday: 6 });
		expect(partsIn(utc('2026-11-13T00:00:00Z'), 'UTC')).toMatchObject({ day: 13, hour: 0 });
	});

	it('knows offsets, with daylight saving', () => {
		expect(offsetAt(utc('2026-01-15T12:00:00Z'), CPH)).toBe(60);
		expect(offsetAt(utc('2026-07-15T12:00:00Z'), CPH)).toBe(120);
		expect(offsetAt(utc('2026-07-15T12:00:00Z'), 'America/New_York')).toBe(-240);
		expect(offsetAt(utc('2026-07-15T12:00:00Z'), 'Asia/Kolkata')).toBe(330);
		expect(offsetAt(utc('2026-07-15T12:00:00Z'), 'UTC')).toBe(0);
	});

	it('turns a wall-clock time in a zone into a moment', () => {
		expect(fromZone(2026, 11, 13, 22, 0, 0, CPH).toISOString()).toBe('2026-11-13T21:00:00.000Z');
		expect(fromZone(2026, 7, 13, 22, 0, 0, CPH).toISOString()).toBe('2026-07-13T20:00:00.000Z');
		expect(fromZone(2026, 11, 13, 9, 30, 0, 'Asia/Kolkata').toISOString()).toBe('2026-11-13T04:00:00.000Z');
		expect(fromZone(2026, 11, 13, 17, 0, 0, 'America/Los_Angeles').toISOString()).toBe('2026-11-14T01:00:00.000Z');
	});

	it('copes with the hours around a clock change', () => {
		// Clocks go forward in Copenhagen on 29 March 2026 at 02:00: 02:30 does not exist.
		expect(fromZone(2026, 3, 29, 1, 30, 0, CPH).toISOString()).toBe('2026-03-29T00:30:00.000Z');
		expect(fromZone(2026, 3, 29, 3, 30, 0, CPH).toISOString()).toBe('2026-03-29T01:30:00.000Z');
		expect(fromZone(2026, 3, 29, 2, 30, 0, CPH).toISOString()).toBe('2026-03-29T01:30:00.000Z');
		// They go back on 25 October 2026 at 03:00: 02:30 happens twice, and the first is used.
		expect(fromZone(2026, 10, 25, 2, 30, 0, CPH).toISOString()).toBe('2026-10-25T00:30:00.000Z');
		expect(fromZone(2026, 10, 25, 3, 30, 0, CPH).toISOString()).toBe('2026-10-25T02:30:00.000Z');
	});

	it('formats offsets, names and days', () => {
		expect(formatOffset(0)).toBe('UTC');
		expect(formatOffset(60)).toBe('UTC+01:00');
		expect(formatOffset(-300)).toBe('UTC-05:00');
		expect(formatOffset(330)).toBe('UTC+05:30');
		expect(abbreviation(utc('2026-01-15T12:00:00Z'), CPH)).toBe('CET');
		expect(abbreviation(utc('2026-07-15T12:00:00Z'), CPH)).toBe('CEST');
		expect(abbreviation(utc('2026-07-15T12:00:00Z'), 'America/New_York')).toBe('EDT');
		expect(abbreviation(NOW, 'UTC')).toBe('UTC');
		// London is GMT in winter, never "UTC", which some browsers give in en-US.
		expect(abbreviation(utc('2026-01-15T12:00:00Z'), 'Europe/London')).toBe('GMT');
		expect(abbreviation(utc('2026-07-15T12:00:00Z'), 'Europe/London')).toBe('BST');
		expect(longName(utc('2026-01-15T12:00:00Z'), 'Europe/London')).toBe('Greenwich Mean Time');
		expect(longName(utc('2026-01-15T12:00:00Z'), 'Asia/Kolkata')).toBe('India Standard Time');
		expect(cityOf('America/Los_Angeles')).toBe('Los Angeles');
		const p = partsIn(utc('2026-11-13T21:05:09Z'), CPH);
		expect(formatDay(p)).toBe('Fri 13 Nov 2026');
		expect(formatTime(p)).toBe('22:05');
		expect(formatTime(p, true)).toBe('22:05:09');
		expect(formatClock(p, false)).toBe('22:05');
		expect(formatClock(p, true)).toBe('10:05 pm');
		expect(formatClock(p, true, true)).toBe('10:05:09 pm');
		expect(formatClock({ ...p, hour: 0 }, true)).toBe('12:05 am');
		expect(formatClock({ ...p, hour: 12 }, true)).toBe('12:05 pm');
		expect(isoIn(utc('2026-11-13T21:05:09Z'), CPH)).toBe('2026-11-13T22:05:09+01:00');
		expect(isoIn(utc('2026-11-13T21:05:09Z'), 'UTC')).toBe('2026-11-13T21:05:09Z');
		expect(isoIn(utc('2026-11-13T21:05:09Z'), 'America/New_York')).toBe('2026-11-13T16:05:09-05:00');
	});

	it('tells real zones from made-up ones', () => {
		expect(isZone('Europe/Copenhagen')).toBe(true);
		expect(isZone('UTC')).toBe(true);
		expect(isZone('Europe/Atlantis')).toBe(false);
	});
});

describe('parseTimestamp', () => {
	it('reads Unix time at each precision', () => {
		expect(read('1794603600')).toBe('2026-11-13T21:00:00.000Z');
		expect(read('1794603600.25')).toBe('2026-11-13T21:00:00.250Z');
		expect(read('1794603600123')).toBe('2026-11-13T21:00:00.123Z');
		expect(read('1794603600123456')).toBe('2026-11-13T21:00:00.123Z');
		expect(read('1794603600123456789')).toBe('2026-11-13T21:00:00.123Z');
		expect(parseTimestamp('1794603600', CPH, NOW)!.read).toBe('Unix time in seconds');
	});

	it('reads ISO 8601 with a zone', () => {
		expect(read('2026-11-13T21:00:00Z')).toBe('2026-11-13T21:00:00.000Z');
		expect(read('2026-11-13T22:00:00+01:00')).toBe('2026-11-13T21:00:00.000Z');
		expect(read('2026-11-13T16:00:00.500-0500')).toBe('2026-11-13T21:00:00.500Z');
		expect(read('2026-11-13 21:00:00 UTC')).toBe('2026-11-13T21:00:00.000Z');
		expect(parseTimestamp('2026-11-13T22:00:00+01:00', CPH, NOW)!.zone).toBe('stated');
	});

	it('uses the fallback zone when none is stated', () => {
		expect(read('2026-11-13 22:00:00')).toBe('2026-11-13T21:00:00.000Z');
		expect(read('2026-11-13 22:00:00', 'Asia/Kolkata')).toBe('2026-11-13T16:30:00.000Z');
		expect(read('2026-07-13 22:00')).toBe('2026-07-13T20:00:00.000Z');
		expect(parseTimestamp('2026-11-13 22:00:00', CPH, NOW)!.zone).toBe('assumed');
	});

	it('reads syslog and Cisco timestamps', () => {
		// No year: this year, or last year when the date would otherwise be in the future.
		expect(read('Nov 13 16:40:51')).toBe('2026-11-13T15:40:51.000Z');
		expect(read('Dec 24 08:00:00')).toBe('2025-12-24T07:00:00.000Z');
		// The hint names the year taken.
		expect(parseTimestamp('Dec 24 08:00:00', CPH, NOW)!.read).toBe('date and time, year not given, so 2025');
		expect(parseTimestamp('Nov 13 16:40:51', CPH, NOW)!.read).toBe('date and time, year not given, so 2026');
		expect(read('*Nov 13 16:40:51.123: %LINK-3-UPDOWN: Interface Gi1/0/1, changed state to up')).toBe('2026-11-13T15:40:51.123Z');
		expect(read('16:40:51.123 UTC Fri Nov 13 2026')).toBe('2026-11-13T16:40:51.123Z');
		expect(read('16:40:51 CET Fri Nov 13 2026')).toBe('2026-11-13T15:40:51.000Z');
		expect(read('Nov 13 2026 16:40:51 EST')).toBe('2026-11-13T21:40:51.000Z');
		expect(read('<189>Nov 13 16:40:51 sw1 1234: Nov 13 16:40:50.998 CET: %SYS-5-CONFIG_I')).toBe('2026-11-13T15:40:51.000Z');
	});

	it('reads web server and email dates', () => {
		expect(read('13/Nov/2026:16:40:51 +0100')).toBe('2026-11-13T15:40:51.000Z');
		expect(read('Fri, 13 Nov 2026 16:40:51 +0100')).toBe('2026-11-13T15:40:51.000Z');
		expect(read('Fri, 13 Nov 2026 16:40:51 GMT')).toBe('2026-11-13T16:40:51.000Z');
	});

	it('reads numeric dates, day first unless that cannot be', () => {
		expect(read('13.11.2026 22:00')).toBe('2026-11-13T21:00:00.000Z');
		expect(read('13/11/2026 22:00')).toBe('2026-11-13T21:00:00.000Z');
		expect(read('11/13/2026 22:00')).toBe('2026-11-13T21:00:00.000Z');
		expect(read('03/04/2026 12:00')).toBe('2026-04-03T10:00:00.000Z');
		expect(parseTimestamp('03/04/2026 12:00', CPH, NOW)!.read).toContain('day/month/year');
		expect(read('2026/11/13 22:00')).toBe('2026-11-13T21:00:00.000Z');
	});

	it('reads a time or a date on its own', () => {
		expect(read('22:00')).toBe('2026-11-13T21:00:00.000Z');
		expect(read('10:30 pm')).toBe('2026-11-13T21:30:00.000Z');
		expect(read('12:15 am')).toBe('2026-11-12T23:15:00.000Z');
		expect(read('22:00 UTC')).toBe('2026-11-13T22:00:00.000Z');
		expect(read('2026-12-01')).toBe('2026-11-30T23:00:00.000Z');
		expect(read('1 Dec 2026')).toBe('2026-11-30T23:00:00.000Z');
	});

	it('reads a zone only next to the time, or as an offset that cannot be anything else', () => {
		// Numbers and words further along a log line are part of the message.
		expect(read('Nov 13 16:40:51 ap01 client roamed, RSSI -67 dBm')).toBe('2026-11-13T15:40:51.000Z');
		expect(read('Nov 13 16:40:51 sw1 link to CAT switch down')).toBe('2026-11-13T15:40:51.000Z');
		expect(parseTimestamp('Nov 13 16:40:51 ap01 RSSI -67 dBm', CPH, NOW)!.zone).toBe('assumed');
		// Next to the time, in brackets or before a colon, and an offset given in full anywhere.
		expect(read('*Nov 13 16:40:51.123 UTC: %SYS-5-CONFIG_I')).toBe('2026-11-13T16:40:51.123Z');
		expect(read('2026-11-13 16:40 (EST)')).toBe('2026-11-13T21:40:00.000Z');
		expect(read('2026-11-13 16:40 GMT+1')).toBe('2026-11-13T15:40:00.000Z');
		expect(read('16:40 Fri 13 Nov 2026 +0100')).toBe('2026-11-13T15:40:00.000Z');
	});

	it('refuses a day the month does not have', () => {
		for (const text of ['31/02/2026 10:00', '2026-04-31 10:00', '29.02.2026 10:00']) expect(parseTimestamp(text, CPH, NOW), text).toBeNull();
		expect(read('29/02/2028 10:00')).toBe('2028-02-29T09:00:00.000Z');
	});

	it('refuses text with no timestamp in it', () => {
		for (const text of ['', 'hello', 'interface Gi1/0/1', '25:00', '2026-13-45 10:00', '12345']) expect(parseTimestamp(text, CPH, NOW), text).toBeNull();
	});
});

describe('wording', () => {
	it('describes how far away a moment is', () => {
		const at = (minutes: number) => relativeTo(new Date(NOW.getTime() + minutes * 60000), NOW);
		expect(at(0)).toBe('now');
		expect(at(-5)).toBe('5 minutes ago');
		expect(at(60)).toBe('in 1 hour');
		expect(at(-180)).toBe('3 hours ago');
		expect(at(3 * 1440)).toBe('in 3 days');
		expect(at(-400 * 1440)).toBe('13 months ago');
	});

	it('writes spans of time', () => {
		expect(formatSpan(30)).toBe('30 min');
		expect(formatSpan(120)).toBe('2 h');
		expect(formatSpan(90)).toBe('1 h 30 min');
	});
});

describe('homeZone', () => {
	it('uses the country the browser language points to when it keeps the same time', () => {
		expect(homeZone('Europe/Paris', ['en-US', 'da-DK'], NOW)).toBe('Europe/Copenhagen');
		expect(homeZone('Europe/Paris', ['da'], NOW)).toBe('Europe/Copenhagen');
		expect(homeZone('Europe/Paris', ['en-GB', 'es-ES'], NOW)).toBe('Europe/Madrid');
		expect(homeZone('Europe/Berlin', ['sv-SE'], NOW)).toBe('Europe/Stockholm');
	});

	it('says when no language points to a country with the same time', () => {
		expect(languageZone('Europe/Paris', ['en-US', 'da-DK'], NOW)).toBe('Europe/Copenhagen');
		expect(languageZone('Europe/Paris', ['fr-FR'], NOW)).toBe('Europe/Paris');
		for (const languages of [['en-US', 'en'], ['en-GB'], []]) expect(languageZone('Europe/Paris', languages, NOW)).toBeNull();
	});

	it('keeps the browser zone when nothing better is known', () => {
		expect(homeZone('Europe/Paris', ['fr-FR', 'da'], NOW)).toBe('Europe/Paris');
		expect(homeZone('Europe/Paris', ['en-US'], NOW)).toBe('Europe/Paris');
		expect(homeZone('Europe/Paris', ['en-GB'], NOW)).toBe('Europe/Paris');
		expect(homeZone('America/New_York', ['da-DK'], NOW)).toBe('America/New_York');
		expect(homeZone('Europe/Paris', [], NOW)).toBe('Europe/Paris');
		expect(homeZone('Asia/Calcutta', ['en-US'], NOW)).toBe('Asia/Kolkata');
		expect(homeZone('Asia/Calcutta', ['en-IN'], NOW)).toBe('Asia/Kolkata');
		expect(homeZone('Nowhere/Nothing', ['da'], NOW)).toBe('UTC');
	});
});

describe('searchZones', () => {
	const index = zoneIndex(Intl.supportedValuesOf('timeZone'), NOW);
	const found = (query: string, limit = 8) => searchZones(index, query, limit).map((e) => e.name);

	it('finds zones by abbreviation', () => {
		const ist = searchZones(index, 'ist', 20).map((e) => e.zone);
		expect(ist).toContain('Asia/Kolkata');
		expect(ist).toContain('Europe/Dublin');
		expect(ist).toContain('Asia/Jerusalem');
		expect(found('cet', 40)).toContain('Copenhagen');
		expect(found('EST', 40)).toContain('New York');
		expect(found('pst', 40)).toContain('Los Angeles');
		expect(found('utc')[0]).toBe('UTC');
	});

	it('lists well-known cities first', () => {
		expect(found('ist').slice(0, 3).sort()).toEqual(['Dublin', 'Jerusalem', 'Kolkata']);
		// An abbreviation used by several zones lists the one it is read as first.
		expect(searchZones(index, 'ist', 8, NOW)[0].name).toBe('Kolkata');
		expect(searchZones(index, 'cst', 8, NOW)[0].zone).toBe('America/Chicago');
		expect(found('cet').every((name) => ['Amsterdam', 'Berlin', 'Copenhagen', 'Madrid', 'Paris', 'Rome', 'Stockholm', 'Warsaw', 'Zurich', 'Lagos'].includes(name))).toBe(true);
	});

	it('finds cities by name, with the extra cities', () => {
		expect(found('copen')[0]).toBe('Copenhagen');
		expect(found('chennai')[0]).toBe('Chennai');
		for (const [query, name] of [['greenwood', 'Greenwood'], ['fort mill', 'Fort Mill'], ['windsor', 'Windsor'], ['wells', 'Wells']])
			expect(searchZones(index, query)[0]).toMatchObject({ name, zone: 'America/New_York' });
		expect(searchZones(index, 'oakville')[0]).toMatchObject({ name: 'Oakville', zone: 'America/Toronto' });
		expect(searchZones(index, 'port coq')[0]).toMatchObject({ name: 'Port Coquitlam', zone: 'America/Vancouver' });
		expect(found('new york')[0]).toBe('New York');
		expect(found('san fr')[0]).toBe('San Francisco');
		expect(found('istanbul')[0]).toBe('Istanbul');
	});

	it('finds zones by their full name', () => {
		expect(found('india standard')).toContain('Kolkata');
		expect(found('india')[0]).toBe('Kolkata');
		expect(found('pacific', 60)).toContain('Los Angeles');
	});

	it('gives nothing for nonsense or an empty box', () => {
		expect(found('zzzz')).toEqual([]);
		expect(found('  ')).toEqual([]);
	});

	it('describes each entry', () => {
		const kolkata = index.find((e) => e.name === 'Kolkata')!;
		expect(index.some((e) => e.name === 'Calcutta')).toBe(false);
		expect(kolkata.long).toBe('India Standard Time');
		expect(kolkata.abbreviations).toContain('IST');
	});
});

describe('clock changes', () => {
	const YEAR = [utc('2026-01-01T00:00:00Z'), utc('2027-01-01T00:00:00Z')] as const;
	const changes = (zone: string) => clockChanges(...YEAR, zone).map(({ at, before, after }) => [at.toISOString(), before, after]);

	it('finds each change to the minute, with the offsets either side', () => {
		expect(changes(CPH)).toEqual([
			['2026-03-29T01:00:00.000Z', 60, 120],
			['2026-10-25T01:00:00.000Z', 120, 60],
		]);
		expect(changes('America/New_York')).toEqual([
			['2026-03-08T07:00:00.000Z', -300, -240],
			['2026-11-01T06:00:00.000Z', -240, -300],
		]);
		// Lord Howe Island moves its clocks by half an hour, at :30 UTC in October.
		expect(changes('Australia/Lord_Howe')).toEqual([
			['2026-04-04T15:00:00.000Z', 660, 630],
			['2026-10-03T15:30:00.000Z', 630, 660],
		]);
		expect(changes('Asia/Kolkata')).toEqual([]);
		expect(changes('UTC')).toEqual([]);
	});

	it('counts a change after the start and up to the end', () => {
		const at = utc('2026-03-29T01:00:00Z');
		expect(clockChanges(at, utc('2026-03-30T00:00:00Z'), CPH)).toEqual([]);
		expect(clockChanges(utc('2026-03-29T00:59:00Z'), at, CPH)).toHaveLength(1);
		expect(clockChanges(utc('2026-03-28T00:00:00Z'), utc('2026-03-29T00:59:00Z'), CPH)).toEqual([]);
	});

	it('says whether a wall-clock time is skipped, repeated or there once', () => {
		expect(wallFit(2026, 3, 29, 2, 30, CPH)).toBe('skipped');
		expect(wallFit(2026, 3, 29, 3, 0, CPH)).toBe('once');
		expect(wallFit(2026, 3, 29, 1, 59, CPH)).toBe('once');
		expect(wallFit(2026, 10, 25, 2, 0, CPH)).toBe('repeated');
		expect(wallFit(2026, 10, 25, 2, 59, CPH)).toBe('repeated');
		expect(wallFit(2026, 10, 25, 3, 0, CPH)).toBe('once');
		expect(wallFit(2026, 10, 25, 2, 30, 'Asia/Kolkata')).toBe('once');
	});

	it('marks a typed time with no zone that the clocks skip or repeat', () => {
		expect(parseTimestamp('2026-03-29 02:30', CPH, NOW)).toMatchObject({ fit: 'skipped', zone: 'assumed' });
		expect(parseTimestamp('2026-10-25 02:30', CPH, NOW)).toMatchObject({ fit: 'repeated' });
		expect(parseTimestamp('2026-10-25 03:30', CPH, NOW)?.fit).toBeUndefined();
		// A stated offset says which of the two it is.
		expect(parseTimestamp('2026-10-25 02:30 UTC+01:00', CPH, NOW)?.fit).toBeUndefined();
		expect(read('2026-10-25 02:30 UTC+01:00')).toBe('2026-10-25T01:30:00.000Z');
	});
});
