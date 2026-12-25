// Which class of a policy-map a packet falls into, and why. Every match line gives yes, no or
// "cannot tell" (unknown), with the reason; a class combines its lines as Kleene logic does, so a
// line that cannot tell still leaves the answer to the others where they settle it. The first
// class that surely matches takes the packet; earlier classes that cannot tell are named, as the
// ACL analyzer names lines that might match first. The readings are in cisco.ts's header.
import { type Packet, testPacket } from '../acl/analyze';
import type { Acl } from '../acl/cisco';
import { CLASS_DEFAULT, type ClassMap, type MatchLine, type PolicyMap, type QosConfig } from './cisco';

export type Truth = 'yes' | 'no' | 'unknown';

// Why a CoS line cannot tell when the packet's CoS is left out; the page offers to set it.
export const COS_NOT_GIVEN = 'The packet’s CoS is not given.';

export interface QosPacket extends Packet {
	// The 802.1Q priority, "untagged", or left out when not known.
	cos?: number | 'untagged';
}

export interface LineResult {
	line: MatchLine;
	truth: Truth;
	// Why, in a sentence: always for unknown, and where a no or yes needs saying.
	reason?: string;
	// For an access-group match: the ACL, and the line of it that matched.
	acl?: { list: Acl; entry: number | null };
	// For a class-map match: how the nested class came out.
	nested?: ClassResult;
}

export interface ClassResult {
	name: string;
	truth: Truth;
	lines: LineResult[];
	// Why the class as a whole cannot tell, when no line says it (missing, empty, loop).
	reason?: string;
	map?: ClassMap;
}

export interface Classification {
	policy: PolicyMap;
	// One per class tried, in order, up to and including the one that takes the packet.
	steps: ClassResult[];
	// The index in policy.classes of the class that takes the packet.
	decided: number;
	// Earlier classes that might take it instead.
	maybe: number[];
	// The child policy under the decided class, if there is one.
	child?: Classification;
	// Why the child policy was not classified (missing, loop).
	childProblem?: string;
}

const not = (t: Truth): Truth => (t === 'yes' ? 'no' : t === 'no' ? 'yes' : 'unknown');

export function combine(mode: 'any' | 'all', truths: Truth[]): Truth {
	if (mode === 'any') return truths.includes('yes') ? 'yes' : truths.every((t) => t === 'no') ? 'no' : 'unknown';
	return truths.includes('no') ? 'no' : truths.every((t) => t === 'yes') ? 'yes' : 'unknown';
}

// The ACLs a match line names, and why it is not modelled when it is not: missing (with a near
// miss in case named), or on IOS-XE a deny or log line, which is about that family's ACL only.
// Shared with the findings in sets.ts.
export function aclLookup(config: QosConfig, name: string, numbered: boolean): { lists: Acl[]; problem?: string; notModelled: Map<Acl, string> } {
	const notModelled = new Map<Acl, string>();
	const lists = config.acls.filter((a) => a.name === name && (!numbered || a.family === 4));
	if (!lists.length) {
		const caseOnly = config.acls.find((a) => a.name.toLowerCase() === name.toLowerCase());
		return {
			lists,
			notModelled,
			problem: caseOnly
				? `Access list “${name}” is not in the pasted configuration; “${caseOnly.name}” is, but names are case-sensitive.`
				: `Access list “${name}” is not in the pasted configuration. Paste it too.`,
		};
	}
	if (config.platform === 'ios') {
		for (const list of lists) {
			const explicit = list.entries.filter((e) => !e.implicit && !e.rejected);
			const deny = explicit.find((e) => e.action === 'deny');
			const logged = explicit.find((e) => e.logs);
			if (deny)
				notModelled.set(
					list,
					`Access list “${name}” has a deny line (“${deny.text}”), and Cisco’s IOS-XE documents differ on what a deny means in a QoS match: the Catalyst 9000 guide says it is not supported, the Catalyst 9400 16.6 guide that it skips to the next access list.`,
				);
			else if (logged) notModelled.set(list, `Access list “${name}” has a line with log (“${logged.text}”), which Cisco’s command reference says is not supported in match criteria.`);
		}
	}
	return { lists, notModelled };
}

// Why a class-map name a policy or a match line uses cannot be read: missing, a near miss in
// case, or a class-map of another type. undefined when it is there.
export function classMapProblem(config: QosConfig, name: string): string | undefined {
	if (name.toLowerCase() === CLASS_DEFAULT || config.classMaps.has(name)) return undefined;
	const other = config.otherClassMaps.get(name);
	if (other) return `Class-map “${name}” is a type ${other} class-map, not a type qos one.`;
	const caseOnly = [...config.classMaps.keys()].find((k) => k.toLowerCase() === name.toLowerCase());
	return caseOnly
		? `Class-map “${name}” is not in the pasted configuration; “${caseOnly}” is, but names are case-sensitive.`
		: `Class-map “${name}” is not in the pasted configuration. Paste it too.`;
}

// The ACL a match line names, of the packet's family: an IPv4 ACL never matches an IPv6 packet.
function aclLine(config: QosConfig, line: MatchLine, name: string, numbered: boolean, packet: QosPacket): LineResult {
	const { lists, problem, notModelled } = aclLookup(config, name, numbered);
	if (!lists.length) return { line, truth: 'unknown', reason: problem };
	const list = lists.find((a) => a.family === packet.family);
	if (!list) return { line, truth: 'no', reason: `“${name}” is an IPv${lists[0].family} access list, and this is an IPv${packet.family} packet.` };
	const reason = notModelled.get(list);
	if (reason) return { line, truth: 'unknown', acl: { list, entry: null }, reason };
	const ios = config.platform === 'ios';
	// NX-OS ignores permit and deny in a QoS match: every line counts as a match. On IOS-XE every
	// explicit line is a permit by now. Either way the question is whether any explicit line
	// matches, which first match over the lines, all read as permits, answers.
	// testPacket skips rejected lines itself, so the indexes stay those of the list.
	const asPermits: Acl = { ...list, entries: list.entries.map((e) => (e.implicit ? e : { ...e, action: 'permit' })) };
	const result = testPacket(asPermits, packet);
	const decider = asPermits.entries[result.decided];
	const entry = result.decided;
	const firstFound = result.conditional.length || result.unknown.length;
	if (!decider.implicit) {
		const yes: LineResult = { line, truth: 'yes', acl: { list, entry } };
		if (!ios && list.entries[entry].action === 'deny')
			yes.reason = 'It matches a deny line, which counts as a match: Cisco’s Nexus 9000 QoS guide says permit and deny are ignored in a QoS match.';
		return yes;
	}
	if (firstFound) {
		const which = [...result.conditional, ...result.unknown].sort((a, b) => a - b).map((i) => asPermits.entries[i]);
		return { line, truth: 'unknown', acl: { list, entry: null }, reason: `Whether it matches depends on ${which.map((e) => `“${e.text}”`).join(', ')}, which ${which.length === 1 ? 'is' : 'are'} not fully known for this packet.` };
	}
	if (decider.empty) return { line, truth: 'unknown', acl: { list, entry: null }, reason: `Access list “${name}” has no lines, and Cisco does not say what an empty list matches in a class-map.` };
	if (decider.action === 'permit')
		return {
			line,
			truth: 'unknown',
			acl: { list, entry: null },
			reason: `Only a line the router adds to every IPv6 access list matches (“${decider.text}”, for neighbor discovery), and Cisco does not say whether those lines count in a QoS match.`,
		};
	return { line, truth: 'no', acl: { list, entry: null } };
}

function matchLine(config: QosConfig, line: MatchLine, packet: QosPacket, stack: string[]): LineResult {
	const c = line.criterion;
	const result = ((): LineResult => {
		switch (c.kind) {
			case 'unknown':
				return { line, truth: 'unknown', reason: c.reason };
			case 'any':
				return { line, truth: 'yes' };
			case 'dscp':
			case 'precedence': {
				if (c.ipv4Only && packet.family === 6) return { line, truth: 'no', reason: `“match ip ${c.kind}” matches IPv4 packets only.` };
				if (c.kind === 'precedence' && packet.family === 6)
					return { line, truth: 'unknown', reason: 'Cisco’s documents do not say what precedence means for an IPv6 packet.' };
				if (packet.dscp === undefined) return { line, truth: 'unknown', reason: 'The packet’s DSCP is not given.' };
				const value = c.kind === 'dscp' ? packet.dscp : packet.dscp >> 3;
				return { line, truth: c.values.includes(value) ? 'yes' : 'no' };
			}
			case 'cos':
				if (packet.cos === undefined) return { line, truth: 'unknown', reason: COS_NOT_GIVEN };
				if (packet.cos === 'untagged') return { line, truth: 'unknown', reason: 'The frame is untagged, and Cisco’s documents do not say what an untagged frame matches in “match cos”.' };
				return { line, truth: c.values.includes(packet.cos) ? 'yes' : 'no' };
			case 'acl':
				return aclLine(config, line, c.name, c.numbered, packet);
			case 'class': {
				const nested = classifyClass(config, c.name, packet, stack);
				return { line, truth: nested.truth, nested, ...(nested.reason ? { reason: nested.reason } : {}) };
			}
		}
	})();
	return line.not ? { ...result, truth: not(result.truth) } : result;
}

// How one class-map comes out for a packet. `stack` holds the class-maps being evaluated, so one
// that contains itself is caught.
export function classifyClass(config: QosConfig, name: string, packet: QosPacket, stack: string[] = []): ClassResult {
	if (name.toLowerCase() === CLASS_DEFAULT) return { name, truth: 'yes', lines: [] };
	const map = config.classMaps.get(name);
	if (!map) return { name, truth: 'unknown', lines: [], reason: classMapProblem(config, name) };
	if (stack.includes(name)) return { name, truth: 'unknown', lines: [], map, reason: `Class-map “${name}” contains itself through “match class-map”.` };
	if (!map.matches.length) return { name, truth: 'unknown', lines: [], map, reason: `Class-map “${name}” has no match lines, and Cisco’s documents do not say what an empty class matches.` };
	const lines = map.matches.map((m) => matchLine(config, m, packet, [...stack, name]));
	return { name, truth: combine(map.mode, lines.map((l) => l.truth)), lines, map };
}

// The class of the policy-map that takes the packet, then its child policy's, if any.
export function classify(config: QosConfig, policyName: string, packet: QosPacket, parents: string[] = []): Classification {
	const policy = config.policyMaps.get(policyName);
	if (!policy) throw new Error(`No policy-map ${policyName}`);
	const steps: ClassResult[] = [];
	const maybe: number[] = [];
	let decided = policy.classes.length - 1;
	for (let i = 0; i < policy.classes.length; i++) {
		const step = classifyClass(config, policy.classes[i].name, packet);
		steps.push(step);
		if (step.truth === 'yes') {
			decided = i;
			break;
		}
		if (step.truth === 'unknown') maybe.push(i);
	}
	const result: Classification = { policy, steps, decided, maybe };
	const child = policy.classes[decided].child;
	if (child) {
		if ([...parents, policyName].includes(child)) result.childProblem = `Policy-map “${child}” contains itself through service-policy.`;
		else if (!config.policyMaps.has(child)) result.childProblem = `Policy-map “${child}” is not in the pasted configuration.`;
		else result.child = classify(config, child, packet, [...parents, policyName]);
	}
	return result;
}
