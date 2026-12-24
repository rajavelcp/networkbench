// Number and word formatting shared by the tools.

// A count and its noun: "1 day", "3 days". `many` is for a plural that is not the noun plus "s":
// plural(n, 'certificate is', 'certificates are'). The number is written plainly, as protocol
// fields are ("1500 bytes"); pluralCount groups its thousands ("1,024 packets").
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const pluralCount = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

// "prefix-list" to "Prefix-list", at the start of a sentence.
export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// "a", "a and b", "a, b and c".
export const listed = (items: string[]) => (items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

// Numbered things after one noun: "seq 10", "seqs 10 and 20", "lines 3, 5 and 9".
export const numbered = (noun: string, items: (string | number)[]) =>
	items.length === 1 ? `${noun} ${items[0]}` : `${noun}s ${listed(items.map(String))}`;

// Counts as one sentence: "Shadowed: 1, not analyzed: 2.", nothing when there are none.
export const countsText = (counts: [label: string, n: number][]) =>
	counts.length ? `${capital(counts.map(([label, n]) => `${label.toLowerCase()}: ${n.toLocaleString('en')}`).join(', '))}.` : '';

// A length of time in seconds, in the two or three largest units that matter: 340 ms, 12.5 s,
// 4m 10s, 3h 12m, 2d 4h 30m.
// Each range is chosen after rounding, so 59.97 s is "1m 0s", never "60.0 s" or "1m 60s".
export function duration(seconds: number): string {
	if (!isFinite(seconds)) return '–';
	if (Math.round(seconds * 1000) < 1000) return `${Math.round(seconds * 1000)} ms`;
	if (Math.round(seconds * 10) < 600) return `${seconds.toFixed(1)} s`;
	const total = Math.round(seconds);
	const d = Math.floor(total / 86400);
	const h = Math.floor((total % 86400) / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	if (d) return `${d}d ${h}h ${m}m`;
	if (h) return `${h}h ${m}m`;
	return `${m}m ${s}s`;
}

// A CSV field in quotes, for text that may hold a comma or a quote.
export const csvQuoted = (value: string) => `"${value.replace(/"/g, '""')}"`;
