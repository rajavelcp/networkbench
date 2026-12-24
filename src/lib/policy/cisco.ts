// Reads Cisco IOS-XE and NX-OS BGP route policy from pasted configuration: route-maps, IPv4 and
// IPv6 prefix-lists (through the ACL analyzer's parser), AS-path access lists and standard
// community lists. Other lines are skipped.
//
// The rule is the ACL analyzer's: never guess. Behaviour follows Cisco's documentation. A line
// that is not understood, or whose behaviour the documentation does not settle, is kept with the
// reason, and any decision that depends on it is reported as "cannot tell".
import { type PrefixList, parseConfig } from '../acl/cisco';
import { type Platform, type PlatformChoice, detectPlatform } from '../platform';
import { parseAddress } from '../ip';
import type { Family } from '../acl/space';
import { compileAsPathRegex } from './regex';

export type { Platform };
export type Action = 'permit' | 'deny';

// --- Communities

// RFC 1997 and RFC 8326 values for the well-known communities Cisco accepts by name.
// "internet" is left out: it is a word for every route, not a value. A community list reads it below.
export const WELL_KNOWN: Record<string, string> = {
	'no-export': '65535:65281',
	'no-advertise': '65535:65282',
	'local-as': '65535:65283',
	gshut: '65535:0',
	'graceful-shutdown': '65535:0',
};
export const WELL_KNOWN_NAMES: Record<string, string> = {
	'65535:65281': 'no-export',
	'65535:65282': 'no-advertise',
	'65535:65283': 'local-AS',
	'65535:0': 'gshut',
};

// One community as aa:nn, from aa:nn, a 32-bit decimal or hexadecimal number (Cisco document 26634
// names all three forms) or a well-known name.
export function parseCommunity(word: string): string | null {
	const lower = word.toLowerCase();
	if (WELL_KNOWN[lower]) return WELL_KNOWN[lower];
	let m = /^(\d{1,5}):(\d{1,5})$/.exec(word);
	if (m) {
		const [hi, lo] = [Number(m[1]), Number(m[2])];
		return hi <= 65535 && lo <= 65535 ? `${hi}:${lo}` : null;
	}
	m = /^(\d{1,10}|0x[\da-f]{1,8})$/i.exec(word);
	if (m && Number(word) <= 0xffffffff) {
		const n = Number(word);
		return `${Math.floor(n / 65536)}:${n % 65536}`;
	}
	return null;
}

// --- Lists

export interface AsPathEntry {
	line: number;
	text: string;
	action: Action;
	regex: RegExp | null;
	problem?: string;
}

export interface AsPathList {
	name: string;
	line: number;
	entries: AsPathEntry[];
}

export interface CommunityEntry {
	line: number;
	text: string;
	action: Action;
	// Every community the route must carry for the line to match: none for "internet".
	communities: string[];
	problem?: string;
}

export interface CommunityList {
	name: string;
	type: 'standard' | 'expanded';
	line: number;
	entries: CommunityEntry[];
}

// --- Route-maps

export type MatchKind = 'prefix' | 'next-hop' | 'as-path' | 'community' | 'local-preference' | 'metric' | 'tag' | 'unknown';

export interface MatchClause {
	line: number;
	text: string;
	kind: MatchKind;
	family?: Family;
	names: string[];
	values: number[];
	exact?: boolean;
	problem?: string;
}

export type SetClause = { line: number; text: string } & (
	| { kind: 'local-preference' | 'weight' | 'tag'; value: number }
	| { kind: 'metric'; op: '=' | '+' | '-'; value: number }
	| { kind: 'origin'; value: 'igp' | 'egp' | 'incomplete' }
	| { kind: 'prepend'; asns: number[] }
	| { kind: 'prepend-last-as'; count: number }
	| { kind: 'community'; communities: string[]; additive: boolean }
	| { kind: 'community-none' }
	| { kind: 'comm-list-delete'; name: string }
	| { kind: 'next-hop'; family: Family; value: bigint }
	| { kind: 'next-hop-peer'; family: Family }
	| { kind: 'next-hop-unchanged'; family: Family }
	| { kind: 'unknown'; problem: string }
);

export interface Sequence {
	line: number;
	seq: number;
	action: Action;
	description?: string;
	matches: MatchClause[];
	sets: SetClause[];
	// continue with no number goes to the next sequence: target undefined.
	continue?: { line: number; text: string; target?: number };
	problems: string[];
}

export interface RouteMap {
	name: string;
	line: number;
	sequences: Sequence[];
}

export interface Policy {
	platform: Platform;
	routeMaps: Map<string, RouteMap>;
	prefixLists: Map<string, PrefixList>;
	asPathLists: Map<string, AsPathList>;
	communityLists: Map<string, CommunityList>;
}

export const prefixListKey = (family: Family, name: string) => `${family} ${name}`;

// --- Parsing

const isNumber = (s: string | undefined) => !!s && /^\d+$/.test(s);
const U32 = 0xffffffff;

function readNumber(word: string | undefined, max: number): number | null {
	return isNumber(word) && Number(word) <= max ? Number(word) : null;
}

function readMatch(words: string[], lower: string[], line: number, text: string): MatchClause {
	const base = { line, text, names: [] as string[], values: [] as number[] };
	const unknown = (problem: string): MatchClause => ({ ...base, kind: 'unknown', problem });
	const rest = words.slice(1);
	const head = lower.slice(1).join(' ');

	for (const [prefix, family] of [['ip address prefix-list', 4], ['ipv6 address prefix-list', 6]] as const) {
		if (head.startsWith(`${prefix} `)) return { ...base, kind: 'prefix', family, names: words.slice(4) };
	}
	for (const [prefix, family] of [['ip next-hop prefix-list', 4], ['ipv6 next-hop prefix-list', 6]] as const) {
		if (head.startsWith(`${prefix} `)) return { ...base, kind: 'next-hop', family, names: words.slice(4) };
	}
	if (/^(ip|ipv6) address /.test(head)) return unknown('Matching routes with an access list is not modelled; use a prefix-list.');
	if (lower[1] === 'as-path' && rest.length > 1) return { ...base, kind: 'as-path', names: rest.slice(1) };
	if (lower[1] === 'community' && rest.length > 1) {
		const names = rest.slice(1);
		// The command is "exact-match"; Cisco's own examples also write "exact".
		const exact = names.length > 1 && /^exact(-match)?$/i.test(names.at(-1)!);
		return { ...base, kind: 'community', names: exact ? names.slice(0, -1) : names, exact };
	}
	for (const kind of ['local-preference', 'metric', 'tag'] as const) {
		if (lower[1] !== kind || rest.length < 2) continue;
		const values = rest.slice(1).map((w) => readNumber(w, U32));
		if (values.some((v) => v === null)) return unknown(`"${rest.slice(1).join(' ')}" is not something this tool reads after match ${kind}.`);
		return { ...base, kind, values: values as number[] };
	}
	return unknown(`"match ${rest.join(' ')}" is not modelled.`);
}

function readSet(words: string[], lower: string[], line: number, text: string): SetClause {
	const base = { line, text };
	const unknown = (problem: string): SetClause => ({ ...base, kind: 'unknown', problem });
	const arg = words[2];

	switch (lower[1]) {
		case 'local-preference':
		case 'weight':
		case 'tag': {
			const value = readNumber(arg, lower[1] === 'weight' ? 65535 : U32);
			if (value === null || words.length !== 3) break;
			return { ...base, kind: lower[1], value };
		}
		case 'metric': {
			const m = /^([+-]?)(\d+)$/.exec(arg ?? '');
			if (!m || words.length !== 3 || Number(m[2]) > U32) break;
			return { ...base, kind: 'metric', op: (m[1] || '=') as '=' | '+' | '-', value: Number(m[2]) };
		}
		case 'origin': {
			const value = lower[2];
			if (value === 'igp' || value === 'incomplete') return words.length === 3 ? { ...base, kind: 'origin', value } : unknown(`"${text}" is not read.`);
			// IOS-XE writes "set origin egp AS"; the AS number is not modelled, the origin is.
			if (value === 'egp') return { ...base, kind: 'origin', value };
			break;
		}
		case 'as-path': {
			if (lower[2] !== 'prepend') break;
			if (lower[3] === 'last-as') {
				const count = readNumber(words[4], 10);
				return count && words.length === 5 ? { ...base, kind: 'prepend-last-as', count } : unknown('"set as-path prepend last-as" takes a count from 1 to 10.');
			}
			const asns = words.slice(3).map((w) => readNumber(w, U32));
			if (!asns.length || asns.some((a) => a === null)) return unknown('Only AS numbers in asplain form are read after "set as-path prepend".');
			return { ...base, kind: 'prepend', asns: asns as number[] };
		}
		case 'community': {
			const args = words.slice(2);
			if (args.length === 1 && args[0].toLowerCase() === 'none') return { ...base, kind: 'community-none' };
			const additive = args.at(-1)?.toLowerCase() === 'additive';
			const values = (additive ? args.slice(0, -1) : args).map(parseCommunity);
			if (!values.length || values.some((v) => v === null)) {
				return unknown(`Only aa:nn, decimal, hexadecimal and well-known communities (no-export, no-advertise, local-AS, gshut) are read in "${text}".`);
			}
			return { ...base, kind: 'community', communities: [...new Set(values as string[])], additive };
		}
		case 'comm-list': {
			if (words.length === 4 && lower[3] === 'delete') return { ...base, kind: 'comm-list-delete', name: words[2] };
			break;
		}
		case 'ip':
		case 'ipv6': {
			const family: Family = lower[1] === 'ipv6' ? 6 : 4;
			if (lower[2] !== 'next-hop' || words.length !== 4) break;
			if (lower[3] === 'peer-address') return { ...base, kind: 'next-hop-peer', family };
			if (lower[3] === 'unchanged') return { ...base, kind: 'next-hop-unchanged', family };
			const address = parseAddress(words[3]);
			if (address && address.family === family) return { ...base, kind: 'next-hop', family, value: address.value };
			break;
		}
	}
	return unknown(`"${text}" is not modelled.`);
}

const stripQuotes = (s: string) => (s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s);

export function parsePolicy(text: string, platformChoice: PlatformChoice = 'auto'): Policy {
	const platform = platformChoice === 'auto' ? detectPlatform(text) : platformChoice;
	const prefixLists = new Map<string, PrefixList>();
	for (const list of parseConfig(text, platform).lists) {
		if (list.kind === 'prefix-list') prefixLists.set(prefixListKey(list.family, list.name), list);
	}
	const routeMaps = new Map<string, RouteMap>();
	const asPathLists = new Map<string, AsPathList>();
	const communityLists = new Map<string, CommunityList>();
	let current: Sequence | null = null;

	const lines = text.split(/\r?\n/);
	for (let n = 0; n < lines.length; n++) {
		const line = n + 1;
		const textLine = lines[n].trim();
		const words = textLine.split(/\s+/).filter(Boolean);
		const lower = words.map((w) => w.toLowerCase());
		if (!words.length || /^[!#]/.test(textLine)) {
			if (textLine.startsWith('!')) current = null;
			continue;
		}

		// Inside a route-map sequence: its match, set, continue and description lines.
		if (current) {
			if (lower[0] === 'match' && words.length > 1) {
				current.matches.push(readMatch(words, lower, line, textLine));
				continue;
			}
			if (lower[0] === 'set' && words.length > 1) {
				current.sets.push(readSet(words, lower, line, textLine));
				continue;
			}
			if (lower[0] === 'continue' && words.length <= 2) {
				const target = words[1] === undefined ? undefined : readNumber(words[1], 65535);
				if (target === null) current.problems.push(`"${textLine}" does not name a sequence number.`);
				else current.continue = { line, text: textLine, target };
				continue;
			}
			if (lower[0] === 'description') {
				current.description = words.slice(1).join(' ');
				continue;
			}
			if (lower[0] === 'exit') {
				current = null;
				continue;
			}
			current = null;
		}

		// route-map NAME [permit|deny] [SEQ]: both default to permit 10. Entering an existing
		// sequence again adds to it, and a new action replaces the old one.
		if (lower[0] === 'route-map' && words.length >= 2 && words.length <= 4) {
			const name = words[1];
			let action: Action = 'permit';
			let seq = 10;
			let i = 2;
			if (lower[i] === 'permit' || lower[i] === 'deny') action = lower[i++] as Action;
			if (words[i] !== undefined) {
				const value = readNumber(words[i], 65535);
				if (value === null || i + 1 !== words.length) continue;
				seq = value;
			}
			let map = routeMaps.get(name);
			if (!map) {
				map = { name, line, sequences: [] };
				routeMaps.set(name, map);
			}
			current = map.sequences.find((s) => s.seq === seq) ?? null;
			if (current) current.action = action;
			else {
				current = { line, seq, action, matches: [], sets: [], problems: [] };
				map.sequences.push(current);
				map.sequences.sort((a, b) => a.seq - b.seq);
			}
			continue;
		}

		// ip as-path access-list NAME [seq N] permit|deny REGEX
		if (lower[0] === 'ip' && lower[1] === 'as-path' && lower[2] === 'access-list' && words.length >= 5) {
			const name = words[3];
			let i = 4;
			if (lower[i] === 'seq' && isNumber(words[i + 1])) i += 2;
			const action = lower[i];
			if (action !== 'permit' && action !== 'deny') continue;
			const source = stripQuotes(textLine.split(/\s+/).slice(i + 1).join(' '));
			const compiled = compileAsPathRegex(source);
			let list = asPathLists.get(name);
			if (!list) {
				list = { name, line, entries: [] };
				asPathLists.set(name, list);
			}
			list.entries.push(
				typeof compiled === 'string'
					? { line, text: textLine, action, regex: null, problem: compiled }
					: { line, text: textLine, action, regex: compiled },
			);
			continue;
		}

		// ip community-list 1-99|100-500|standard NAME|expanded NAME [seq N] permit|deny ...
		if (lower[0] === 'ip' && lower[1] === 'community-list' && words.length >= 4) {
			let type: 'standard' | 'expanded';
			let name: string;
			let i: number;
			if (lower[2] === 'standard' || lower[2] === 'expanded') {
				type = lower[2];
				name = words[3];
				i = 4;
			} else if (isNumber(words[2])) {
				const number = Number(words[2]);
				if (number >= 1 && number <= 99) type = 'standard';
				else if (number >= 100 && number <= 500) type = 'expanded';
				else continue;
				name = words[2];
				i = 3;
			} else continue;
			if (lower[i] === 'seq' && isNumber(words[i + 1])) i += 2;
			const action = lower[i];
			if (action !== 'permit' && action !== 'deny') continue;
			let list = communityLists.get(name);
			if (!list) {
				list = { name, type, line, entries: [] };
				communityLists.set(name, list);
			}
			const base = { line, text: textLine, action: action as Action, communities: [] as string[] };
			if (type === 'expanded') {
				list.entries.push({ ...base, problem: 'Expanded community lists are not modelled yet.' });
				continue;
			}
			// IOS: every route belongs to the internet community, so it asks nothing of a route. The NX-OS
			// guide lists the name without saying what it matches.
			const named = words.slice(i + 1);
			const values = (platform === 'ios' ? named.filter((w) => w.toLowerCase() !== 'internet') : named).map(parseCommunity);
			if (!named.length || values.some((v) => v === null)) {
				list.entries.push({ ...base, problem: `Only aa:nn, decimal, hexadecimal and well-known communities (no-export, no-advertise, local-AS, gshut${platform === 'ios' ? ', internet' : ''}) are read in a community list.` });
			} else list.entries.push({ ...base, communities: [...new Set(values as string[])] });
			continue;
		}
	}

	// continue: IOS-XE only goes forward, to a sequence that exists. NX-OS does not document
	// where continue goes, so it is not modelled there.
	for (const map of routeMaps.values()) {
		for (const s of map.sequences) {
			if (!s.continue) continue;
			if (platform === 'nxos') s.problems.push('Cisco does not document how NX-OS evaluates "continue", so it is not modelled.');
			else if (s.continue.target === undefined && s === map.sequences.at(-1)) s.problems.push('"continue" in the last sequence has nowhere to go; what IOS-XE does then is not documented.');
			else if (s.continue.target !== undefined && s.continue.target <= s.seq) s.problems.push(`"continue ${s.continue.target}" points back; IOS-XE only continues to a higher sequence.`);
			else if (s.continue.target !== undefined && !map.sequences.some((t) => t.seq === s.continue!.target)) {
				s.problems.push(`Sequence ${s.continue.target} does not exist; what IOS-XE does then is not documented.`);
			}
		}
	}
	return { platform, routeMaps, prefixLists, asPathLists, communityLists };
}
