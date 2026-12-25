// The tools index's search. Every word typed has to be the start of a word in a tool's name,
// description or keywords, never the middle of one: "ssl" must not find "access-list" or "nat"
// "alternative". A word written with hyphens, dots or underscores is kept both joined and in its
// parts, so "nxos" and "nx os" find NX-OS, "route map" and "routemap" find route-map, and
// "crt.sh" finds crt.sh. Each typed word is cut to its stem ("vlans", "acls", "subnetting",
// "prefixes"); a stem is the start of the word, so a stemmed search finds everything the whole
// word did.

// What the search looks through, folded once when the page loads: its words, each with a space
// before it, so a match can be tested as " " + typed word.
export function foldText(text: string): string {
	const words = new Set<string>();
	for (const token of text.toLowerCase().split(/\s+/)) {
		const parts = token.split(/[^a-z0-9]+/).filter(Boolean);
		if (!parts.length) continue;
		words.add(parts.join(''));
		for (const part of parts) words.add(part);
	}
	return ` ${[...words].join(' ')}`;
}

function stem(word: string): string {
	// "subnetting" to "subnet", "routing" to "rout"; short words such as "ping" and "string" stay.
	if (word.length > 6 && word.endsWith('ing')) {
		const base = word.slice(0, -3);
		return /([^aeiou])\1$/.test(base) ? base.slice(0, -1) : base;
	}
	// "prefixes", "addresses", "switches" to their singular.
	if (word.length > 4 && /(x|s|ch|sh)es$/.test(word)) return word.slice(0, -2);
	// "vlans" and "acls" lose the s; "status", "address", "nxos" and "dns" keep it.
	if (word.length > 3 && /[^siuo]s$/.test(word)) return word.slice(0, -1);
	return word;
}

// The words of a search, each folded and cut to its stem.
export const searchWords = (query: string): string[] =>
	query
		.toLowerCase()
		.split(/\s+/)
		.map((word) => word.replace(/[^a-z0-9]+/g, ''))
		.filter(Boolean)
		.map(stem);

export const matches = (folded: string, words: string[]) => words.every((word) => folded.includes(` ${word}`));

// How well a tool matches, for the order of the results and the tool Enter opens. `fields` are
// the tool's texts, folded, most telling first: its title, then its short line and what it takes,
// its description, its keywords and group, and last the services it queries. Each word counts by
// the first field it is found in, and a little more the earlier it stands there, so "dns" puts DNS
// lookup first, not a tool that only queries Cloudflare DNS. Null when a word is in none.
export function score(fields: string[], words: string[]): number | null {
	let total = 0;
	for (const word of words) {
		const field = fields.findIndex((text) => text.includes(` ${word}`));
		if (field < 0) return null;
		const text = fields[field];
		total += fields.length - field + 0.5 * (1 - text.indexOf(` ${word}`) / text.length);
	}
	return total;
}

// How many letters apart two words are: one added, dropped, changed or swapped with its neighbor
// each count as one.
function distance(a: string, b: string): number {
	const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i ? (j ? 0 : i) : j)));
	for (let i = 1; i <= a.length; i++) {
		for (let j = 1; j <= b.length; j++) {
			d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
		}
	}
	return d[a.length][b.length];
}

// For a search that finds nothing: the tool it most likely meant, with each unknown word read as
// the nearest one a tool uses ("wiregaurd", "subent"). One letter off in a word of 4 or 5, two in a
// longer one; a shorter word is another word, not a slip. Gives the index in `tools`, or -1.
export function nearest(tools: string[][], words: string[]): number {
	const known = [...new Set(tools.flatMap((fields) => fields.join('').split(' ')))].filter((word) => word.length > 3);
	const read = words.map((word) => {
		if (tools.some((fields) => matches(fields.join(''), [word]))) return word;
		const most = word.length < 4 ? 0 : word.length < 6 ? 1 : 2;
		let best = '';
		let least = most + 1;
		for (const other of known) {
			if (Math.abs(other.length - word.length) >= least) continue;
			const far = distance(word, other);
			if (far < least) [best, least] = [other, far];
		}
		return best;
	});
	if (!read.length || read.some((word) => !word)) return -1;
	let at = -1;
	let top = 0;
	tools.forEach((fields, i) => {
		const points = score(fields, read);
		if (points !== null && points > top) [at, top] = [i, points];
	});
	return at;
}

// A tool's searchable texts, in the order `score` weighs them.
export interface Searchable {
	title: string;
	short: string;
	takes: string;
	text: string;
	keywords: string;
	group: string;
	lookup?: string;
}
export const searchFields = (tool: Searchable): string[] => [
	tool.title,
	`${tool.short} ${tool.takes}`,
	tool.text,
	`${tool.keywords} ${tool.group}`,
	tool.lookup ? `lookup ${tool.lookup}` : 'local offline private browser',
];

// Vendors whose configuration the tools do not read: a search for one says what they follow.
const OTHER_VENDORS = /\b(juniper|junos|arista|eos|asa|firepower|ftd|palo|panos|fortinet|fortigate|fortios|mikrotik|routeros|huawei|vrp|nokia|sros|checkpoint|extreme|aruba|dell|cumulus|sonic|vyos)\b/i;
export const namesOtherVendor = (query: string) => OTHER_VENDORS.test(query);

// A search for vendor CVEs, which are on /advisories/, a page and not a tool.
export const namesAdvisories = (query: string) => /\b(cves?\b|psirt|kev\b|advisor|vulnerab)/i.test(query);
export const OTHER_VENDOR_NOTE = 'The tools that read configuration follow Cisco IOS-XE and NX-OS; the calculators and lookups work with any vendor.';
