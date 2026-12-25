// Runs one BGP route through a route-map, as Cisco's documentation describes:
//
// - Sequences run in order. A sequence matches when every kind of match in it matches (AND);
//   several names or values of one kind, on one line or several, need only one to match (OR).
//   A sequence with no match lines matches every route.
// - The first matching sequence decides: deny drops the route, permit applies its set lines.
//   A route that matches no sequence is denied.
// - IOS-XE "continue": a matching permit sequence applies its set lines and goes on to the named
//   sequence, or the next one; if that one does not match, evaluation falls through to the next.
//   Additive sets (prepend, community additive) build up; others take the last value. A route
//   permitted on the way is not caught by the implicit deny at the end.
// - In one sequence "set comm-list delete" comes before "set community", whatever their order
//   (the command references of both platforms).
//
// Where the documentation does not settle a case (a list that does not exist, a match on an
// attribute an earlier sequence changed, an IPv4 match on an IPv6 route), the answer is null:
// "cannot tell", with the reason. A route is never reported permitted or denied on a guess.
import { emptyPrefixList, testRoute } from '../acl/analyze';
import { type Family, bitsOf } from '../acl/space';
import { formatAddress, parseAddress } from '../ip';
import { type MatchClause, type MatchKind, type Policy, type RouteMap, type Sequence, type SetClause, WELL_KNOWN_NAMES, parseCommunity, prefixListKey } from './cisco';

export type Origin = 'igp' | 'egp' | 'incomplete';

export interface Route {
	family: Family;
	network: bigint;
	length: number;
	// As Cisco shows it: "65001 65002 {64512,64513}", "(65010) 65001", or "" for a local route.
	asPath: string;
	// aa:nn, in the order received.
	communities: string[];
	localPref: number;
	med: number;
	weight: number;
	origin: Origin;
	tag: number;
	nextHop: { family: Family; value: bigint } | null;
	// The BGP neighbor's address, for "set ip next-hop peer-address".
	peer: { family: Family; value: bigint } | null;
}

export type Tri = boolean | null;

// --- Building a route from typed fields

export interface RouteInput {
	prefix: string;
	asPath?: string;
	communities?: string;
	localPref?: string;
	med?: string;
	weight?: string;
	origin?: string;
	tag?: string;
	nextHop?: string;
	peer?: string;
}

const SEGMENT = /^(\d+|\{\d+(,\d+)*\}|\(\d+( \d+)*\))$/;

export function normalizeAsPath(text: string): string | null {
	const tidy = text
		.trim()
		.replace(/\s+/g, ' ')
		.replace(/\{\s*([^}]*?)\s*\}/g, (_, inner: string) => `{${inner.split(/[\s,]+/).filter(Boolean).join(',')}}`)
		.replace(/\(\s*([^)]*?)\s*\)/g, (_, inner: string) => `(${inner.trim()})`);
	if (!tidy) return '';
	const segments = tidy.match(/\{[^}]*\}|\([^)]*\)|\S+/g) ?? [];
	for (const s of segments) {
		if (!SEGMENT.test(s) || (s.match(/\d+/g) ?? []).some((n) => Number(n) > 0xffffffff)) return null;
	}
	return segments.join(' ');
}

const readU32 = (text: string | undefined, fallback: number, max = 0xffffffff): number | null => {
	if (text === undefined || text.trim() === '') return fallback;
	return /^\d+$/.test(text.trim()) && Number(text) <= max ? Number(text) : null;
};

export function makeRoute(input: RouteInput): Route | string {
	const [addr, len] = input.prefix.trim().split('/');
	const address = parseAddress(addr ?? '');
	if (!address || !/^\d+$/.test(len ?? '') || Number(len) > bitsOf(address.family)) return `"${input.prefix}" is not an IPv4 or IPv6 prefix.`;
	const family = address.family;
	const length = Number(len);
	const bits = BigInt(bitsOf(family));
	const network = length === 0 ? 0n : (address.value >> (bits - BigInt(length))) << (bits - BigInt(length));

	const asPath = normalizeAsPath(input.asPath ?? '');
	if (asPath === null) return `"${input.asPath}" is not an AS path: use AS numbers separated by spaces, {a,b} for an AS_SET, (a b) for confederation segments.`;

	const communities: string[] = [];
	for (const word of (input.communities ?? '').split(/[\s,]+/).filter(Boolean)) {
		const c = parseCommunity(word);
		if (!c) return `"${word}" is not a community: use aa:nn, a decimal or hexadecimal number, or no-export, no-advertise, local-AS, gshut.`;
		if (!communities.includes(c)) communities.push(c);
	}

	const localPref = readU32(input.localPref, 100);
	const med = readU32(input.med, 0);
	const weight = readU32(input.weight, 0, 65535);
	const tag = readU32(input.tag, 0);
	if (localPref === null) return 'Local preference must be a number from 0 to 4294967295.';
	if (med === null) return 'MED must be a number from 0 to 4294967295.';
	if (weight === null) return 'Weight must be a number from 0 to 65535.';
	if (tag === null) return 'Tag must be a number from 0 to 4294967295.';
	const origin = (input.origin?.trim().toLowerCase() || 'igp') as Origin;
	if (!['igp', 'egp', 'incomplete'].includes(origin)) return 'Origin must be igp, egp or incomplete.';

	const readAddress = (text: string | undefined, label: string) => {
		if (!text?.trim()) return { value: null };
		const a = parseAddress(text.trim());
		return a ? { value: a } : { error: `"${text}" is not a valid ${label}.` };
	};
	const nextHop = readAddress(input.nextHop, 'next hop');
	if ('error' in nextHop) return nextHop.error!;
	const peer = readAddress(input.peer, 'neighbor address');
	if ('error' in peer) return peer.error!;

	return { family, network, length, asPath, communities, localPref, med, weight, origin, tag, nextHop: nextHop.value, peer: peer.value };
}

export const formatPrefix = (r: Pick<Route, 'family' | 'network' | 'length'>) => `${formatAddress(r.network, r.family)}/${r.length}`;
export const formatCommunity = (c: string) => WELL_KNOWN_NAMES[c] ?? c;

// --- Results

export interface MatchResult {
	line: number;
	text: string;
	result: Tri;
	reason: string;
}

export interface SetResult {
	line: number;
	text: string;
	// What changed, or why the change cannot be worked out (problem).
	change?: string;
	problem?: string;
}

export type SequenceStatus = 'matched' | 'no match' | 'cannot tell' | 'skipped' | 'not reached';

export interface SequenceTrace {
	seq: number;
	line: number;
	action: 'permit' | 'deny';
	status: SequenceStatus;
	matches: MatchResult[];
	sets: SetResult[];
	note?: string;
}

export interface Evaluation {
	// null: cannot tell.
	permitted: boolean | null;
	// The sequence that decided, or null for the implicit deny (or when it cannot be told).
	decidedBy: number | null;
	reason: string;
	trace: SequenceTrace[];
	before: Route;
	// The route as it leaves a permit; null when denied or unknown.
	after: Route | null;
	// Attributes whose new value cannot be worked out.
	unsure: string[];
}

// --- Matching

type Attribute = 'asPath' | 'communities' | 'localPref' | 'med' | 'tag' | 'nextHop';
const ATTRIBUTE_OF: Partial<Record<MatchKind, Attribute>> = {
	'as-path': 'asPath',
	community: 'communities',
	'local-preference': 'localPref',
	metric: 'med',
	tag: 'tag',
	'next-hop': 'nextHop',
};
const ATTRIBUTE_NAME: Record<Attribute, string> = {
	asPath: 'AS path',
	communities: 'communities',
	localPref: 'local preference',
	med: 'MED',
	tag: 'tag',
	nextHop: 'next hop',
};

interface Answer {
	result: Tri;
	reason: string;
}

function prefixListAnswer(policy: Policy, family: Family, name: string, network: bigint, length: number, what: string): Answer {
	const list = policy.prefixLists.get(prefixListKey(family, name));
	if (!list) {
		const why =
			policy.platform === 'nxos'
				? 'the NX-OS guide says "If no prefix list exists, all routes are permitted", but not whether that covers a match in a route-map.'
				: 'Cisco does not document what a match on a missing list does.';
		return { result: null, reason: `prefix-list ${name} is not defined; ${why}` };
	}
	if (emptyPrefixList(list)) return { result: null, reason: `prefix-list ${name} has no line the router accepts. An empty list permits every route on NX-OS, but Cisco does not say whether a match in a route-map does the same.` };
	const { decided, unknown } = testRoute(list, network, length);
	if (unknown.length) return { result: null, reason: `prefix-list ${name} has a line this tool cannot read before the line that decides (${list.entries[unknown[0]].text}).` };
	if (decided === null) return { result: false, reason: `${what} matches no line of prefix-list ${name} (implicit deny).` };
	const entry = list.entries[decided];
	return { result: entry.action === 'permit', reason: `${what}: prefix-list ${name} seq ${entry.seq} ${entry.action}s it.` };
}

function asPathAnswer(policy: Policy, name: string, route: Route): Answer {
	const list = policy.asPathLists.get(name);
	if (!list) return { result: null, reason: `AS-path list ${name} is not defined; Cisco does not document what a match on a missing list does.` };
	const shown = route.asPath === '' ? 'The empty AS path' : `AS path "${route.asPath}"`;
	for (const e of list.entries) {
		if (!e.regex) return { result: null, reason: `AS-path list ${name} has a line this tool cannot read: ${e.problem}` };
		if (e.regex.test(route.asPath)) return { result: e.action === 'permit', reason: `${shown}: "${e.text}" ${e.action}s it.` };
	}
	return { result: false, reason: `${shown} matches no line of AS-path list ${name} (implicit deny).` };
}

function communityAnswer(policy: Policy, name: string, route: Route, exact: boolean): Answer {
	const list = policy.communityLists.get(name);
	if (!list) return { result: null, reason: `Community list ${name} is not defined; Cisco does not document what a match on a missing list does.` };
	const has = new Set(route.communities);
	if (exact) {
		const bad = list.entries.find((e) => e.problem);
		if (bad) return { result: null, reason: `Community list ${name} has a line this tool cannot read: ${bad.problem}` };
		if (list.entries.length !== 1 || list.entries[0].action !== 'permit') {
			return { result: null, reason: `exact-match with a list of more than one line, or a deny line, is not modelled.` };
		}
		const want = list.entries[0].communities;
		if (!want.length) return { result: null, reason: 'exact-match with the internet community is not documented.' };
		const same = want.length === has.size && want.every((c) => has.has(c));
		return { result: same, reason: same ? `The route carries exactly the communities of ${name}.` : `exact-match: the route's communities are not exactly ${want.map(formatCommunity).join(' ')}.` };
	}
	for (const e of list.entries) {
		if (e.problem) return { result: null, reason: `Community list ${name} has a line this tool cannot read: ${e.problem}` };
		if (e.communities.every((c) => has.has(c))) return { result: e.action === 'permit', reason: `"${e.text}" ${e.action}s it: ${e.communities.length ? `the route carries ${e.communities.map(formatCommunity).join(' ')}` : 'every route is in the internet community'}.` };
	}
	return { result: false, reason: `The route's communities match no line of community list ${name} (implicit deny).` };
}

// One match line: true if any of its names or values matches.
function matchAnswer(policy: Policy, m: MatchClause, route: Route, changed: Set<Attribute>): Answer {
	if (m.problem) return { result: null, reason: m.problem };
	const attribute = ATTRIBUTE_OF[m.kind];
	if (attribute && changed.has(attribute)) {
		return { result: null, reason: `An earlier sequence changed the ${ATTRIBUTE_NAME[attribute]}; Cisco does not document whether a later match sees the old or the new value.` };
	}
	const any = (answers: Answer[]): Answer => answers.find((a) => a.result === true) ?? answers.find((a) => a.result === null) ?? { result: false, reason: answers.map((a) => a.reason).join(' ') };

	switch (m.kind) {
		case 'prefix':
			if (m.family !== route.family) return { result: null, reason: `An IPv${m.family} prefix-list match on an IPv${route.family} route: Cisco does not document the result and recommends separate sequences for each family.` };
			return any(m.names.map((n) => prefixListAnswer(policy, m.family!, n, route.network, route.length, formatPrefix(route))));
		case 'next-hop': {
			const hop = route.nextHop;
			if (!hop) return { result: null, reason: 'The route has no next hop to match.' };
			if (hop.family !== m.family) return { result: null, reason: `An IPv${m.family} next-hop match on an IPv${hop.family} next hop is not documented.` };
			return any(m.names.map((n) => prefixListAnswer(policy, hop.family, n, hop.value, bitsOf(hop.family), `Next hop ${formatAddress(hop.value, hop.family)}`)));
		}
		case 'as-path':
			return any(m.names.map((n) => asPathAnswer(policy, n, route)));
		case 'community':
			return any(m.names.map((n) => communityAnswer(policy, n, route, !!m.exact)));
		case 'local-preference':
		case 'metric':
		case 'tag': {
			const value = m.kind === 'local-preference' ? route.localPref : m.kind === 'metric' ? route.med : route.tag;
			const label = m.kind === 'local-preference' ? 'Local preference' : m.kind === 'metric' ? 'MED' : 'Tag';
			const hit = m.values.includes(value);
			return { result: hit, reason: `${label} is ${value}${hit ? '' : `, not ${m.values.join(' or ')}`}.` };
		}
		default:
			return { result: null, reason: m.problem ?? 'Not modelled.' };
	}
}

// AND across kinds, OR within a kind. A false kind settles it even if another is unknown.
function sequenceMatches(policy: Policy, s: Sequence, route: Route, changed: Set<Attribute>): { result: Tri; matches: MatchResult[] } {
	const matches: MatchResult[] = [];
	const groups = new Map<string, Tri[]>();
	s.matches.forEach((m, i) => {
		const answer = matchAnswer(policy, m, route, changed);
		matches.push({ line: m.line, text: m.text, result: answer.result, reason: answer.reason });
		const key = m.kind === 'unknown' ? `unknown ${i}` : `${m.kind} ${m.family ?? ''} ${m.exact ? 'exact' : ''}`;
		groups.set(key, [...(groups.get(key) ?? []), answer.result]);
	});
	const kinds = [...groups.values()].map((r): Tri => (r.includes(true) ? true : r.includes(null) ? null : false));
	const result: Tri = kinds.includes(false) ? false : kinds.includes(null) ? null : true;
	return { result, matches };
}

// --- Setting

const U32 = 0xffffffff;

// The attribute a set line is about, also when the line itself is not modelled.
const TOUCHED: [RegExp, Attribute][] = [
	[/^set\s+(community|comm-list)\b/i, 'communities'],
	[/^set\s+as-path\b/i, 'asPath'],
	[/^set\s+metric(\s|$)/i, 'med'],
	[/^set\s+local-preference\b/i, 'localPref'],
	[/^set\s+tag\b/i, 'tag'],
	[/^set\s+(ip|ipv6)\s+next-hop\b/i, 'nextHop'],
];

// Lines of one sequence that set the same thing, where it matters whether the second one replaces
// the first or adds to it.
const SAME_COMMAND: { name: string; attribute: string; of: (s: SetClause) => boolean; matters: (s: SetClause[]) => boolean }[] = [
	{ name: 'set community', attribute: 'communities', of: (s) => s.kind === 'community' || s.kind === 'community-none', matters: () => true },
	{ name: 'set as-path prepend', attribute: 'AS path', of: (s) => s.kind === 'prepend' || s.kind === 'prepend-last-as', matters: () => true },
	{ name: 'set metric', attribute: 'MED', of: (s) => s.kind === 'metric', matters: (all) => all.some((s) => s.kind === 'metric' && s.op !== '=') },
];

function applySets(policy: Policy, sets: SetClause[], route: Route, changed: Set<Attribute>, unsure: string[]): SetResult[] {
	const ordered = [...sets.filter((s) => s.kind === 'comm-list-delete'), ...sets.filter((s) => s.kind !== 'comm-list-delete')];
	const repeated = SAME_COMMAND.filter((c) => {
		const same = sets.filter(c.of);
		return same.length > 1 && c.matters(same);
	});
	return ordered.map((set) => {
		const command = repeated.find((c) => c.of(set));
		return applySet(policy, set, route, changed, unsure, command && { problem: `The sequence has more than one "${command.name}" line; Cisco does not document whether the second replaces the first or adds to it.`, attribute: command.attribute });
	});
}

function applySet(policy: Policy, set: SetClause, route: Route, changed: Set<Attribute>, unsure: string[], repeated?: { problem: string; attribute: string }): SetResult {
	const result: SetResult = { line: set.line, text: set.text };
	const touched = TOUCHED.find(([re]) => re.test(set.text))?.[1];
	const fail = (problem: string, attribute: string) => {
		result.problem = problem;
		// A later match on it cannot be told either.
		if (touched) changed.add(touched);
		if (!unsure.includes(attribute)) unsure.push(attribute);
		return result;
	};
	if (repeated) return fail(repeated.problem, repeated.attribute);
	switch (set.kind) {
		case 'local-preference':
			result.change = `Local preference ${route.localPref} → ${set.value}`;
			route.localPref = set.value;
			changed.add('localPref');
			return result;
		case 'weight':
			result.change = `Weight ${route.weight} → ${set.value}`;
			route.weight = set.value;
			return result;
		case 'tag':
			result.change = `Tag ${route.tag} → ${set.value}`;
			route.tag = set.value;
			changed.add('tag');
			return result;
		case 'metric': {
			if (set.op !== '=' && changed.has('med')) return fail('An earlier sequence set the MED; Cisco does not document whether this line counts from that value or replaces it.', 'MED');
			const value = set.op === '=' ? set.value : set.op === '+' ? route.med + set.value : route.med - set.value;
			if (value < 0 || value > U32) return fail(`The MED would go ${value < 0 ? 'below 0' : 'above 4294967295'}; what the router does then is not documented.`, 'MED');
			result.change = `MED ${route.med} → ${value}`;
			route.med = value;
			changed.add('med');
			return result;
		}
		case 'origin':
			result.change = `Origin ${route.origin} → ${set.value}`;
			route.origin = set.value;
			return result;
		case 'prepend': {
			const before = route.asPath;
			route.asPath = [set.asns.join(' '), before].filter(Boolean).join(' ');
			result.change = `AS path "${before}" → "${route.asPath}"`;
			changed.add('asPath');
			return result;
		}
		case 'prepend-last-as': {
			const first = route.asPath.split(' ')[0];
			if (!first || !/^\d+$/.test(first)) return fail('The AS path does not start with a plain AS number, so last-as has nothing documented to repeat.', 'AS path');
			const before = route.asPath;
			route.asPath = [...Array(set.count).fill(first), before].join(' ');
			result.change = `AS path "${before}" → "${route.asPath}"`;
			changed.add('asPath');
			return result;
		}
		case 'community': {
			const before = route.communities;
			route.communities = set.additive ? [...before, ...set.communities.filter((c) => !before.includes(c))] : [...set.communities];
			result.change = `Communities ${showCommunities(before)} → ${showCommunities(route.communities)}${set.additive ? '' : ' (replaced: no additive)'}`;
			changed.add('communities');
			return result;
		}
		case 'community-none':
			result.change = `Communities ${showCommunities(route.communities)} → none`;
			route.communities = [];
			changed.add('communities');
			return result;
		case 'comm-list-delete': {
			const list = policy.communityLists.get(set.name);
			if (!list) return fail(`Community list ${set.name} is not defined.`, 'communities');
			if (list.entries.some((e) => e.problem || e.communities.length !== 1)) {
				return fail(`Deleting with list ${set.name} is modelled only for standard lists with one community on each line.`, 'communities');
			}
			// Each community goes if the first line naming it is a permit.
			const before = route.communities;
			route.communities = before.filter((c) => list.entries.find((e) => e.communities[0] === c)?.action !== 'permit');
			result.change = `Communities ${showCommunities(before)} → ${showCommunities(route.communities)}`;
			changed.add('communities');
			return result;
		}
		case 'next-hop':
		case 'next-hop-peer':
		case 'next-hop-unchanged': {
			if (set.family !== route.family) return fail(`"${set.text}" on an IPv${route.family} route is not documented.`, 'next hop');
			if (set.kind === 'next-hop-unchanged') {
				result.change = 'Next hop left unchanged when advertised';
				return result;
			}
			const value = set.kind === 'next-hop' ? { family: set.family, value: set.value } : route.peer;
			if (!value) return fail('peer-address needs the neighbor address, which is not given.', 'next hop');
			const before = route.nextHop ? formatAddress(route.nextHop.value, route.nextHop.family) : 'none';
			route.nextHop = value;
			result.change = `Next hop ${before} → ${formatAddress(value.value, value.family)}${set.kind === 'next-hop-peer' ? ' (inbound; in an outbound route-map it is this router’s own address)' : ''}`;
			changed.add('nextHop');
			return result;
		}
		case 'unknown':
			return fail(set.problem, touched ? ATTRIBUTE_NAME[touched] : set.text);
	}
}

const showCommunities = (list: string[]) => (list.length ? list.map(formatCommunity).join(' ') : 'none');

// --- Evaluating

const copyRoute = (r: Route): Route => ({ ...r, communities: [...r.communities] });

export function evaluate(policy: Policy, map: RouteMap, input: Route): Evaluation {
	const before = copyRoute(input);
	const route = copyRoute(input);
	const changed = new Set<Attribute>();
	const unsure: string[] = [];
	const trace: SequenceTrace[] = map.sequences.map((s) => ({ seq: s.seq, line: s.line, action: s.action, status: 'not reached', matches: [], sets: [] }));
	let permittedBy: number | null = null;

	const finish = (permitted: boolean | null, decidedBy: number | null, reason: string): Evaluation => ({
		permitted,
		decidedBy,
		reason,
		trace,
		before,
		after: permitted ? route : null,
		unsure: permitted ? unsure : [],
	});

	if (map.unread.length) return finish(null, null, map.unread[0].reason);

	let i = 0;
	while (i < map.sequences.length) {
		const s = map.sequences[i];
		const t = trace[i];
		const { result, matches } = sequenceMatches(policy, s, route, changed);
		t.matches = matches;
		if (s.unread.length) {
			t.status = 'cannot tell';
			return finish(null, null, `Sequence ${s.seq}: ${s.unread[0].reason}`);
		}
		if (result === false) {
			t.status = 'no match';
			i++;
			continue;
		}
		if (result === null) {
			t.status = 'cannot tell';
			return finish(null, null, `Whether sequence ${s.seq} matches cannot be told: ${matches.find((m) => m.result === null)?.reason ?? ''}`);
		}
		t.status = 'matched';
		if (!s.matches.length) t.note = 'No match lines: matches every route.';
		if (s.action === 'deny') {
			if (s.continue) return finish(null, null, `Sequence ${s.seq}: ${s.problems.join(' ')}`);
			if (s.sets.length) t.note = 'Set lines in a deny sequence do nothing.';
			return finish(false, s.seq, `Sequence ${s.seq} is a deny${permittedBy !== null ? ', reached by continue' : ''}.`);
		}
		t.sets = applySets(policy, s.sets, route, changed, unsure);
		if (!s.continue) return finish(true, s.seq, `Sequence ${s.seq} permits the route.`);
		if (s.problems.length) {
			t.note = s.problems.join(' ');
			return finish(null, null, `Sequence ${s.seq}: ${s.problems.join(' ')}`);
		}
		permittedBy = s.seq;
		const target = s.continue.target;
		const next = target === undefined ? i + 1 : map.sequences.findIndex((x) => x.seq === target);
		t.note = `continue to sequence ${map.sequences[next].seq}.`;
		for (let k = i + 1; k < next; k++) trace[k].status = 'skipped';
		i = next;
	}
	if (permittedBy !== null) return finish(true, permittedBy, `Permitted by sequence ${permittedBy} through continue; no later sequence matched.`);
	return finish(false, null, 'No sequence matches: the implicit deny at the end drops the route.');
}
