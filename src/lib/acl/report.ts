// What the ACL analyzer page asks its worker for, and what it gets back. Kept apart from the
// worker so the tests can call it directly.
import { type Finding, analyzeAcl, analyzePrefixList, blocksNeighborDiscovery, listText, removableLines } from './analyze';
import { type PlatformChoice, detectPlatform } from '../platform';
import { refusal } from '../vendor';
import { type Parsed, parseConfig } from './cisco';
import { countsText, plural, pluralCount } from '../format';
import { NO_FINDINGS } from './words';
import { type FlowResult, MAX_FLOWS, flowLines, testFlows } from './flows';
import { type AclComparison, type ListPairs, compareAcls, pairLists } from './compare';

export type AclRequest =
	| { kind: 'analyze'; text: string; platform: PlatformChoice }
	| { kind: 'clean'; text: string; platform: PlatformChoice; list: number }
	// `list`: the index of the access list among all lists of the paste.
	| { kind: 'flows'; text: string; platform: PlatformChoice; list: number; flows: string }
	| { kind: 'compare'; before: string; after: string; platform: PlatformChoice };

export interface ListReport {
	findings: Finding[];
	// Entry index and the neighbor discovery messages that line blocks (IPv6 ACLs).
	neighborDiscovery: [number, string[]][];
}

export type AclResult =
	| { kind: 'analyzed'; parsed: Parsed; reports: ListReport[] }
	| { kind: 'cleaned'; list: number; removed: number[]; text: string }
	| { kind: 'flows'; results: FlowResult[] }
	| { kind: 'compared'; comparisons: AclComparison[]; lists: Omit<ListPairs, 'pairs'> }
	// The paste is another platform's, and why it was not read.
	| { kind: 'refused'; message: string }
	| { kind: 'error'; message: string };

export function handle(request: AclRequest): AclResult {
	if (request.kind === 'compare') return compare(request);
	const refused = refusal(request.text, request.platform);
	if (refused) return { kind: 'refused', message: refused };
	const parsed = parseConfig(request.text, request.platform);
	if (request.kind === 'clean') {
		const list = parsed.lists[request.list];
		if (!list) return { kind: 'error', message: 'That list is no longer in the configuration.' };
		const removed = removableLines(list);
		return { kind: 'cleaned', list: request.list, removed, text: listText(list, removed) };
	}
	if (request.kind === 'flows') {
		const list = parsed.lists[request.list];
		if (list?.kind !== 'acl') return { kind: 'error', message: 'That access list is no longer in the configuration.' };
		const lines = flowLines(request.flows);
		if (lines.length > MAX_FLOWS) return { kind: 'error', message: `There are ${lines.length.toLocaleString('en')} flows. Test at most ${MAX_FLOWS.toLocaleString('en')} at a time.` };
		return { kind: 'flows', results: testFlows(list, lines) };
	}
	const reports = parsed.lists.map((list) =>
		list.kind === 'acl'
			? { findings: analyzeAcl(list), neighborDiscovery: [...blocksNeighborDiscovery(list)] }
			: { findings: analyzePrefixList(list), neighborDiscovery: [] },
	);
	return { kind: 'analyzed', parsed, reports };
}

// Both versions are read as one platform's, the one the two together look like.
function compare({ before, after, platform }: Extract<AclRequest, { kind: 'compare' }>): AclResult {
	const refused = refusal(before, platform, 'The current version') || refusal(after, platform, 'The new version');
	if (refused) return { kind: 'refused', message: refused };
	const read = platform === 'auto' ? detectPlatform(`${before}\n${after}`) : platform;
	const { pairs, ...lists } = pairLists(parseConfig(before, read).lists, parseConfig(after, read).lists);
	return { kind: 'compared', comparisons: pairs.map(([a, b]) => compareAcls(a, b)), lists };
}

// The same in a line, for beside the box: "1 list, 7 lines. Shadowed: 1, redundant: 1."
export function summaryText(parsed: Parsed, reports: ListReport[]): string {
	const { counts, clean } = summaryOf(parsed, reports);
	const [[, lists], [, lines], ...found] = counts;
	return `${plural(lists, 'list')}, ${pluralCount(lines, 'line')}. ${clean ? NO_FINDINGS : countsText(found)}`.trim();
}

// The counts above the results: lists and lines always, a finding only when there is one, and
// `clean` when no line has a finding and every line was analyzed (the page then says so in
// words, NO_FINDINGS, instead of a row of zeros). Warnings are notes, not findings.
export function summaryOf(parsed: Parsed, reports: ListReport[]): { counts: [string, number][]; clean: boolean } {
	const all = reports.flatMap((r, i) => r.findings.map((f, k) => ({ f, entry: parsed.lists[i].entries[k] })));
	const count = (...statuses: string[]) => all.filter(({ f }) => statuses.includes(f.status)).length;
	const lines = all.filter(({ entry }) => !('implicit' in entry && entry.implicit)).length;
	const warnings = all.reduce((n, { entry }) => n + entry.notes.length, 0) + reports.reduce((n, r) => n + r.neighborDiscovery.length, 0);
	const findings: [string, number][] = [
		['Shadowed', count('shadowed')],
		['Redundant', count('redundant')],
		['Unneeded', count('unneeded')],
		['Warnings', warnings],
		['Rejected by the router', count('rejected')],
		['Not analyzed', count('unknown')],
	];
	return {
		counts: [['Lists', parsed.lists.length], ['Lines', lines], ...findings.filter(([, n]) => n > 0)],
		clean: findings.every(([label, n]) => label === 'Warnings' || n === 0),
	};
}
