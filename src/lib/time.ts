// Time zone arithmetic and timestamp parsing for the time zone converter. Zone rules come
// from the browser's own time zone database through Intl, so daylight saving is handled.
import { plural } from './format';

export interface Parts {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	second: number;
	// 0 is Sunday.
	weekday: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string) {
	let format = formatters.get(zone);
	if (!format) {
		format = new Intl.DateTimeFormat('en-US', {
			timeZone: zone,
			hourCycle: 'h23',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			second: 'numeric',
			weekday: 'short',
		});
		formatters.set(zone, format);
	}
	return format;
}

// A zone's name in a locale, short (CET) or long (Central European Standard Time). The
// formatters are kept, as the zone search names every zone the browser knows.
const nameFormatters = new Map<string, Intl.DateTimeFormat>();
function zoneName(date: Date, zone: string, locale: string, style: 'short' | 'long' | 'longGeneric'): string {
	const key = `${zone} ${locale} ${style}`;
	let format = nameFormatters.get(key);
	if (!format) nameFormatters.set(key, (format = new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: style })));
	return format.formatToParts(date).find((p) => p.type === 'timeZoneName')?.value ?? '';
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function isZone(zone: string): boolean {
	try {
		formatter(zone);
		return true;
	} catch {
		return false;
	}
}

// The wall-clock date and time of a moment in a zone.
export function partsIn(date: Date, zone: string): Parts {
	const found: Record<string, string> = {};
	for (const part of formatter(zone).formatToParts(date)) found[part.type] = part.value;
	return {
		year: Number(found.year),
		month: Number(found.month),
		day: Number(found.day),
		hour: Number(found.hour),
		minute: Number(found.minute),
		second: Number(found.second),
		weekday: WEEKDAYS.indexOf(found.weekday),
	};
}

// Minutes a zone is ahead of UTC at a moment: 60 for Copenhagen in winter, -300 for New York.
export function offsetAt(date: Date, zone: string): number {
	const p = partsIn(date, zone);
	const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
	return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

// The moment a wall-clock time happens in a zone. A time skipped when clocks go forward is
// moved on by the gap; a time repeated when they go back gives the first of the two.
export function fromZone(year: number, month: number, day: number, hour: number, minute: number, second: number, zone: string, ms = 0): Date {
	const { wall, before, valid } = candidates(year, month, day, hour, minute, second, zone, ms);
	return new Date(valid.length ? Math.min(...valid) : wall - before * 60000);
}

// The moments a wall-clock time can be in a zone. The offset is one of the two in force a day
// either side. Each gives a candidate moment, which counts only if the zone really has that
// offset then: none when clocks go forward past the time, two when they go back over it.
function candidates(year: number, month: number, day: number, hour: number, minute: number, second: number, zone: string, ms = 0) {
	const wall = Date.UTC(year, month - 1, day, hour, minute, second, ms);
	const before = offsetAt(new Date(wall - 86400000), zone);
	const after = offsetAt(new Date(wall + 86400000), zone);
	const offsets = before === after ? [before] : [before, after];
	const valid = offsets.map((offset) => wall - offset * 60000).filter((moment, i) => offsetAt(new Date(moment), zone) === offsets[i]);
	return { wall, before, valid };
}

// Whether a wall-clock time happens once in a zone, not at all (clocks go forward past it) or
// twice (clocks go back over it).
export type Fit = 'once' | 'skipped' | 'repeated';
export function wallFit(year: number, month: number, day: number, hour: number, minute: number, zone: string): Fit {
	const { valid } = candidates(year, month, day, hour, minute, 0, zone);
	return valid.length === 0 ? 'skipped' : valid.length > 1 ? 'repeated' : 'once';
}

// A change of a zone's offset: the first moment of the new one, and the offsets either side,
// in minutes ahead of UTC.
export interface ClockChange {
	at: Date;
	before: number;
	after: number;
}

// Every change of a zone's offset after `from` and up to `to`, to the minute. Offsets are read
// every hour, then the hour in which one changed is halved down to the minute. No zone has
// changed its clocks twice within an hour.
export function clockChanges(from: Date, to: Date, zone: string): ClockChange[] {
	const changes: ClockChange[] = [];
	const MINUTE = 60000;
	const start = Math.floor(from.getTime() / MINUTE) * MINUTE;
	let offset = offsetAt(new Date(start), zone);
	for (let t = start; t < to.getTime(); t += 3600000) {
		const end = Math.min(t + 3600000, Math.ceil(to.getTime() / MINUTE) * MINUTE);
		const next = offsetAt(new Date(end), zone);
		if (next === offset) continue;
		// The new offset is in force at `high`, the old one at `low`.
		let [low, high] = [t, end];
		while (high - low > MINUTE) {
			const middle = low + Math.floor((high - low) / 2 / MINUTE) * MINUTE;
			if (offsetAt(new Date(middle), zone) === offset) low = middle;
			else high = middle;
		}
		changes.push({ at: new Date(high), before: offset, after: next });
		offset = next;
	}
	return changes;
}

// "UTC+01:00", "UTC-05:00", "UTC+05:30", or "UTC" for zero.
export function formatOffset(minutes: number): string {
	if (!minutes) return 'UTC';
	const abs = Math.abs(minutes);
	return `UTC${minutes < 0 ? '-' : '+'}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

// A zone's short name at a moment, such as CET or EDT, where there is one in common use.
// Zones whose time at offset zero is called GMT in the tz database (London and Dublin in winter,
// the rest all year). Some browsers have no name for it and say "GMT+0".
const GMT_ZONES = new Set([
	'Europe/London', 'Europe/Belfast', 'Europe/Guernsey', 'Europe/Isle_of_Man', 'Europe/Jersey', 'GB', 'GB-Eire',
	'Europe/Dublin', 'Eire',
	'Africa/Abidjan', 'Africa/Accra', 'Africa/Bamako', 'Africa/Banjul', 'Africa/Bissau', 'Africa/Conakry', 'Africa/Dakar',
	'Africa/Freetown', 'Africa/Lome', 'Africa/Monrovia', 'Africa/Nouakchott', 'Africa/Ouagadougou', 'Africa/Sao_Tome', 'Africa/Timbuktu',
	'America/Danmarkshavn', 'Atlantic/Reykjavik', 'Atlantic/St_Helena', 'Iceland',
]);

// The tz database's own abbreviation for zones whose time is not shifted for summer and whose
// name some browsers do not give ("GMT+9" for Tokyo). Only names with one meaning among the
// abbreviations the box reads, each checked against its offset when used.
const ZONE_ABBREVIATIONS: Record<string, string> = {
	'Asia/Tokyo': 'JST', Japan: 'JST', 'Asia/Seoul': 'KST', ROK: 'KST', 'Asia/Hong_Kong': 'HKT', Hongkong: 'HKT',
	'Asia/Jakarta': 'WIB', 'Asia/Karachi': 'PKT', 'Africa/Johannesburg': 'SAST', 'Africa/Lagos': 'WAT',
	'Africa/Nairobi': 'EAT', 'Africa/Maputo': 'CAT',
};

export function abbreviation(date: Date, zone: string): string {
	if (zone === 'UTC') return 'UTC';
	for (const locale of ['en-US', 'en-GB', 'en-AU', 'en-IN']) {
		const name = zoneName(date, zone, locale, 'short');
		// "UTC+5" names no zone, and some browsers call London's winter time "UTC": the next
		// locale has its own name ("GMT").
		if (!name || /^(GMT|UTC)[+-]/.test(name) || name === 'UTC') continue;
		return name === 'GMT' && offsetAt(date, zone) === 0 ? 'GMT' : name;
	}
	const offset = offsetAt(date, zone);
	if (offset === 0 && GMT_ZONES.has(zone)) return 'GMT';
	const known = ZONE_ABBREVIATIONS[zone];
	return known && ABBREVIATIONS[known] === offset ? known : '';
}

const two = (n: number) => String(n).padStart(2, '0');

export const formatTime = (p: Parts, seconds = false) => `${two(p.hour)}:${two(p.minute)}${seconds ? `:${two(p.second)}` : ''}`;
// A time on the 24-hour or the 12-hour clock: "22:05" or "10:05 pm".
export function formatClock(p: Parts, twelve: boolean, seconds = false): string {
	if (!twelve) return formatTime(p, seconds);
	return `${p.hour % 12 || 12}:${two(p.minute)}${seconds ? `:${two(p.second)}` : ''} ${p.hour < 12 ? 'am' : 'pm'}`;
}
// "Fri 13 Nov 2026"
export const formatDay = (p: Parts) => `${WEEKDAYS[p.weekday]} ${p.day} ${MONTHS[p.month - 1]} ${p.year}`;
// "2026-11-13"
export const isoDay = (p: Parts) => `${p.year}-${two(p.month)}-${two(p.day)}`;

// ISO 8601 with the zone's offset: 2026-11-13T22:00:00+01:00.
export function isoIn(date: Date, zone: string): string {
	const p = partsIn(date, zone);
	const offset = offsetAt(date, zone);
	const suffix = offset ? formatOffset(offset).slice(3) : 'Z';
	return `${isoDay(p)}T${formatTime(p, true)}${suffix}`;
}

// A zone's city, for showing: "Europe/Copenhagen" gives "Copenhagen".
export const cityOf = (zone: string) => zone.split('/').pop()!.replace(/_/g, ' ');

// Cities that share another city's zone, so they can be found by name: large ones, and places
// asked for (Greenwood and Fort Mill, South Carolina; Windsor, Connecticut; Wells, Maine; Oakville,
// Ontario; Port Coquitlam, British Columbia). A name must not hold a comma, which separates the
// places in the link.
export const CITY_ALIASES: Record<string, string> = {
	Aarhus: 'Europe/Copenhagen', Gothenburg: 'Europe/Stockholm', Bergen: 'Europe/Oslo', Edinburgh: 'Europe/London', Manchester: 'Europe/London',
	Rotterdam: 'Europe/Amsterdam', Frankfurt: 'Europe/Berlin', Munich: 'Europe/Berlin', Hamburg: 'Europe/Berlin', Geneva: 'Europe/Zurich',
	Milan: 'Europe/Rome', Barcelona: 'Europe/Madrid', Lyon: 'Europe/Paris', Krakow: 'Europe/Warsaw', Ankara: 'Europe/Istanbul',
	Chennai: 'Asia/Kolkata', Mumbai: 'Asia/Kolkata', Delhi: 'Asia/Kolkata', Bengaluru: 'Asia/Kolkata', Bangalore: 'Asia/Kolkata', Hyderabad: 'Asia/Kolkata', Pune: 'Asia/Kolkata',
	Beijing: 'Asia/Shanghai', Shenzhen: 'Asia/Shanghai', Guangzhou: 'Asia/Shanghai', Osaka: 'Asia/Tokyo', Busan: 'Asia/Seoul', Hanoi: 'Asia/Bangkok',
	'Abu Dhabi': 'Asia/Dubai', Jeddah: 'Asia/Riyadh', 'Tel Aviv': 'Asia/Jerusalem', Islamabad: 'Asia/Karachi', 'Kuala Lumpur': 'Asia/Kuala_Lumpur',
	'San Francisco': 'America/Los_Angeles', 'San Jose': 'America/Los_Angeles', Seattle: 'America/Los_Angeles', 'Las Vegas': 'America/Los_Angeles', 'San Diego': 'America/Los_Angeles',
	Dallas: 'America/Chicago', Houston: 'America/Chicago', Austin: 'America/Chicago', Minneapolis: 'America/Chicago',
	Boston: 'America/New_York', Washington: 'America/New_York', Atlanta: 'America/New_York', Miami: 'America/New_York', Philadelphia: 'America/New_York',
	Greenwood: 'America/New_York', 'Fort Mill': 'America/New_York', Windsor: 'America/New_York', Wells: 'America/New_York',
	Montreal: 'America/Toronto', Ottawa: 'America/Toronto', Oakville: 'America/Toronto', 'Port Coquitlam': 'America/Vancouver',Calgary: 'America/Edmonton', 'Rio de Janeiro': 'America/Sao_Paulo', Brasilia: 'America/Sao_Paulo',
	'Cape Town': 'Africa/Johannesburg', Abuja: 'Africa/Lagos', Canberra: 'Australia/Sydney', Wellington: 'Pacific/Auckland',
};

// ---- Reading timestamps ----

// Offsets in minutes for zone abbreviations seen in logs. A few are used for more than one
// zone around the world; these are the readings a network engineer most likely means.
export const ABBREVIATIONS: Record<string, number> = {
	UTC: 0, GMT: 0, Z: 0, WET: 0, WEST: 60, BST: 60, IST: 330, CET: 60, CEST: 120, MET: 60, MEST: 120, EET: 120, EEST: 180, MSK: 180, TRT: 180,
	EST: -300, EDT: -240, CST: -360, CDT: -300, MST: -420, MDT: -360, PST: -480, PDT: -420, AKST: -540, AKDT: -480, HST: -600,
	BRT: -180, ART: -180, GST: 240, PKT: 300, WIB: 420, ICT: 420, SGT: 480, HKT: 480, PHT: 480, AWST: 480, JST: 540, KST: 540,
	ACST: 570, ACDT: 630, AEST: 600, AEDT: 660, NZST: 720, NZDT: 780, SAST: 120, CAT: 120, EAT: 180, WAT: 60,
};

// What an abbreviation can stand for, with the offset in minutes.
export interface Meaning {
	name: string;
	offset: number;
}

// Abbreviations in common use for more than one zone, so a log line using one could mean
// either: the reading above first, then the others. China, Israel, Ireland and the Philippines
// use these in the tz database (Asia/Shanghai, Asia/Jerusalem, Europe/Dublin in summer,
// Asia/Manila); Bangladesh Standard Time is the country's own name for its time. The box keeps
// the first reading and says what else it could be, never choosing silently.
export const AMBIGUOUS: Record<string, Meaning[]> = {
	CST: [{ name: 'North American Central Standard Time', offset: -360 }, { name: 'China Standard Time', offset: 480 }],
	IST: [{ name: 'India Standard Time', offset: 330 }, { name: 'Israel Standard Time', offset: 120 }, { name: 'Irish Standard Time', offset: 60 }],
	BST: [{ name: 'British Summer Time', offset: 60 }, { name: 'Bangladesh Standard Time', offset: 360 }],
	PST: [{ name: 'North American Pacific Standard Time', offset: -480 }, { name: 'Philippine Standard Time', offset: 480 }],
};

export interface Parsed {
	date: Date;
	// How the zone was decided: stated in the text, or taken from the fallback zone.
	zone: 'stated' | 'assumed';
	// What was understood, for showing back: "Unix time in seconds", "date and time, CET".
	read: string;
	// For a time taken to be in the fallback zone: whether that zone's clocks skip it or
	// pass it twice. A skipped time is moved on by the gap; a repeated one is the first.
	fit?: Exclude<Fit, 'once'>;
	// The abbreviation the zone was read from, such as "CST", when it is in AMBIGUOUS.
	ambiguous?: string;
	// The offset stated in the text, in minutes, when one was.
	offset?: number;
}

const MONTH_INDEX = (name: string) => MONTHS.findIndex((m) => m.toLowerCase() === name.slice(0, 3).toLowerCase());

// Reads the first timestamp in a piece of text, such as a line pasted from a log. A
// timestamp that names no zone is taken to be in `fallback`. `now` supplies the date for a
// time on its own and the year for formats that leave it out. `readAs` is the offset to take
// an ambiguous abbreviation as, when it is one of its meanings, in place of the first.
export function parseTimestamp(text: string, fallback: string, now = new Date(), readAs: number | null = null): Parsed | null {
	const input = text.trim();
	if (!input) return null;

	// Unix time: seconds, or milli-, micro- and nanoseconds, told apart by length.
	const unix = input.match(/^(\d{9,10})(?:\.(\d+))?$|^(\d{13})$|^(\d{16})$|^(\d{19})$/);
	if (unix) {
		const [, seconds, fraction, millis, micros, nanos] = unix;
		if (seconds) return { date: new Date(Number(seconds) * 1000 + Math.round(Number(`0.${fraction ?? 0}`) * 1000)), zone: 'stated', read: 'Unix time in seconds' };
		if (millis) return { date: new Date(Number(millis)), zone: 'stated', read: 'Unix time in milliseconds' };
		if (micros) return { date: new Date(Number(micros.slice(0, 13))), zone: 'stated', read: 'Unix time in microseconds' };
		return { date: new Date(Number(nanos!.slice(0, 13))), zone: 'stated', read: 'Unix time in nanoseconds' };
	}

	let rest = ` ${input} `;
	const take = (pattern: RegExp) => {
		const match = rest.match(pattern);
		if (match) rest = `${rest.slice(0, match.index)} ${rest.slice(match.index! + match[0].length)}`;
		return match;
	};

	// The date. Formats with the month as a word or the year first cannot be misread; a/b/yyyy
	// is read day first unless the second number can only be a day.
	let year: number | undefined;
	let month: number | undefined;
	let day: number | undefined;
	let dateRead = '';
	let match: RegExpMatchArray | null;
	const MON = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*';
	if ((match = take(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?=[T\s]|$)/i)) || (match = take(/(?<!\d)(\d{4})\/(\d{1,2})\/(\d{1,2})(?!\d)/))) {
		[year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
	} else if ((match = take(new RegExp(`(?<!\\d)(\\d{1,2})[/\\s-]${MON}[/\\s,-]+(\\d{4})(?!\\d):?`, 'i')))) {
		[day, month, year] = [Number(match[1]), MONTH_INDEX(match[2]) + 1, Number(match[3])];
	} else if ((match = take(new RegExp(`\\b${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?(?!\\d|:)`, 'i')))) {
		[month, day] = [MONTH_INDEX(match[1]) + 1, Number(match[2])];
		year = match[3] ? Number(match[3]) : undefined;
	} else if ((match = take(/(?<!\d)(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\d)/))) {
		[day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
	} else if ((match = take(/(?<!\d)(\d{1,2})\/(\d{1,2})\/(\d{4})(?!\d)/))) {
		const [a, b] = [Number(match[1]), Number(match[2])];
		[day, month] = b > 12 ? [b, a] : [a, b];
		year = Number(match[3]);
		if (a <= 12 && b <= 12 && a !== b) dateRead = ', read as day/month/year';
	}

	// The time, with an optional zone straight after it.
	let hour = 0;
	let minute = 0;
	let second = 0;
	let ms = 0;
	const time = take(/(?<![\d:])T?(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?\s*(am|pm)?(?!\d|:\d)/i);
	if (time) {
		hour = Number(time[1]);
		minute = Number(time[2]);
		second = Number(time[3] ?? 0);
		ms = time[4] ? Math.round(Number(`0.${time[4]}`) * 1000) : 0;
		if (time[5]) hour = (hour % 12) + (time[5].toLowerCase() === 'pm' ? 12 : 0);
	}
	if (!time && month === undefined) return null;
	if (hour > 23 || minute > 59 || second > 60 || (month !== undefined && (month < 1 || month > 12)) || (day !== undefined && (day < 1 || day > 31))) return null;

	// The zone: a numeric offset, Z, or a known abbreviation, straight after the time. Further
	// along a log line, only an offset that cannot be anything else counts, such as +0100 or
	// UTC+01:00: a lone -67 or a word such as CAT is part of the message.
	let offset: number | undefined;
	let zoneRead = '';
	let ambiguous = '';
	const fromOffset = (sign: string, hours: string, minutes = '0') =>
		Number(hours) <= 14 && Number(minutes) < 60 ? (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) : undefined;
	const afterTime = time ? rest.slice(time.index!) : '';
	const tight = afterTime.match(/^\s*\(?(Z|(?:UTC|GMT)?([+-])(\d{1,2}):?(\d{2})?|[A-Z]{2,5})\)?(?=[\s:,;\]]|$)/);
	const numeric = time && rest.match(/(?<=^|\s)(?:(?:UTC|GMT)([+-])(\d{1,2})(?::?(\d{2}))?|([+-])(\d{2}):?(\d{2}))(?=\s|$)/);
	if (tight?.[2]) offset = fromOffset(tight[2], tight[3], tight[4]);
	else if (tight?.[1] === 'Z') offset = 0;
	else if (tight && tight[1] in ABBREVIATIONS) {
		const meanings = AMBIGUOUS[tight[1]];
		if (meanings) ambiguous = tight[1];
		offset = meanings?.some((meaning) => meaning.offset === readAs) ? readAs! : ABBREVIATIONS[tight[1]];
		zoneRead = offset === 0 ? 'UTC' : `${tight[1]} (${formatOffset(offset)})`;
	} else if (numeric) offset = numeric[1] ? fromOffset(numeric[1], numeric[2], numeric[3]) : fromOffset(numeric[4], numeric[5], numeric[6]);
	if (offset !== undefined && !zoneRead) zoneRead = formatOffset(offset);

	// Fill in what the text left out, from today's date in the zone the timestamp is in.
	const zoneNow = offset === undefined ? partsIn(now, fallback) : partsIn(new Date(now.getTime() + offset * 60000), 'UTC');
	let yearGuessed = false;
	if (month === undefined) [year, month, day] = [zoneNow.year, zoneNow.month, zoneNow.day];
	if (year === undefined) {
		year = zoneNow.year;
		yearGuessed = true;
	}

	const build = (y: number) => (offset === undefined ? fromZone(y, month!, day!, hour, minute, second, fallback, ms) : new Date(Date.UTC(y, month! - 1, day!, hour, minute, second, ms) - offset * 60000));
	let date = build(year);
	// Syslog leaves the year out. A date more than a day ahead most likely belongs to last year.
	if (yearGuessed && date.getTime() - now.getTime() > 86400000) date = build(--year);
	// A day the month does not have, such as 31 February, is not a date.
	if (day! > new Date(Date.UTC(year, month!, 0)).getUTCDate()) return null;
	if (isNaN(date.getTime())) return null;

	const what = time ? (match ? 'date and time' : 'time today') : 'date';
	const fit = offset === undefined && time ? wallFit(year, month!, day!, hour, minute, fallback) : 'once';
	return {
		date,
		...(fit === 'once' ? {} : { fit }),
		...(ambiguous ? { ambiguous } : {}),
		...(offset !== undefined ? { offset } : {}),
		zone: offset === undefined ? 'assumed' : 'stated',
		read: `${what}${dateRead}${yearGuessed ? `, year not given, so ${year}` : ''}${zoneRead ? `, ${zoneRead}` : ''}`,
	};
}

// "3 hours ago", "in 2 days", "now".
export function relativeTo(date: Date, now: Date): string {
	const seconds = Math.round((date.getTime() - now.getTime()) / 1000);
	const abs = Math.abs(seconds);
	if (abs < 45) return 'now';
	const [count, unit] =
		abs < 3600 ? [Math.round(abs / 60), 'minute'] : abs < 172800 ? [Math.round(abs / 3600), 'hour'] : abs < 5184000 ? [Math.round(abs / 86400), 'day'] : abs < 63072000 ? [Math.round(abs / 2629800), 'month'] : [Math.round(abs / 31557600), 'year'];
	const words = plural(count, unit);
	return seconds < 0 ? `${words} ago` : `in ${words}`;
}

// "1 h 30 min", "45 min", "2 h".
export function formatSpan(minutes: number): string {
	const h = Math.floor(minutes / 60);
	const m = minutes % 60;
	return [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ') || '0 min';
}

// Browsers still list some zones under the names they had years ago. These are the ones
// whose city is now spelled differently.
const RENAMED: Record<string, string> = {
	'Asia/Calcutta': 'Asia/Kolkata', 'Europe/Kiev': 'Europe/Kyiv', 'Asia/Saigon': 'Asia/Ho_Chi_Minh', 'Asia/Katmandu': 'Asia/Kathmandu', 'Asia/Rangoon': 'Asia/Yangon',
	'America/Buenos_Aires': 'America/Argentina/Buenos_Aires', 'Atlantic/Faeroe': 'Atlantic/Faroe', 'America/Godthab': 'America/Nuuk', 'Pacific/Truk': 'Pacific/Chuuk',
	'Pacific/Ponape': 'Pacific/Pohnpei', 'Asia/Dacca': 'Asia/Dhaka', 'Asia/Thimbu': 'Asia/Thimphu', 'Asia/Ujung_Pandang': 'Asia/Makassar', 'Asia/Ulan_Bator': 'Asia/Ulaanbaatar',
};

// A zone under its current name, where the browser knows that name.
export const modernZone = (zone: string) => (RENAMED[zone] && isZone(RENAMED[zone]) ? RENAMED[zone] : zone);

// ---- The visitor's own zone ----

// The usual zone for countries that have one zone, or one that nearly everyone is in.
const COUNTRY_ZONES: Record<string, string> = {
	DK: 'Europe/Copenhagen', SE: 'Europe/Stockholm', NO: 'Europe/Oslo', FI: 'Europe/Helsinki', IS: 'Atlantic/Reykjavik', NL: 'Europe/Amsterdam', BE: 'Europe/Brussels',
	LU: 'Europe/Luxembourg', FR: 'Europe/Paris', DE: 'Europe/Berlin', AT: 'Europe/Vienna', CH: 'Europe/Zurich', IT: 'Europe/Rome', ES: 'Europe/Madrid', PT: 'Europe/Lisbon',
	GB: 'Europe/London', IE: 'Europe/Dublin', PL: 'Europe/Warsaw', CZ: 'Europe/Prague', SK: 'Europe/Bratislava', HU: 'Europe/Budapest', SI: 'Europe/Ljubljana',
	HR: 'Europe/Zagreb', RS: 'Europe/Belgrade', BA: 'Europe/Sarajevo', MK: 'Europe/Skopje', AL: 'Europe/Tirane', GR: 'Europe/Athens', BG: 'Europe/Sofia',
	RO: 'Europe/Bucharest', EE: 'Europe/Tallinn', LV: 'Europe/Riga', LT: 'Europe/Vilnius', UA: 'Europe/Kyiv', TR: 'Europe/Istanbul', MT: 'Europe/Malta',
	IN: 'Asia/Kolkata', LK: 'Asia/Colombo', PK: 'Asia/Karachi', BD: 'Asia/Dhaka', NP: 'Asia/Kathmandu', AE: 'Asia/Dubai', SA: 'Asia/Riyadh', QA: 'Asia/Qatar',
	IL: 'Asia/Jerusalem', SG: 'Asia/Singapore', MY: 'Asia/Kuala_Lumpur', TH: 'Asia/Bangkok', VN: 'Asia/Ho_Chi_Minh', PH: 'Asia/Manila', HK: 'Asia/Hong_Kong',
	TW: 'Asia/Taipei', CN: 'Asia/Shanghai', JP: 'Asia/Tokyo', KR: 'Asia/Seoul', NZ: 'Pacific/Auckland', ZA: 'Africa/Johannesburg', EG: 'Africa/Cairo',
	NG: 'Africa/Lagos', KE: 'Africa/Nairobi', MA: 'Africa/Casablanca', AR: 'America/Argentina/Buenos_Aires', CO: 'America/Bogota', PE: 'America/Lima',
};

const sameRules = (a: string, b: string, now: Date) =>
	[0, 6].every((month) => {
		const date = new Date(Date.UTC(now.getUTCFullYear(), month, 15, 12));
		return offsetAt(date, a) === offsetAt(date, b);
	});

// The zone to show for the visitor. A browser reports a zone, not a place, and Windows files
// several countries under one city: Denmark, Belgium and Spain all come out as Paris. When
// the browser's languages point to a country whose own zone keeps the same time, that
// country's zone is used instead, so the row carries the right city.
export const homeZone = (browserZone: string, languages: readonly string[], now = new Date()): string =>
	languageZone(browserZone, languages, now) ?? (isZone(browserZone) ? modernZone(browserZone) : 'UTC');

// The zone the languages point to, or null when none of them points to a country that keeps the
// browser's time (a browser set to English alone, in Denmark): the city is then only the browser's.
export function languageZone(browserZone: string, languages: readonly string[], now = new Date()): string | null {
	if (!isZone(browserZone)) return null;
	for (const tag of languages) {
		let region: string | undefined;
		try {
			region = new Intl.Locale(tag).maximize().region;
		} catch {
			continue;
		}
		const zone = region && COUNTRY_ZONES[region];
		if (zone && isZone(zone) && sameRules(zone, browserZone, now)) return zone;
	}
	return null;
}

// ---- Finding a zone by name ----

export interface ZoneEntry {
	name: string;
	zone: string;
	// The zone's full name now, such as "Central European Standard Time".
	long: string;
	// Lower-case words the entry can be found by, and the abbreviations it goes by.
	words: string[];
	abbreviations: string[];
	major: boolean;
}

// Cities to list first when many places share a name or an abbreviation.
const MAJOR = new Set([
	'UTC', 'Europe/London', 'Europe/Dublin', 'Europe/Lisbon', 'Europe/Paris', 'Europe/Berlin', 'Europe/Copenhagen', 'Europe/Amsterdam', 'Europe/Madrid', 'Europe/Rome',
	'Europe/Stockholm', 'Europe/Zurich', 'Europe/Warsaw', 'Europe/Athens', 'Europe/Helsinki', 'Europe/Istanbul', 'Europe/Moscow', 'Asia/Dubai', 'Asia/Kolkata',
	'Asia/Jerusalem', 'Asia/Karachi', 'Asia/Singapore', 'Asia/Hong_Kong', 'Asia/Shanghai', 'Asia/Tokyo', 'Asia/Seoul', 'Asia/Bangkok', 'Asia/Jakarta',
	'Australia/Sydney', 'Australia/Melbourne', 'Australia/Perth', 'Pacific/Auckland', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
	'America/Toronto', 'America/Vancouver', 'America/Mexico_City', 'America/Sao_Paulo', 'America/Argentina/Buenos_Aires', 'Africa/Johannesburg', 'Africa/Lagos',
	'Africa/Cairo', 'Africa/Nairobi',
]);

// A zone's long name in English: "India Standard Time", "Central European Summer Time".
// A name that is only an offset ("GMT+00:00", as Edge calls London's winter time in en-US)
// says nothing the offset does not: the next locale's is taken, or none.
export function longName(date: Date, zone: string): string {
	for (const locale of ['en-US', 'en-GB']) {
		const name = zoneName(date, zone, locale, 'long');
		if (name && !/^(GMT|UTC)([+-]|$)/.test(name)) return name;
	}
	return offsetAt(date, zone) === 0 && GMT_ZONES.has(zone) ? 'Greenwich Mean Time' : '';
}

// A zone's name for the whole year, "Central European Time", or none where the browser has only an
// offset or does not know this form.
export function genericName(date: Date, zone: string): string {
	try {
		const name = zoneName(date, zone, 'en-US', 'longGeneric');
		return /^(GMT|UTC)([+-]|$)/.test(name) ? '' : name;
	} catch {
		return '';
	}
}

// "India Standard Time" is known as IST, "Central European Standard Time" as CET: the
// initials, with and without the word "Standard".
function initials(name: string): string[] {
	if (!/ Time$/.test(name) || /^(GMT|UTC)[+-]/.test(name)) return [];
	const letters = (text: string) => text.split(/[\s-]+/).map((word) => word[0]).join('').toUpperCase();
	return [letters(name), letters(name.replace(/ Standard /, ' '))];
}

// Everything the search box can find: every zone the browser knows, plus the extra cities.
export function zoneIndex(zones: string[], now = new Date()): ZoneEntry[] {
	const year = now.getUTCFullYear();
	const seasons = [new Date(Date.UTC(year, 0, 15, 12)), new Date(Date.UTC(year, 6, 15, 12))];
	const entries: ZoneEntry[] = [];
	const seen = new Set<string>();
	const describe = (name: string, zone: string): ZoneEntry => {
		const longs = seasons.map((date) => longName(date, zone));
		const abbreviations = [...new Set([...seasons.map((date) => abbreviation(date, zone)), ...longs.flatMap(initials)].filter(Boolean))];
		const words = [name, zone.replace(/_/g, ' '), ...longs].join(' ').toLowerCase().split(/[\s/,-]+/).filter(Boolean);
		return { name, zone, long: longName(now, zone), words: [...new Set(words)], abbreviations, major: MAJOR.has(zone) && name === cityOf(zone) };
	};
	for (const zone of ['UTC', ...zones.map(modernZone)]) {
		if ((!zone.includes('/') && zone !== 'UTC') || seen.has(zone) || !isZone(zone)) continue;
		seen.add(zone);
		entries.push(describe(cityOf(zone), zone));
	}
	for (const [name, zone] of Object.entries(CITY_ALIASES)) if (isZone(zone)) entries.push(describe(name, zone));
	return entries;
}

// The entries that match what was typed, best first: an exact name or abbreviation, then
// names that start with it, then any word that starts with it. Within each, well-known cities
// come first. An abbreviation used by more than one zone, such as IST (India, Israel and
// Ireland), puts the zone it is read as in timestamps first: IST is India.
export function searchZones(index: ZoneEntry[], query: string, limit = 8, now = new Date()): ZoneEntry[] {
	const typed = query.trim().toLowerCase().replace(/\s+/g, ' ');
	if (!typed) return [];
	const terms = typed.split(' ');
	const rank = (entry: ZoneEntry) => {
		const name = entry.name.toLowerCase();
		if (name === typed || entry.abbreviations.some((a) => a.toLowerCase() === typed)) return 0;
		if (name.startsWith(typed) || terms.every((term) => entry.words.includes(term))) return 1;
		if (terms.every((term) => entry.words.some((word) => word.startsWith(term)))) return 2;
		if (name.includes(typed) || entry.zone.toLowerCase().includes(typed)) return 3;
		return -1;
	};
	const usual = ABBREVIATIONS[typed.toUpperCase()];
	const meant = (entry: ZoneEntry) => usual !== undefined && entry.abbreviations.some((a) => a.toLowerCase() === typed) && offsetAt(now, entry.zone) === usual;
	// 0: a well-known city in the zone meant, 1: other well-known cities, 2: others in the zone meant, 3: the rest.
	const tier = (entry: ZoneEntry) => (entry.major ? (meant(entry) ? 0 : 1) : meant(entry) ? 2 : 3);
	return index
		.map((entry) => ({ entry, score: rank(entry) }))
		.filter((item) => item.score >= 0)
		.sort((a, b) => a.score - b.score || tier(a.entry) - tier(b.entry) || a.entry.name.localeCompare(b.entry.name))
		.slice(0, limit)
		.map((item) => item.entry);
}
