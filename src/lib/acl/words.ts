// The sentences the ACL analyzer's page prints for a finding. They live here, not in the page's
// script, so the tools index can show them word for word and tests/featured.test.ts can check it.
import type { Finding } from './analyze';
import type { AclEntry, FilterList, Parsed, PrefixListEntry } from './cisco';
import type { ListReport } from './report';
import { numbered } from '../format';

// "seq 10", "seqs 50 and 60", "seqs 10, 20 and 30"
export const seqList = (list: FilterList, indexes: number[]) => numbered('seq', indexes.map((i) => list.entries[i].seq));

// The analyzer's messages quote names with straight quotes; the sentences take the site's curly ones.
export const curly = (text: string) => text.replace(/"([^"\n]*)"/g, '“$1”');

// Said in place of the hidden deny of a list the router has no line of.
export const EMPTY_LIST = 'The list has no line the router accepts, and an interface with an empty access list permits everything. The hidden deny comes with the first line.';

export function explain(list: FilterList, entry: AclEntry | PrefixListEntry, finding: Finding): string {
	const action = entry.action;
	switch (finding.status) {
		case 'shadowed':
			return `Never matches: ${seqList(list, finding.by)} take${finding.by.length === 1 ? 's' : ''} all of its traffic first, some with the opposite action, so this ${action} never applies.`;
		case 'redundant':
			return `Never matches: ${seqList(list, finding.by)} already ${finding.by.length > 1 ? action : action === 'deny' ? 'denies' : 'permits'} all of its traffic.`;
		case 'unneeded':
			return `Can be removed: ${seqList(list, finding.by)} would ${action} the same traffic.`;
		case 'unknown':
		case 'rejected':
			return curly(finding.message ?? '');
		default:
			if ('conditions' in entry && entry.conditions.length) {
				return `Matches only while its conditions hold (${entry.conditions.join(', ')}), so it is never counted as covering other lines.`;
			}
			return '';
	}
}

// Whether a line was written with its sequence number: "10 permit …", IOS-XE IPv6 "sequence 10
// permit …", or a prefix-list's "seq 10". A numbered ACL line, or a prefix-list line without
// "seq", gets the number the router gives it, and the home page says so.
export const seqWritten = (list: FilterList, text: string, seq: number) =>
	list.kind === 'acl' ? new RegExp(`^\\s*(sequence\\s+)?${seq}\\s|\\ssequence\\s+${seq}\\s*$`, 'i').test(text) : /\bseq\s+\d+/i.test(text);

// What the home page and the analyzer's summary say when a list has no finding at all.
export const NO_FINDINGS = 'No line is shadowed, redundant or unneeded, and every line was analyzed.';

// An unneeded line can go because a later line decides its traffic the same way; if that later line
// can go too, removing both changes the list. So when an unneeded line is listed with another line
// that can be removed, the home page says to remove them one at a time, as the analyzer's Clean up
// does.
export const ONE_AT_A_TIME = 'Remove these lines one at a time and check again after each: removing one can make another needed.';
export const oneAtATime = (statuses: string[]) =>
	statuses.includes('unneeded') && statuses.filter((s) => s === 'unneeded' || s === 'redundant').length > 1;

// Whether pasted text holds a list of its own: an access list or prefix-list line, a numbered
// access-list line or an NX-OS list. The home page lets such a paste replace its sample.
export const startsList = (text: string) =>
	/^\s*(ip|ipv6)\s+(access-list|prefix-list)\s|^\s*access-list\s+\d+\s/im.test(text);

// The home page's first comment line above its code: the tool that runs there and its sources, as
// the home page promises. No longer than the sample's longest line, so it wraps no sooner than the code.
export const SOURCE_REMARK = '! ACL analyzer, from Cisco’s IOS-XE and NX-OS docs';

// The home page's second comment line above its code: a first edit to try, then what state the
// box is in, so the line never goes blank (it keeps its room, so the code does not move).
export const TRY = '! Try: change eq 443 on seq 10 to eq 80';
export type BoxState = 'sample' | 'edited' | 'own' | 'cleared' | 'empty';
export const REMARK: Record<BoxState, string> = {
	sample: TRY,
	edited: '! Edited: Restore the sample undoes it',
	own: '! Your list, analyzed as you type',
	cleared: '! Cleared: Undo clear brings it back',
	empty: '! Empty: paste a list to analyze',
};
// The second comment line after an edit that made lines match which never did (a shadowed or
// redundant line no longer is), so the findings do not just disappear. No longer than `TRY`.
export function nowMatch(seqs: (number | string)[]): string {
	const lines =
		seqs.length === 1 ? `seq ${seqs[0]} now matches` : seqs.length === 2 ? `seq ${seqs[0]} and ${seqs[1]} now match` : '';
	const text = `! Edited: ${lines}`;
	return lines && text.length <= TRY.length ? text : `! Edited: ${seqs.length} lines now match`;
}
// The lines that never matched in one analysis (shadowed or redundant) and match in the next,
// by list and sequence number, in order: what an edit made match.
type Analysis = { parsed: { lists: FilterList[] }; reports: { findings: Finding[] }[] };
const NEVER = new Set(['shadowed', 'redundant']);
export function nowMatching(before: Analysis, after: Analysis): number[] {
	const key = (list: FilterList, seq: number) => `${list.kind} ${list.name}\n${seq}`;
	const never = new Set(
		before.parsed.lists.flatMap((list, li) =>
			before.reports[li].findings.flatMap((f, i) => (NEVER.has(f.status) ? [key(list, list.entries[i].seq)] : [])),
		),
	);
	return after.parsed.lists
		.flatMap((list, li) =>
			after.reports[li].findings.flatMap((f, i) => {
				const entry = list.entries[i];
				const matches = f.status === 'ok' || f.status === 'unneeded';
				return matches && !('implicit' in entry && entry.implicit) && never.has(key(list, entry.seq)) ? [entry.seq] : [];
			}),
		)
		.sort((a, b) => a - b);
}
// Which of them: the sample, the sample edited (it still starts with its first line), the
// visitor's own text, or an empty box, after the visitor's own text was cleared or not.
export function boxState(text: string, sample: string, cleared: boolean): BoxState {
	if (text === sample) return 'sample';
	if (text.trim() === '') return cleared ? 'cleared' : 'empty';
	return text.startsWith(sample.split('\n')[0]) ? 'edited' : 'own';
}

// The home page's name for each kind of finding, shown before its sentence.
export const FINDING_WORD: Record<string, string> = {
	shadowed: 'Shadowed',
	redundant: 'Redundant',
	unneeded: 'Unneeded',
	unknown: 'Not analyzed',
	rejected: 'Rejected',
};

// What the page says of a line that keeps neighbor discovery out, and what to add before it.
const ND_KEYWORDS: Record<string, string> = {
	'neighbor solicitations': 'nd-ns',
	'neighbor advertisements': 'nd-na',
};
export const blocksDiscovery = (blocked: string[]) =>
	`Blocks IPv6 neighbor discovery (${blocked.join(', ')}): the router's own permits for it come after this line. Add ${blocked.map((name) => `"permit icmp any any ${ND_KEYWORDS[name]}"`).join(', ')} before it.`;

// Every finding and note as plain text, a line each, for a change ticket or a review.
export function findingsText(parsed: Parsed, reports: ListReport[]): string {
	const out: string[] = [];
	parsed.lists.forEach((list, li) => {
		const discovery = new Map(reports[li].neighborDiscovery);
		list.entries.forEach((entry, i) => {
			const finding = reports[li].findings[i];
			const at = (word: string) => `${list.name}, seq ${entry.seq} (${word}): “${entry.text.trim()}”: `;
			if (finding.status !== 'ok') out.push(`${at((FINDING_WORD[finding.status] ?? finding.status).toLowerCase())}${explain(list, entry, finding)}`);
			for (const note of entry.notes) out.push(`${at('note')}${note.message}`);
			const blocked = discovery.get(i);
			if (blocked) out.push(`${at('warning')}${blocksDiscovery(blocked)}`);
		});
	});
	return out.length ? out.join('\n') : NO_FINDINGS;
}

// What the home page says when the text holds no access list or prefix-list, with the lines it expects.
export const NO_LIST =
	'No access list or prefix-list found. Start with a line such as “ip access-list extended NAME” or “ip prefix-list NAME seq 5 permit 192.0.2.0/24”, or paste a whole configuration.';

// The one sentence a screen reader hears when the home page's findings change: each finding when
// there are a few, a count by kind when there are more. `list` names the list when there are several.
export function findingStatus(found: { seq: number | string; status: string; list?: string }[], hasList: boolean): string {
	if (!hasList) return NO_LIST;
	if (!found.length) return NO_FINDINGS;
	const word = (status: string) => (FINDING_WORD[status] ?? status).toLowerCase();
	const one = (f: (typeof found)[number]) => `${f.list ? `${f.list} ` : ''}seq ${f.seq} ${word(f.status)}`;
	if (found.length <= 3) return `${found.length} finding${found.length === 1 ? '' : 's'}: ${found.map(one).join(', ')}.`;
	const counts = new Map<string, number>();
	for (const f of found) counts.set(f.status, (counts.get(f.status) ?? 0) + 1);
	const kinds = [...counts].map(([status, n]) => `${n} ${word(status)}`);
	return `${found.length} findings: ${kinds.join(', ')}. First: ${one(found[0])}.`;
}
