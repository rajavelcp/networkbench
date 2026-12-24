// Reading a pasted list of addresses, prefixes and ranges, and what overlaps in it, for the
// prefix aggregator. Tests: tests/prefix-entries.test.ts.

import { type Entry, cidr, parseEntry, rangeToPrefixes } from './ip';

export type ListedEntry = Entry & { line: number };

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
		const words = value.split(/\s+/).map(parseEntry);
		if (words.length > 1 && words.every((word) => word !== null)) {
			entries.push(...words.map((word) => ({ ...word, line })));
			return;
		}
		const embedded = value.match(/(?:^|\s)([\da-f:.]+\/\d{1,3})(?:\s|$)/i);
		const found = embedded && parseEntry(embedded[1]);
		if (found) entries.push({ ...found, line, text: value, normalized: found.normalized ?? cidr(rangeToPrefixes(found)[0]) });
		else bad.push({ line, text: value });
	};
	text.split('\n').forEach((raw, i) => {
		for (const token of raw.replace(/(#|!|\/\/).*$/, '').split(/[,;]+/)) {
			const value = token.trim();
			if (value) readToken(value, i + 1);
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
const ENOUGH = 200;

export function findOverlaps(entries: ListedEntry[]): Overlap[] {
	const sorted = [...entries].sort((a, b) => a.family - b.family || (a.start < b.start ? -1 : a.start > b.start ? 1 : b.end > a.end ? 1 : -1));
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
