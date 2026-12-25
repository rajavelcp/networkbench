// Reading a pasted list of addresses, prefixes and ranges, and what overlaps in it, for the
// prefix aggregator. Tests: tests/prefix-entries.test.ts.

import { type Entry, cidr, parseAddress, parseEntry, parseSubnet, rangeToPrefixes } from './ip';

// `more`: further prefixes in the text, which are not entries of their own.
export type ListedEntry = Entry & { line: number; more?: Entry[] };

// A dotted netmask from 255.0.0.0, or a wildcard up to 0.255.255.255: never an address in a list.
function isMask(word: string): boolean {
	const mask = parseAddress(word);
	if (mask?.family !== 4) return false;
	if (mask.value >> 24n === 0n) return (mask.value & (mask.value + 1n)) === 0n;
	return mask.value >> 24n === 255n && parseSubnet(`1.1.1.1 ${word}`) !== null;
}
const isIPv4 = (word: string) => parseAddress(word)?.family === 4;

// Words that are addresses with their masks: "10.0.0.0 255.255.255.0 10.0.1.0 255.255.255.0". A
// word after a pair that is not one itself is a route's next hop, not an address in the list.
function maskedPairs(words: string[]): Entry[] | null {
	const pairs: Entry[] = [];
	for (let i = 0; i + 1 < words.length && isIPv4(words[i]) && !isMask(words[i]) && isMask(words[i + 1]); i += 2) pairs.push(parseEntry(`${words[i]} ${words[i + 1]}`)!);
	const rest = words.slice(pairs.length * 2);
	return pairs.length && (rest.length === 0 || (rest.length === 1 && isIPv4(rest[0]) && !isMask(rest[0]))) ? pairs : null;
}

// Lines of a route table that hold no route of their own: the heading over the subnets of a
// network ("10.0.0.0/8 is variably subnetted, 5 subnets, 2 masks"), whose prefix is not in the
// table, and a further next hop ("*via 10.0.0.1, Eth1/1", "[110/2] via 10.0.0.2, 00:00:11").
const NO_ROUTE = /\bis (?:variably )?subnetted\b|^\s*\**\s*(?:\[\d+\/\d+\]\s*)?via\s/i;
// A route's own line. After its commas come ages, interfaces and flags.
const ROUTE = /\s(?:via|is directly connected|is a summary)\b|\bubest\/mbest\b/i;
const HAS_ADDRESS = /\d+(?:\.\d+){3}|:[\da-f:]*\/\d/i;

// Each line can hold several entries separated by commas or semicolons, and anything after #, !
// or // is a comment. Lines copied from a config, such as
// "ip prefix-list X permit 10.0.0.0/8 le 24", are read for the first prefix in them.
export function readEntries(text: string) {
	const entries: ListedEntry[] = [];
	const bad: { line: number; text: string }[] = [];
	const readToken = (value: string, line: number) => {
		const entry = parseEntry(value);
		if (entry) {
			entries.push({ ...entry, line });
			return;
		}
		const pairs = maskedPairs(value.split(/\s+/));
		if (pairs) {
			const short = pairs.length * 2 < value.split(/\s+/).length;
			entries.push(...pairs.map((pair) => ({ ...pair, line, ...(short ? { text: value, normalized: cidr(rangeToPrefixes(pair)[0]) } : {}) })));
			return;
		}
		const words = value.split(/\s+/).map((word) => (isMask(word) ? null : parseEntry(word)));
		if (words.length > 1 && words.every((word) => word !== null)) {
			entries.push(...words.map((word) => ({ ...word, line })));
			return;
		}
		// From one prefix to another: the first alone would be the wrong answer.
		const span = /\/\d+\s*[-–—]\s*[\da-f]*[.:]/i.test(value);
		const held = span ? [] : value.split(/\s+/).flatMap((word) => (/^[\da-f:.]+\/\d{1,3}$/i.test(word) ? (parseEntry(word) ?? []) : []));
		const [found] = held;
		if (found) entries.push({ ...found, line, text: value, normalized: found.normalized ?? cidr(rangeToPrefixes(found)[0]), ...(held.length > 1 ? { more: held.slice(1) } : {}) });
		else bad.push({ line, text: value });
	};
	text.split('\n').forEach((raw, i) => {
		const line = raw.replace(/(#|!|\/\/).*$/, '');
		if (NO_ROUTE.test(line)) return;
		let tokens = line.split(/[,;]+/).map((token) => token.trim()).filter(Boolean);
		if (ROUTE.test(line)) tokens = tokens.filter((token, k) => !k || HAS_ADDRESS.test(token));
		for (let k = 0; k < tokens.length; k++) {
			// An address and its mask in two columns of a CSV file. 0.0.0.0 may be an entry itself.
			const next = tokens[k + 1];
			if (next && next !== '0.0.0.0' && isMask(next) && isIPv4(tokens[k])) readToken(`${tokens[k++]} ${next}`, i + 1);
			else readToken(tokens[k], i + 1);
		}
	});
	return { entries, bad };
}

export interface Overlap {
	inner: ListedEntry;
	relation: 'Duplicate of' | 'Inside' | 'Partly overlaps';
	outer: ListedEntry;
}

// After this many, the list stops growing with the next entry.
export const ENOUGH = 200;

export function findOverlaps(entries: ListedEntry[]): Overlap[] {
	const sorted = [...entries].sort((a, b) => a.family - b.family || (a.start < b.start ? -1 : a.start > b.start ? 1 : b.end > a.end ? 1 : b.end < a.end ? -1 : 0));
	const found: Overlap[] = [];
	for (let i = 0; i < sorted.length && found.length < ENOUGH; i++) {
		const outer = sorted[i];
		for (let j = i + 1; j < sorted.length; j++) {
			const inner = sorted[j];
			if (inner.family !== outer.family || inner.start > outer.end) break;
			const relation = outer.start === inner.start && outer.end === inner.end ? 'Duplicate of' : inner.end <= outer.end ? 'Inside' : 'Partly overlaps';
			found.push({ inner, relation, outer });
		}
	}
	return found;
}
