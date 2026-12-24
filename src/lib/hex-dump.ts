// Reads packets out of a pasted hex dump, and writes them back as one, for the packet decoder.

import { type Begin, type Start, etherText, hex } from './packet';
import { type Time, formatTime } from './packet-time';

export interface Dump {
	packets: Uint8Array[];
	// Where each packet starts, when its heading says so, as in a dump written by toHexDump.
	starts: (Begin | undefined)[];
	// When each packet was captured, when its heading says so.
	times: (Time | undefined)[];
	// Lines with text on them that were not part of a packet, such as headings.
	ignored: number;
	// A line holding fewer bytes than the next line's offset says it should: some of the dump is
	// missing, so its packet cannot be decoded without guessing where the gap is.
	short?: { line: number; offset: number; bytes: number; step: number };
	// A line with more on it that looks like hex after the bytes read, and is not those bytes as
	// text: it may be data, but nothing says how many bytes the line holds.
	unread?: { line: number; offset: number; bytes: number };
}

interface Row {
	offset: number;
	// The offset is marked as one (0x0010 or 0010:), not just a number that could be data.
	definite: boolean;
	tokens: string[];
	// How many bytes the line surely holds, going by how it is laid out: see dataLength.
	sure: number;
	// Everything after the offset, text column included.
	rest: string;
}

// An offset, then groups of hex digits, then perhaps the same bytes as text:
//   0010:  003C1C46 40004006 B1E6C0A8 0001C0A8   .<.F@.@.........
//   0x0010:  003c 1c46 4000 4006 b1e6 c0a8 0001 c0a8  .<.F@.@.
//   0010  00 3c 1c 46 40 00 40 06 b1 e6 c0 a8 00 01 c0 a8   .<.F@.@.........
//   0010:  003c1c4640004006b1e6c0a80001c0a8
const ROW = /^\s*(0x)?([0-9a-f]{4,8})(:?)(\s*)(.*)$/i;

// The bytes in the groups that are data whatever follows them, or 0 when that is not clear. A gap
// ends them, as the text column stands behind one. With only a space before it, text is told by
// a group longer than the first, or by its length, one character for each byte before it.
function dataLength(rest: string, tokens: string[]): number {
	let bytes = 0;
	let end = 0;
	for (const token of tokens) {
		const at = rest.indexOf(token, end);
		const isText = token.length > tokens[0].length || (token.length !== tokens[0].length && rest.slice(at).trimEnd().length === bytes);
		if (bytes && (at - end > 1 || isText)) return bytes;
		bytes += token.length / 2;
		end = at + token.length;
	}
	// What is left is text that does not look like hex. Its first word may have, and been counted.
	const left = rest.slice(end).trimEnd();
	return !left || /^(\s{2}|\s\|)/.test(left) || left.trimStart().length === bytes ? bytes : 0;
}

const toBytes = (hex: string) => (hex.match(/../g) ?? []).map((pair) => parseInt(pair, 16));

// Whether some text is these bytes as a dump's text column shows them, one character for each.
// Spaces are left out of the comparison, as some dumps set the text in groups. A byte that is not
// printable is shown in different ways (a dot, or without its top bit), but never as an unrelated
// hex digit, which is what tells the text of such bytes from more data.
function isTextOf(bytes: number[], text: string): boolean {
	const chars = text.replace(/\s/g, '');
	const shows = (b: number, char: string) => char === '.' || char === String.fromCharCode(b & 127) || ((b < 32 || b > 126) && !/[0-9a-f]/i.test(char));
	const spells = (shown: number[]) => shown.length === chars.length && shown.every((b, i) => shows(b, chars[i]));
	// A space is shown as itself, or as a dot.
	return spells(bytes.filter((b) => b !== 32)) || spells(bytes);
}

// Whether all that a line holds after these bytes is their text. Text never starts in the middle
// of a group.
function spellsRest(bytes: number[], rest: string): boolean {
	let end = 0;
	for (let digits = 0; digits < bytes.length * 2; end++) if (/\S/.test(rest[end])) digits++;
	const after = rest.slice(end);
	return /^\s/.test(after) && isTextOf(bytes, after);
}

function readRow(line: string): Row | null {
	const m = ROW.exec(line);
	if (!m) return null;
	const rest = m[5].replace(/\|.*$/, '');
	const tokens: string[] = [];
	for (const found of rest.matchAll(/\S+/g)) {
		const token = found[0];
		// Groups of up to 4 bytes, or a whole line's bytes run together.
		if (!/^[0-9a-f]+$/i.test(token) || token.length % 2 || token.length > 128) break;
		// A text column that happens to look like hex: set apart by a gap, and the same bytes.
		// It is taken from the whole line, as the text may hold a | itself.
		const before = rest.slice(0, found.index);
		if (tokens.length && /\s{2,}$/.test(before) && isTextOf(toBytes(tokens.join('')), m[5].slice(found.index))) break;
		tokens.push(token);
	}
	if (!tokens.length) return null;
	const definite = !!m[1] || !!m[3];
	// Without a marker, the first number is an offset only if it is set apart from the data.
	if (!definite && m[4].length < 2 && tokens[0].length === m[2].length) return null;
	return { offset: parseInt(m[2], 16), definite, tokens, sure: dataLength(m[5], tokens), rest: m[5] };
}

// Dumps with an offset on each line: Cisco monitor capture and ASA capture dumps, tcpdump -x,
// tshark and ethanalyzer, Wireshark's "copy as hex dump".
// A heading such as "Packet 1, 60 bytes, starts at the IP header" or "..., starts at
// EtherType 0x0806 (ARP)" says where its packet starts.
// A heading may also give the time, as toHexDump writes it: "..., at 2026-12-09 05:04:27.123456 UTC".
function timeOf(heading: string): Time | undefined {
	const m = heading.match(/, at (\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))? UTC/);
	if (!m) return undefined;
	const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
	if (Number.isNaN(ms)) return undefined;
	const fraction = m[7] ?? '';
	return { ns: BigInt(ms) * 1_000_000n + BigInt(fraction.padEnd(9, '0') || '0'), digits: fraction.length };
}

function beginOf(heading: string): Begin | undefined {
	const match = heading.match(/starts at (?:the )?(ethernet|ip) header|starts at ethertype 0x([0-9a-f]{4})/i);
	if (!match) return undefined;
	return match[2] ? parseInt(match[2], 16) : (match[1].toLowerCase() as Start);
}

function readWithOffsets(lines: string[]): Dump | null {
	const rows = lines.map(readRow);
	const packets: number[][] = [];
	const starts: (Begin | undefined)[] = [];
	const times: (Time | undefined)[] = [];
	let heading = '';
	let current: number[] | null = null;
	let expected = -1;
	let previous = -1;
	let broken = false;
	let width = 16;
	let ignored = 0;
	let short: Dump['short'];
	let unread: Dump['unread'];
	// For each line, the next line that reads as a row, found in one pass from the end.
	const nextRow: (Row | null)[] = new Array(rows.length).fill(null);
	for (let i = rows.length - 2; i >= 0; i--) nextRow[i] = rows[i + 1] ?? nextRow[i + 1];

	rows.forEach((row, i) => {
		if (row && !row.definite && row.offset !== 0 && row.offset !== expected) row = null;
		if (!row) {
			if (lines[i].trim()) {
				ignored++;
				heading = lines[i];
			}
			broken = true;
			return;
		}
		// The next line's offset says how many bytes this line holds, which keeps the text
		// column from being read as data when it happens to look like hex.
		const next = nextRow[i];
		const step = next ? next.offset - row.offset : 0;
		const known = step > 0 && (step <= 64 || step === row.sure);
		// A new packet starts when the offsets go back, or after a heading unless the offsets
		// carry straight on (a --More-- prompt in the middle of a packet).
		const starting = !current || row.offset <= previous || (broken && row.offset !== expected);
		// With no next line to go by, a packet's first line may be its only one, of any length.
		const cap = known ? step : starting ? Math.max(width, row.sure) : width;
		const all = toBytes(row.tokens.join(''));
		const bytes = all.slice(0, cap);
		if (!unread && !known && all.length > cap && !spellsRest(bytes, row.rest)) unread = { line: i + 1, offset: row.offset, bytes: bytes.length };
		if (known) width = Math.max(width, bytes.length);
		// The next line carries on this packet from further along than this line reaches.
		if (!short && next && step > bytes.length && step <= 64 && nextRow[i] === rows[i + 1]) short = { line: i + 1, offset: row.offset, bytes: bytes.length, step };

		if (!current || starting) {
			current = [];
			packets.push(current);
			starts.push(beginOf(heading));
			times.push(timeOf(heading));
		}
		heading = '';
		current.push(...bytes);
		previous = row.offset;
		expected = row.offset + bytes.length;
		broken = false;
	});
	return packets.length ? { packets: packets.map((p) => Uint8Array.from(p)), starts, times, ignored, ...(short && { short }), ...(unread && { unread }) } : null;
}

// Hex with no offsets: a hex stream, or bytes separated by spaces, colons, commas or \x.
// A blank line starts a new packet.
function readPlain(lines: string[]): Dump {
	const packets: number[][] = [];
	let current: number[] | null = null;
	let ignored = 0;
	for (const line of lines) {
		// A line that starts with an offset is never plain hex: reading the offset as bytes would
		// shift every byte after it.
		if (/^\s*(0x)?[0-9a-f]{4,8}:/i.test(line)) {
			ignored++;
			current = null;
			continue;
		}
		const hex = line.replace(/\\x|0x/gi, '').replace(/[\s:,.;"'\-]/g, '');
		if (hex && /^[0-9a-f]+$/i.test(hex) && hex.length % 2 === 0) {
			if (!current) packets.push((current = []));
			current.push(...toBytes(hex));
		} else {
			if (line.trim()) ignored++;
			current = null;
		}
	}
	return { packets: packets.map((p) => Uint8Array.from(p)), starts: packets.map(() => undefined), times: packets.map(() => undefined), ignored };
}

export function parseHexDump(text: string): Dump {
	// Pager prompts and the backspaces that erase them are not part of the capture.
	const lines = text
		.replace(/\x08+/g, ' ')
		.replace(/-+\s*More\s*-+/gi, ' ')
		.split(/\r?\n/);
	return readWithOffsets(lines) ?? readPlain(lines);
}

// Packets written out as a hex dump, in the layout parseHexDump reads back. A packet that does
// not start at an Ethernet header says where it starts in its heading.
export function toHexDump(packets: Uint8Array[], starts: (Begin | undefined)[] = [], times: (Time | undefined)[] = []): string {
	return packets
		.map((bytes, n) => {
			const start = starts[n];
			const from = start === 'ip' ? ', starts at the IP header' : typeof start === 'number' ? `, starts at EtherType ${etherText(start)}` : '';
			const time = times[n];
			const lines = [`Packet ${n + 1}, ${bytes.length} bytes${from}${time ? `, at ${formatTime(time)}` : ''}`];
			for (let row = 0; row < bytes.length; row += 16) {
				const part = bytes.subarray(row, row + 16);
				const groups = [];
				for (let i = 0; i < part.length; i += 4) groups.push(Array.from(part.subarray(i, i + 4), (b) => hex(b).toUpperCase()).join(''));
				const text = Array.from(part, (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
				lines.push(`  ${hex(row, 4).toUpperCase()}:  ${groups.join(' ').padEnd(35)}   ${text}`.trimEnd());
			}
			return lines.join('\n');
		})
		.join('\n\n');
}
