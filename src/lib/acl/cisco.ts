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
	seq: number | null;
	action: Action;
	words: string[];
	remark?: string;
}

function entryFrom(p: Pending, family: Family, type: 'standard' | 'extended', groups: Groups): AclEntry {
	const base = { line: p.line, text: p.text, seq: p.seq ?? 0, action: p.action, remark: p.remark, conditions: [] as string[], logs: false, notes: [] as Note[] };
	try {
		const m = readMatch(p.words, family, type, groups);
		return { ...base, boxes: m.boxes, notes: m.notes, conditions: m.conditions, logs: m.logs, ...(m.dscp ? { dscp: m.dscp } : {}) };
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
	const lines =
		acl.family === 4
			? [acl.type === 'standard' ? 'deny any' : 'deny ip any any']
			: [
					'permit icmp any any nd-na',
					'permit icmp any any nd-ns',
					'deny ipv6 any any',
				];
	return lines.map((text) => {
		const [action, ...words] = text.split(' ');
		return { ...entryFrom({ line: 0, text, seq: null, action: action as Action, words }, acl.family, acl.type, new Groups()), implicit: true, seq: Infinity };
	});
}

// The sequence number of each line as the router gives it: one written, or the next multiple of
// `step` above the highest so far. A repeated number is refused by the router. The lines are
// returned in the order they run.
function numberLines<Entry extends { seq: number; problem?: string; rejected?: boolean }>(lines: { entry: Entry; seq: number | null }[], step: number, listWords: string): Entry[] {
	let highest = 0;
	const seen = new Set<number>();
	for (const { entry, seq } of lines) {
		if (seq === null) entry.seq = Math.floor(highest / step) * step + step;
		if (seen.has(entry.seq)) {
			entry.rejected = true;
			entry.problem = `Sequence number ${entry.seq} is already used in this ${listWords}; the router rejects this line.`;
		}
		seen.add(entry.seq);
		highest = Math.max(highest, entry.seq);
	}
	return lines.map(({ entry }) => entry).sort((a, b) => a.seq - b.seq);
}

function finishAcl(acl: Acl, pending: Pending[], groups: Groups) {
	const entries = numberLines(pending.map((p) => ({ entry: entryFrom(p, acl.family, acl.type, groups), seq: p.seq })), 10, 'ACL');
	for (const entry of entries) if (entry.rejected) entry.boxes = null;
	acl.entries.push(...entries, ...implicitEntries(acl));
}

// One line inside an ACL: "[seq] permit|deny ...", "sequence N ..." (IOS IPv6) or a remark.
function readAclLine(words: string[]): { seq: number | null; action?: Action; remark?: string; rest: string[] } | null {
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
	if (keyword === 'permit' || keyword === 'deny') return { seq, action: keyword, rest: words.slice(i + 1) };
	if (keyword === 'remark') return { seq, remark: words.slice(i + 1).join(' '), rest: [] };
	return null;
}

const NUMBERED_STANDARD = (n: number) => (n >= 1 && n <= 99) || (n >= 1300 && n <= 1999);
const NUMBERED_EXTENDED = (n: number) => (n >= 100 && n <= 199) || (n >= 2000 && n <= 2699);

export function parseConfig(text: string, platformChoice: PlatformChoice = 'auto'): Parsed {
	const platform = platformChoice === 'auto' ? detectPlatform(text) : platformChoice;
	const lists: FilterList[] = [];
	const acls = new Map<string, { acl: Acl; pending: Pending[] }>();
	const prefixLists = new Map<string, { list: PrefixList; entries: { entry: PrefixListEntry; seq: number | null }[] }>();
	let block: { acl: Acl; pending: Pending[] } | null = null;
	let remark: string | undefined;

	const aclFor = (key: string, make: () => Acl) => {
		let found = acls.get(key);
		if (!found) {
			found = { acl: make(), pending: [] };
			acls.set(key, found);
			lists.push(found.acl);
		}
		return found;
	};

	const lines = text.split(/\r?\n/);
	const groups = collectGroups(lines);
	for (let n = 0; n < lines.length; n++) {
		const textLine = lines[n].trim();
		const words = textLine.split(/\s+/).filter(Boolean);
		const lower = words.map((w) => w.toLowerCase());
		if (!words.length || /^[!#]/.test(textLine)) {
			if (textLine.startsWith('!')) block = null;
			continue;
		}

		// Inside a named ACL: its entries, until something else starts.
		if (block) {
			const entry = readAclLine(words);
			if (entry) {
				if (entry.remark !== undefined) remark = entry.remark;
				else {
					block.pending.push({ line: n + 1, text: textLine, seq: entry.seq, action: entry.action!, words: entry.rest, remark });
					remark = undefined;
				}
				continue;
			}
			if (lower[0] === 'statistics' || lower[0] === 'fragments' || lower[0] === 'exit' || lower[0] === 'no') continue;
			block = null;
		}

		// access-list 101 permit tcp ...
		if (lower[0] === 'access-list' && isNumber(words[1])) {
			const number = Number(words[1]);
			const type = NUMBERED_STANDARD(number) ? 'standard' : NUMBERED_EXTENDED(number) ? 'extended' : null;
			if (!type) continue;
			const found = aclFor(`4 ${number}`, () => ({ kind: 'acl', name: String(number), family: 4, type, line: n + 1, entries: [] }));
			const keyword = lower[2];
			if (keyword === 'remark') remark = words.slice(3).join(' ');
			else if (keyword === 'permit' || keyword === 'deny') {
				found.pending.push({ line: n + 1, text: textLine, seq: null, action: keyword, words: words.slice(3), remark });
				remark = undefined;
			}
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
			} else if (words.length > 3 || ['logging', 'log-update', 'resequence', 'role-based'].includes(lower[2])) {
				continue;
			}
			if (!name) continue;
			block = aclFor(`${family} ${name}`, () => ({ kind: 'acl', name, family, type, line: n + 1, header: textLine, entries: [] }));
			remark = undefined;
			continue;
		}

		// ip prefix-list NAME [seq N] permit|deny PREFIX [ge N] [le N]
		if ((lower[0] === 'ip' || lower[0] === 'ipv6') && lower[1] === 'prefix-list' && words.length >= 4) {
			const read = readPrefixListLine(words, n + 1, textLine);
			if (!read) continue;
			let found = prefixLists.get(`${read.family} ${read.name}`);
			if (!found) {
				found = { list: { kind: 'prefix-list', name: read.name, family: read.family, line: n + 1, entries: [] }, entries: [] };
				prefixLists.set(`${read.family} ${read.name}`, found);
				lists.push(found.list);
			}
			if (read.entry) found.entries.push({ entry: read.entry, seq: read.seq });
			continue;
		}
	}

	for (const { acl, pending } of acls.values()) finishAcl(acl, pending, groups);

	for (const { list, entries } of prefixLists.values()) list.entries.push(...numberLines(entries, 5, 'prefix-list'));
	return { platform, lists };
}
