// Reads Cisco IOS-XE and NX-OS access lists and prefix-lists from pasted configuration: numbered
// and named IPv4 ACLs, IPv6 ACLs, and IPv4 and IPv6 prefix-lists. Other lines are skipped.
//
// The rule throughout: never guess. A line that cannot be fully understood is kept, marked "not
// analyzed" with the reason, and left out of the analysis. Options that narrow what a line
// matches but are not modelled (time-range, fragments, TCP flags, tos...) are recorded as
// conditions: the line matches at most its boxes.
//
// The parts: model.ts (the lists as read), match.ts (what one line matches), fields.ts (its
// addresses, ports and protocol), groups.ts (object groups), prefix-list.ts and tokens.ts (words).
import { type PlatformChoice, detectPlatform } from '../platform';
import { readProtocol } from './fields';
import { Groups, collectGroups } from './groups';
import { readMatch } from './match';
import type { Acl, AclEntry, Action, FilterList, Note, Parsed, PrefixList, PrefixListEntry } from './model';
import { readPrefixListLine } from './prefix-list';
import type { Family, Interval } from './space';
import { Reject, isNumber } from './tokens';

export type * from './model';

// --- Lines and blocks

interface Pending {
	line: number;
	text: string;
	seq: number;
	action: Action;
	words: string[];
	remark?: string;
	// Why the router refuses the line.
	rejected?: string;
	// Why a line is not analyzed, for one that is not a plain permit or deny.
	problem?: string;
	unclear?: boolean;
}

function entryFrom(p: Pending, family: Family, type: 'standard' | 'extended', groups: Groups): AclEntry {
	const base = { line: p.line, text: p.text, seq: p.seq, action: p.action, remark: p.remark, conditions: [] as string[], layer4: false, logs: false, notes: [] as Note[] };
	if (p.rejected) return { ...base, boxes: null, problem: p.rejected, rejected: true };
	if (p.problem) return { ...base, boxes: null, problem: p.problem, ...(p.unclear ? { unclear: true } : {}) };
	try {
		const m = readMatch(p.words, family, type, groups);
		return { ...base, boxes: m.boxes, notes: m.notes, conditions: m.conditions, layer4: m.layer4, logs: m.logs, ...(m.dscp ? { dscp: m.dscp } : {}) };
	} catch (error) {
		if (!(error instanceof Reject)) throw error;
		let protocols: Interval | undefined;
		if (type === 'extended') {
			try {
				const { lo, hi } = readProtocol(p.words[0], family);
				protocols = { lo, hi };
			} catch {}
		}
		return { ...base, boxes: null, problem: error.message, protocols };
	}
}

// The lines every ACL ends with, which show in no configuration. IPv6 ACLs let neighbor
// solicitations and advertisements through before the final deny. Router solicitations and
// advertisements are dropped by it on both platforms: the NX-OS 10.4(x) guide says they "will not
// be permitted" and need lines of their own.
function implicitEntries(acl: Acl): AclEntry[] {
	const lines = acl.empty
		? [acl.family === 6 ? 'permit ipv6 any any' : acl.type === 'standard' ? 'permit any' : 'permit ip any any']
		: acl.family === 4
			? [acl.type === 'standard' ? 'deny any' : 'deny ip any any']
			: [
					'permit icmp any any nd-na',
					'permit icmp any any nd-ns',
					'deny ipv6 any any',
				];
	return lines.map((text) => {
		const [action, ...words] = text.split(' ');
		return { ...entryFrom({ line: 0, text, seq: Infinity, action: action as Action, words }, acl.family, acl.type, new Groups()), implicit: true, ...(acl.empty ? { empty: true } : {}) };
	});
}

// The number the router gives a line written without one: `step` above the last. Cisco's documents
// have the same rule for access lists (225 is followed by 235 on NX-OS) and prefix-lists (3 is
// followed by 8).
const nextSeq = (lines: { seq: number }[], step: number, atLeast = 0) => lines.reduce((highest, { seq }) => Math.max(highest, seq), atLeast) + step;

const usedSeq = (lines: { seq: number; rejected?: unknown }[], seq: number, listWords: string) =>
	lines.some((l) => !l.rejected && l.seq === seq) ? `Sequence number ${seq} is already used in this ${listWords}; the router rejects this line.` : undefined;

// An access list while it is read. Lines are added and removed ("no 20") in the order they are
// written, as the router takes them.
interface Building {
	acl: Acl;
	pending: Pending[];
	// Remarks not yet followed by a line.
	remarks: string[];
	// The highest number an NX-OS remark takes; there a remark is numbered like a line.
	remarkSeq: number;
}

const sameWords = (a: { action: Action; words: string[] }, b: { action: Action; words: string[] }) => a.action === b.action && a.words.join(' ').toLowerCase() === b.words.join(' ').toLowerCase();

function addLine(list: Building, line: Omit<Pending, 'seq' | 'remark'> & { seq: number | null }) {
	const { acl, pending, remarks } = list;
	const seq = line.seq ?? nextSeq(pending, 10, list.remarkSeq);
	let rejected = usedSeq(pending, seq, 'ACL');
	if (!rejected && acl.platform === 'ios' && acl.family === 4 && !line.problem) {
		// The IOS-XE guide: an entry that matches an existing one but for its number changes nothing. That
		// matters only where the new number is lower, as the line would have moved ahead.
		const twin = pending.find((p) => !p.rejected && !p.problem && p.seq > seq && sameWords(p, line));
		if (twin) rejected = `The same line is already in the list as seq ${twin.seq}, so the router does not add it again. Remove that one first to move the line.`;
	}
	pending.push({ ...line, seq, remark: remarks.length ? remarks.join('\n') : undefined, ...(rejected ? { rejected } : {}) });
	list.remarks = [];
}

function addRemark(list: Building, text: string, seq: number | null) {
	list.remarks.push(text);
	if (list.acl.platform === 'nxos') list.remarkSeq = Math.max(list.remarkSeq, seq ?? nextSeq(list.pending, 10, list.remarkSeq));
}

// "no 20", "no permit tcp any any eq 80" or "no 20 permit ...": the line goes.
function removeLine(list: Building, words: string[]) {
	const read = readAclLine(words, list.acl.family) ?? (/^sequence$/i.test(words[0] ?? '') ? readSeq(words.slice(1)) : readSeq(words));
	if (!read || read.remark !== undefined) return;
	const { seq, action, rest } = read;
	list.pending = list.pending.filter((p) => p.rejected || !(seq !== null ? p.seq === seq : action && sameWords(p, { action, words: rest })));
}

const readSeq = (words: string[]): AclLine | null => (words.length === 1 && isNumber(words[0]) ? { seq: Number(words[0]), rest: [] } : null);

function finishAcl({ acl, pending, remarks }: Building, groups: Groups) {
	acl.empty = pending.every((p) => p.rejected);
	if (remarks.length) acl.endRemark = remarks.join('\n');
	const entries = pending.map((p) => entryFrom(p, acl.family, acl.type, groups)).sort((a, b) => a.seq - b.seq);
	acl.entries.push(...entries, ...implicitEntries(acl));
}

interface AclLine {
	seq: number | null;
	action?: Action;
	remark?: string;
	rest: string[];
	problem?: string;
}

// One line inside an ACL: "[seq] permit|deny ...", "sequence N ..." or "... sequence N" (IOS
// IPv6), a remark, or one of the IOS lines that let in traffic by another list or a login.
function readAclLine(words: string[], family: Family): AclLine | null {
	let i = 0;
	let seq: number | null = null;
	if (words[0]?.toLowerCase() === 'sequence' && isNumber(words[1])) {
		seq = Number(words[1]);
		i = 2;
	} else if (isNumber(words[0])) {
		seq = Number(words[0]);
		i = 1;
	}
	const keyword = words[i]?.toLowerCase();
	let rest = words.slice(i + 1);
	if (keyword === 'remark') return { seq, remark: rest.join(' '), rest: [] };
	if (keyword === 'permit' || keyword === 'deny') {
		if (family === 6 && seq === null && rest.at(-2)?.toLowerCase() === 'sequence' && isNumber(rest.at(-1))) {
			seq = Number(rest.at(-1));
			rest = rest.slice(0, -2);
		}
		return { seq, action: keyword, rest };
	}
	if (keyword === 'evaluate') return { seq, action: 'permit', rest, problem: `"${words.slice(i).join(' ')}" permits the return traffic a reflexive list has recorded, which is not in the configuration.` };
	if (keyword === 'dynamic') {
		const action = rest.map((w) => w.toLowerCase()).find((w): w is Action => w === 'permit' || w === 'deny') ?? 'permit';
		return { seq, action, rest, problem: '"dynamic" (lock-and-key) applies only to users who have logged in, so the line is not analyzed.' };
	}
	return null;
}

// Lines inside an ACL that are settings of the list, not rules.
const SETTINGS = ['statistics', 'fragments', 'ignore', 'hardware', 'description'];

const NUMBERED_STANDARD = (n: number) => (n >= 1 && n <= 99) || (n >= 1300 && n <= 1999);
const NUMBERED_EXTENDED = (n: number) => (n >= 100 && n <= 199) || (n >= 2000 && n <= 2699);

// "ip access-list WORD" commands that open no list of that name.
const NOT_A_LIST = ['logging', 'log-update', 'resequence', 'role-based', 'fqdn', 'persistent', 'match-local-traffic', 'helper'];

const indentOf = (line: string) => line.length - line.trimStart().length;

export function parseConfig(text: string, platformChoice: PlatformChoice = 'auto'): Parsed {
	const platform = platformChoice === 'auto' ? detectPlatform(text) : platformChoice;
	const acls = new Map<string, Building>();
	const prefixLists = new Map<string, PrefixList>();
	const lists = new Map<string, FilterList>();
	let block: Building | null = null;
	let indent = 0;

	const aclFor = (key: string, make: () => Omit<Acl, 'kind' | 'platform' | 'settings' | 'entries'>) => {
		let found = acls.get(key);
		if (!found) {
			found = { acl: { kind: 'acl', platform, settings: [], entries: [], ...make() }, pending: [], remarks: [], remarkSeq: 0 };
			acls.set(key, found);
			lists.set(`acl ${key}`, found.acl);
		}
		return found;
	};

	const lines = text.split(/\r?\n/);
	const groups = collectGroups(lines);
	for (let n = 0; n < lines.length; n++) {
		const textLine = lines[n].trim();
		const words = textLine.split(/\s+/).filter(Boolean);
		const lower = words.map((w) => w.toLowerCase());
		// A comment does not leave the list: "!" can stand between its lines.
		if (!words.length || /^[!#]/.test(textLine)) continue;

		// Inside a named ACL: its entries, until something else starts.
		if (block) {
			const inside = indentOf(lines[n]) > indent;
			const entry = readAclLine(words, block.acl.family);
			if (entry) {
				if (entry.remark !== undefined) addRemark(block, entry.remark, entry.seq);
				else addLine(block, { line: n + 1, text: textLine, seq: entry.seq, action: entry.action!, words: entry.rest, problem: entry.problem });
				continue;
			}
			if (SETTINGS.includes(lower[0])) {
				block.acl.settings.push(textLine);
				continue;
			}
			if (lower[0] === 'no' && (inside || isNumber(words[1]) || ['permit', 'deny', 'remark', 'sequence', 'evaluate', 'dynamic', ...SETTINGS].includes(lower[1]))) {
				removeLine(block, words.slice(1));
				continue;
			}
			// Another line of the list, by its number or its indent: what it does is not known, but
			// the lines after it still belong to the list.
			if (lower[0] !== 'exit' && lower[0] !== 'end' && (inside || isNumber(words[0]))) {
				const numbered = isNumber(words[0]);
				addLine(block, {
					line: n + 1,
					text: textLine,
					seq: numbered ? Number(words[0]) : null,
					action: 'deny',
					words: [],
					problem: `"${words[numbered ? 1 : 0] ?? textLine}" is not an access list line this tool knows, so the line is not analyzed.`,
					unclear: true,
				});
				continue;
			}
			block = null;
		}

		// no access-list 101, no ip access-list extended NAME, no ip prefix-list NAME [seq N ...]
		if (lower[0] === 'no') {
			if (lower[1] === 'access-list' && isNumber(words[2])) {
				// Whatever follows the number, the whole numbered list goes.
				acls.delete(`4 ${Number(words[2])}`);
				lists.delete(`acl 4 ${Number(words[2])}`);
			} else if ((lower[1] === 'ip' || lower[1] === 'ipv6') && lower[2] === 'access-list') {
				const name = lower[3] === 'standard' || lower[3] === 'extended' ? words[4] : words[3];
				const key = `${lower[1] === 'ipv6' ? 6 : 4} ${name}`;
				acls.delete(key);
				lists.delete(`acl ${key}`);
			} else if ((lower[1] === 'ip' || lower[1] === 'ipv6') && lower[2] === 'prefix-list' && words[3]) {
				const key = `${lower[1] === 'ipv6' ? 6 : 4} ${words[3]}`;
				const list = prefixLists.get(key);
				if (!list || lower[4] === 'description') continue;
				const read = readPrefixListLine(words.slice(1), n + 1, textLine);
				const { seq = null, entry = null } = read ?? {};
				const goes = (e: PrefixListEntry) =>
					!e.rejected && (seq !== null ? e.seq === seq : !entry || (e.action === entry.action && e.network === entry.network && e.length === entry.length && e.lo === entry.lo && e.hi === entry.hi));
				list.entries = list.entries.filter((e) => !goes(e));
				if (!list.entries.some((e) => !e.rejected)) {
					prefixLists.delete(key);
					lists.delete(`prefix-list ${key}`);
				}
			}
			continue;
		}

		// access-list 101 permit tcp ...
		if (lower[0] === 'access-list' && isNumber(words[1])) {
			const number = Number(words[1]);
			const type = NUMBERED_STANDARD(number) ? 'standard' : NUMBERED_EXTENDED(number) ? 'extended' : null;
			if (!type) continue;
			const found = aclFor(`4 ${number}`, () => ({ name: String(number), family: 4, type, line: n + 1 }));
			const entry = readAclLine(words.slice(2), 4);
			if (entry?.remark !== undefined) addRemark(found, entry.remark, null);
			else if (entry) addLine(found, { line: n + 1, text: textLine, seq: null, action: entry.action!, words: entry.rest, problem: entry.problem });
			continue;
		}

		// ip access-list extended NAME, ip access-list standard NAME, ip access-list NAME (NX-OS),
		// ipv6 access-list NAME.
		if ((lower[0] === 'ip' || lower[0] === 'ipv6') && lower[1] === 'access-list' && words.length >= 3) {
			const family: Family = lower[0] === 'ipv6' ? 6 : 4;
			let type: 'standard' | 'extended' = 'extended';
			let name = words[2];
			if (family === 4 && (lower[2] === 'standard' || lower[2] === 'extended')) {
				type = lower[2] as 'standard' | 'extended';
				name = words[3];
			} else if (words.length > 3 || NOT_A_LIST.includes(lower[2])) {
				continue;
			}
			if (!name) continue;
			block = aclFor(`${family} ${name}`, () => ({ name, family, type, line: n + 1, header: textLine }));
			indent = indentOf(lines[n]);
			continue;
		}

		// ip prefix-list NAME [seq N] permit|deny PREFIX [ge N] [le N]
		if ((lower[0] === 'ip' || lower[0] === 'ipv6') && lower[1] === 'prefix-list' && words.length >= 4) {
			const read = readPrefixListLine(words, n + 1, textLine);
			if (!read) continue;
			const key = `${read.family} ${read.name}`;
			let found = prefixLists.get(key);
			if (!found) {
				found = { kind: 'prefix-list', name: read.name, family: read.family, line: n + 1, entries: [] };
				prefixLists.set(key, found);
				lists.set(`prefix-list ${key}`, found);
			}
			if (!read.entry) continue;
			const seq = read.seq ?? nextSeq(found.entries, 5);
			const used = usedSeq(found.entries, seq, 'prefix-list');
			found.entries.push({ ...read.entry, seq, ...(used ? { rejected: true, problem: used } : {}) });
		}
	}

	for (const found of acls.values()) finishAcl(found, groups);
	for (const list of prefixLists.values()) list.entries.sort((a, b) => a.seq - b.seq);
	return { platform, lists: [...lists.values()] };
}
