// Checks on what a policy-map does: each one a sentence of a Cisco document, run only on the
// platform family that document covers. A finding means the document says the device refuses
// the configuration or does not support it; a note says how the document reads a line. Nothing
// here is about how traffic will behave on a link, which the paste cannot show.
//
// The documents, and the readings taken from them:
//
//   IOS-XE routers (ISR, ASR):
//   - QoS Scheduling, Quality of Service Configuration Guide, Cisco IOS XE 17.x:
//     "You cannot use minimum bandwidth guarantees (as set by the bandwidth command) in
//     conjunction with unconstrained priority queues": a policy with "bandwidth" (kb/s or
//     percent) and a priority queue with neither a rate nor a policer. "bandwidth remaining
//     ratio" takes 1 to 1000. Unassigned "bandwidth remaining percent" is shared equally among
//     class-default and the queues without one (a note). A priority queue with a rate and no
//     policer is policed "only if congestion exists" (a note).
//   - Low Latency Queueing with Priority Percentage Support, QoS: Congestion Management
//     Configuration Guide, Cisco IOS XE 17: "The bandwidth units within the same policy map must
//     be identical" (kb/s and percent; "priority" may differ); priority percent and bandwidth
//     percent together "cannot exceed 99 percent" by default (bandwidth percent alone may come to
//     100, as in the Ethernet QoS guide's example); bandwidth remaining percent
//     "cannot exceed 100 percent".
//   - QoS Hierarchical Scheduling, Cisco IOS XE 17.x: three levels at most ("the maximum number of
//     layers we support"); "The Minimum Bandwidth parameter is only supported in leaf schedules",
//     so "bandwidth" (kb/s or percent) is not for a class whose child policy queues. What a
//     child's percentages are a share of is not said, so no rate is worked out from them.
//
//   Catalyst 9300 (Quality of Service Configuration Guide, Cisco IOS XE Cupertino 17.9.x,
//   Catalyst 9300 Switches); only rules read word for word there, and not widened to other
//   models: "You can configure a priority only with a level" (1 or 2); "Multiple priorities with
//   the same priority levels without kbps/percent are allowed in a policy map only if all of
//   them are configured with police"; "You cannot mix bandwidth types on a policy map" (its
//   example is percent with kb/s, so only those two are compared); bandwidth percent "cannot
//   exceed 100 percent"; "You cannot configure both priority and set for a policy map"; "only one
//   set command is supported per class"; "A maximum of 8 queuing classes are supported";
//   "Queuing actions are supported only on DSCP, CoS, QoS-group, IP precedence, and EXP based
//   classification" (a queuing class matching by access-group); "The conform action must be
//   transmit"; "Single-rate three-color policing is not supported"; "No more than two levels are
//   supported in a QoS hierarchy"; "Policing in both the parent and child is not supported",
//   and the same for marking; queuing in a child only under a port shaper, whose parent has only
//   class-default and only shaping; "Class-maps with empty actions are not supported"; QoS-group
//   marking "is only supported in policies that are enabled on the input interfaces".
//
//   NX-OS (Cisco Nexus 9000 Series NX-OS Quality of Service Configuration Guide, Release 10.4(x),
//   "Configuring Marking" and "Configuring Policing"): "The set qos-group command can only be
//   used in ingress policies", and the policer's set-qos-transmit "can be used only in input
//   policies"; "A 1-rate 2-color policer with the violate markdown action is not supported". The
//   guide gives the QoS group range as 0 to 3 in one place and up to 126 in another, so it is not
//   checked; Nexus 9200 limits are not checked, as the model is not in the paste.
//
// Rules about input and output run only for policies attached to an interface in the paste
// (directly, or under a parent that is).
import type { Platform } from '../platform';
import { type Action, type PolicyAction, QUEUING, polices } from './actions';
import { CLASS_DEFAULT, type PolicyClass, type PolicyMap, type QosConfig } from './cisco';

export type Hardware = 'router' | 'catalyst9300';

// What the page's Device field may say: a family whose document the checks follow, or another
// Catalyst, whose documents this tool does not follow.
export type HardwareChoice = Hardware | 'other';

export type SourceId = 'scheduling' | 'llq' | 'hierarchy' | 'c9300' | 'nx-marking' | 'nx-policing';

export const SOURCES: Record<SourceId, string> = {
	scheduling: 'Cisco’s QoS Scheduling guide, IOS XE 17.x',
	llq: 'Cisco’s Low Latency Queueing with Priority Percentage Support guide, IOS XE 17',
	hierarchy: 'Cisco’s QoS Hierarchical Scheduling guide, IOS XE 17.x',
	c9300: 'Cisco’s Catalyst 9300 QoS guide, IOS XE 17.9.x',
	'nx-marking': 'Cisco’s Nexus 9000 QoS guide 10.4(x), “Configuring Marking”',
	'nx-policing': 'Cisco’s Nexus 9000 QoS guide 10.4(x), “Configuring Policing”',
};

export interface Check {
	kind: 'finding' | 'note';
	policy: string;
	// The class, when the check is about one.
	className?: string;
	line: number;
	text: string;
	message: string;
	source: SourceId;
}

export interface CheckReport {
	checks: Check[];
	// Action lines not read, with the reason.
	unread: { policy: string; className: string; line: number; text: string; reason: string }[];
	// Interfaces naming a policy-map the paste does not hold.
	missing: { line: number; text: string; policy: string }[];
	// Why the platform family's checks did not run, when they did not.
	notChecked?: string;
}

export const CHOOSE_HARDWARE = 'The lines under each class were not checked: choose the device above, as routers and Catalyst switches follow different Cisco documents for priority, bandwidth, shaping and policing.';

export const OTHER_CATALYST = 'The lines under each class were not checked: the tool follows only the Catalyst 9300’s QoS guide among the Catalyst switches, and the others’ documents differ.';

const acts = (cls: PolicyClass) => cls.actions.map((a) => a.action);
const ofKind = <K extends Action['kind']>(cls: PolicyClass, kind: K) =>
	cls.actions.filter((a): a is PolicyAction & { action: Extract<Action, { kind: K }> } => a.action.kind === kind);
const queues = (cls: PolicyClass) => acts(cls).some((a) => QUEUING.has(a.kind));
const policyQueues = (p: PolicyMap) => p.classes.some(queues);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

// The child policy under a class, when it is in the paste (loops are named by the analysis).
function childOf(config: QosConfig, cls: PolicyClass, seen: string[]): PolicyMap | undefined {
	if (!cls.child || seen.includes(cls.child)) return undefined;
	return config.policyMaps.get(cls.child);
}

// How many levels a policy has, itself included.
function depth(config: QosConfig, policy: PolicyMap, seen: string[] = []): number {
	let most = 0;
	for (const cls of policy.classes) {
		const child = childOf(config, cls, [...seen, policy.name]);
		if (child) most = Math.max(most, depth(config, child, [...seen, policy.name]));
	}
	return 1 + most;
}

// The directions each policy runs in: where it is attached, and where its parents are.
function directions(config: QosConfig): Map<string, Set<'input' | 'output'>> {
	const out = new Map<string, Set<'input' | 'output'>>();
	const visit = (name: string, dir: 'input' | 'output', seen: string[]) => {
		const policy = config.policyMaps.get(name);
		if (!policy || seen.includes(name)) return;
		if (!out.has(name)) out.set(name, new Set());
		out.get(name)!.add(dir);
		for (const cls of policy.classes) if (cls.child) visit(cls.child, dir, [...seen, name]);
	};
	for (const a of config.attachments) visit(a.policy, a.direction, []);
	return out;
}

// Whether a class-map matches by access-group, directly or through a nested class-map.
function usesAcl(config: QosConfig, name: string, seen: string[] = []): boolean {
	const map = config.classMaps.get(name);
	if (!map || seen.includes(name)) return false;
	return map.matches.some((m) => m.criterion.kind === 'acl' || (m.criterion.kind === 'class' && usesAcl(config, m.criterion.name, [...seen, name])));
}

function routerChecks(config: QosConfig, policy: PolicyMap, add: (c: Omit<Check, 'policy'>) => void) {
	const bw = policy.classes.flatMap((cls) => ofKind(cls, 'bandwidth').map((a) => ({ cls, a })));
	const minimum = bw.filter(({ a }) => a.action.form === 'kbps' || a.action.form === 'percent');
	// Units: kb/s and percent.
	const firstForm = minimum[0]?.a.action.form;
	const mixed = minimum.find(({ a }) => a.action.form !== firstForm);
	if (mixed)
		add({ kind: 'finding', className: mixed.cls.name, line: mixed.a.line, text: mixed.a.text, source: 'llq', message: `It gives bandwidth in ${mixed.a.action.form === 'kbps' ? 'kb/s' : 'percent'} where an earlier class gives it in ${firstForm === 'kbps' ? 'kb/s' : 'percent'}: “The bandwidth units within the same policy map must be identical.”` });
	// The 99 percent, which the guide gives for the two commands used together; the guide for
	// Ethernet policies has an example whose bandwidth percent alone comes to 100.
	const priorityPercents = policy.classes.flatMap((cls) => ofKind(cls, 'priority').flatMap((a) => (a.action.rate?.unit === 'percent' ? [a.action.rate.value] : [])));
	const bandwidthPercents = minimum.filter(({ a }) => a.action.form === 'percent').map(({ a }) => a.action.value);
	const total = sum([...priorityPercents, ...bandwidthPercents]);
	if (total > (priorityPercents.length && bandwidthPercents.length ? 99 : 100))
		add({
			kind: 'finding',
			line: policy.line,
			text: `policy-map ${policy.name}`,
			source: 'llq',
			message: priorityPercents.length
				? `Its priority percent and bandwidth percent come to ${total} percent; by default together they “cannot exceed 99 percent”, the last 1 percent being kept for unclassified and routing traffic.`
				: `Its bandwidth percent comes to ${total} percent, more than the whole link.`,
		});
	const remaining = bw.filter(({ a }) => a.action.form === 'remaining percent');
	const remainingSum = sum(remaining.map(({ a }) => a.action.value));
	if (remainingSum > 100)
		add({ kind: 'finding', line: policy.line, text: `policy-map ${policy.name}`, source: 'llq', message: `Its bandwidth remaining percent comes to ${remainingSum} percent, and the sum “cannot exceed 100 percent”.` });
	else if (remaining.length && remainingSum < 100) {
		const without = policy.classes.filter((cls) => !ofKind(cls, 'bandwidth').some((a) => a.action.form === 'remaining percent') && !ofKind(cls, 'priority').length);
		if (without.length)
			add({ kind: 'note', line: policy.line, text: `policy-map ${policy.name}`, source: 'scheduling', message: `Its bandwidth remaining percent comes to ${remainingSum} percent; the other ${100 - remainingSum} percent is shared equally among ${without.map((c) => `“${c.name}”`).join(', ')}.` });
	}
	for (const { cls, a } of bw)
		if (a.action.form === 'remaining ratio' && (a.action.value < 1 || a.action.value > 1000))
			add({ kind: 'finding', className: cls.name, line: a.line, text: a.text, source: 'scheduling', message: 'A bandwidth remaining ratio takes 1 to 1000.' });
	// Unconstrained priority with minimum bandwidth.
	const unconstrained = policy.classes.find((cls) => ofKind(cls, 'priority').some((a) => !a.action.rate) && !polices(cls.actions));
	if (unconstrained && minimum.length) {
		const p = ofKind(unconstrained, 'priority')[0];
		add({ kind: 'finding', className: unconstrained.name, line: p.line, text: p.text, source: 'scheduling', message: `This priority queue has no rate and no policer, and the policy gives minimum bandwidth (“${minimum[0].a.text}”): Cisco says “You cannot use minimum bandwidth guarantees … in conjunction with unconstrained priority queues”, and that IOS rejects it.` });
	}
	for (const cls of policy.classes) {
		// Conditional policing.
		for (const p of ofKind(cls, 'priority'))
			if (p.action.rate && !polices(cls.actions))
				add({ kind: 'note', className: cls.name, line: p.line, text: p.text, source: 'scheduling', message: 'A priority queue with a rate and no police line is held to that rate only while the parent policy or the interface is congested: Cisco calls it a conditional policer.' });
		// Minimum bandwidth in a class whose child policy queues.
		const child = childOf(config, cls, [policy.name]);
		if (child && policyQueues(child))
			for (const a of ofKind(cls, 'bandwidth'))
				if (a.action.form === 'kbps' || a.action.form === 'percent')
					add({ kind: 'finding', className: cls.name, line: a.line, text: a.text, source: 'hierarchy', message: `Its child policy “${child.name}” has queues, so this class is not a leaf, and “The Minimum Bandwidth parameter is only supported in leaf schedules”; a parent class divides bandwidth with “bandwidth remaining”.` });
	}
}

function catalystChecks(config: QosConfig, policy: PolicyMap, dirs: Set<'input' | 'output'> | undefined, add: (c: Omit<Check, 'policy'>) => void) {
	const levels = new Map<number, PolicyClass[]>();
	let anySet = false;
	let anyPriority: PolicyAction | undefined;
	let queuing = 0;
	for (const cls of policy.classes) {
		for (const p of ofKind(cls, 'priority')) {
			anyPriority ??= p;
			if (p.action.level === undefined)
				add({ kind: 'finding', className: cls.name, line: p.line, text: p.text, source: 'c9300', message: '“You can configure a priority only with a level”: priority level 1 or 2.' });
			else if (p.action.level !== 1 && p.action.level !== 2)
				add({ kind: 'finding', className: cls.name, line: p.line, text: p.text, source: 'c9300', message: 'The priority level is 1 or 2.' });
			else if (!p.action.rate) levels.set(p.action.level, [...(levels.get(p.action.level) ?? []), cls]);
		}
		const sets = ofKind(cls, 'set');
		if (sets.length) anySet = true;
		if (sets.length > 1)
			add({ kind: 'finding', className: cls.name, line: sets[1].line, text: sets[1].text, source: 'c9300', message: 'The class has more than one set line, and “only one set command is supported per class”.' });
		if (queues(cls)) {
			queuing++;
			if (cls.name !== CLASS_DEFAULT && usesAcl(config, cls.name)) {
				const q = cls.actions.find((a) => QUEUING.has(a.action.kind))!;
				add({ kind: 'finding', className: cls.name, line: q.line, text: q.text, source: 'c9300', message: `Class-map “${cls.name}” matches by access-group, and “Queuing actions are supported only on DSCP, CoS, QoS-group, IP precedence, and EXP based classification”.` });
			}
		}
		for (const p of ofKind(cls, 'police')) {
			const action = p.action;
			if (action.conform && action.conform.toLowerCase() !== 'transmit')
				add({ kind: 'finding', className: cls.name, line: p.line, text: p.text, source: 'c9300', message: `Its conform action is “${action.conform}”, and “The conform action must be transmit”.` });
			if (!action.pir && action.violate)
				add({ kind: 'finding', className: cls.name, line: p.line, text: p.text, source: 'c9300', message: 'It has a violate action with one rate, which makes a single-rate three-color policer, and “Single-rate three-color policing is not supported”.' });
		}
		if (cls.name !== CLASS_DEFAULT && !cls.actions.length && !cls.child)
			add({ kind: 'finding', className: cls.name, line: cls.line, text: `class ${cls.name}`, source: 'c9300', message: '“Class-maps with empty actions are not supported.”' });
		if (dirs?.has('output'))
			for (const s of ofKind(cls, 'set'))
				if (s.action.field === 'qos-group')
					add({ kind: 'finding', className: cls.name, line: s.line, text: s.text, source: 'c9300', message: 'The policy runs on output, and QoS-group marking “is only supported in policies that are enabled on the input interfaces”.' });
		// Parent and child.
		const child = childOf(config, cls, [policy.name]);
		if (child) {
			const childHas = (kind: Action['kind']) => child.classes.some((c) => acts(c).some((a) => a.kind === kind));
			const ownPolice = ofKind(cls, 'police')[0];
			if (ownPolice && childHas('police'))
				add({ kind: 'finding', className: cls.name, line: ownPolice.line, text: ownPolice.text, source: 'c9300', message: `Its child policy “${child.name}” polices too, and “Policing in both the parent and child is not supported”.` });
			const ownSet = ofKind(cls, 'set')[0];
			if (ownSet && childHas('set'))
				add({ kind: 'finding', className: cls.name, line: ownSet.line, text: ownSet.text, source: 'c9300', message: `Its child policy “${child.name}” marks too, and “Marking in both the parent and child is not supported”.` });
			if (policyQueues(child)) {
				const portShaper = cls.name === CLASS_DEFAULT && policy.classes.length === 1 && cls.actions.length > 0 && acts(cls).every((a) => a.kind === 'shape');
				if (!portShaper)
					add({ kind: 'finding', className: cls.name, line: cls.line || policy.line, text: cls.line ? `class ${cls.name}` : `policy-map ${policy.name}`, source: 'c9300', message: `Its child policy “${child.name}” queues, which the guide allows only under a port shaper: “The port shaper uses the class default and the only action permitted in the parent is shaping.”` });
			}
		}
	}
	for (const [level, classes] of levels)
		if (classes.length > 1 && classes.some((c) => !polices(c.actions))) {
			const p = ofKind(classes[1], 'priority')[0];
			add({ kind: 'finding', className: classes[1].name, line: p.line, text: p.text, source: 'c9300', message: `More than one class has priority level ${level}, and that is allowed “only if all of them are configured with police”.` });
		}
	if (anyPriority && anySet)
		add({ kind: 'finding', line: policy.line, text: `policy-map ${policy.name}`, source: 'c9300', message: '“You cannot configure both priority and set for a policy map.”' });
	const minimum = policy.classes.flatMap((cls) => ofKind(cls, 'bandwidth').filter((a) => a.action.form === 'kbps' || a.action.form === 'percent').map((a) => ({ cls, a })));
	const mixed = minimum.find(({ a }) => a.action.form !== minimum[0].a.action.form);
	if (mixed)
		add({ kind: 'finding', className: mixed.cls.name, line: mixed.a.line, text: mixed.a.text, source: 'c9300', message: 'It gives bandwidth in another unit than an earlier class, and “You cannot mix bandwidth types on a policy map”.' });
	const percent = sum(minimum.filter(({ a }) => a.action.form === 'percent').map(({ a }) => a.action.value));
	if (percent > 100)
		add({ kind: 'finding', line: policy.line, text: `policy-map ${policy.name}`, source: 'c9300', message: `Its bandwidth percent comes to ${percent} percent, and the total “cannot exceed 100 percent”.` });
	if (queuing > 8)
		add({ kind: 'finding', line: policy.line, text: `policy-map ${policy.name}`, source: 'c9300', message: `It has ${queuing} classes that queue, and “A maximum of 8 queuing classes are supported”.` });
}

function nxosChecks(policy: PolicyMap, dirs: Set<'input' | 'output'> | undefined, add: (c: Omit<Check, 'policy'>) => void) {
	for (const cls of policy.classes) {
		if (dirs?.has('output')) {
			for (const s of ofKind(cls, 'set'))
				if (s.action.field === 'qos-group')
					add({ kind: 'finding', className: cls.name, line: s.line, text: s.text, source: 'nx-marking', message: 'The policy runs on output, and “The set qos-group command can only be used in ingress policies.”' });
			for (const p of ofKind(cls, 'police'))
				if ([p.action.conform, p.action.exceed, p.action.violate].some((a) => a?.toLowerCase().startsWith('set-qos-transmit')))
					add({ kind: 'finding', className: cls.name, line: p.line, text: p.text, source: 'nx-policing', message: 'The policy runs on output, and set-qos-transmit “can be used only in input policies”.' });
		}
		for (const p of ofKind(cls, 'police'))
			if (!p.action.pir && p.action.violate && /^set/i.test(p.action.violate))
				add({ kind: 'finding', className: cls.name, line: p.line, text: p.text, source: 'nx-policing', message: 'It is a one-rate policer that marks down on violate, and “A 1-rate 2-color policer with the violate markdown action is not supported.”' });
	}
}

export function checkPolicies(config: QosConfig, choice: HardwareChoice | null): CheckReport {
	const hardware = choice === 'other' ? null : choice;
	const report: CheckReport = { checks: [], unread: [], missing: [] };
	const platform: Platform = config.platform;
	const dirs = directions(config);
	for (const a of config.attachments) if (!config.policyMaps.has(a.policy)) report.missing.push({ line: a.line, text: a.text, policy: a.policy });
	const parents = new Set<string>();
	for (const policy of config.policyMaps.values()) for (const cls of policy.classes) if (cls.child) parents.add(cls.child);
	if (platform === 'ios' && !hardware) report.notChecked = choice === 'other' ? OTHER_CATALYST : CHOOSE_HARDWARE;
	for (const policy of config.policyMaps.values()) {
		const add = (c: Omit<Check, 'policy'>) => report.checks.push({ policy: policy.name, ...c });
		for (const cls of policy.classes)
			for (const a of cls.actions) if (a.action.kind === 'unread') report.unread.push({ policy: policy.name, className: cls.name, line: a.line, text: a.text, reason: a.action.reason });
		if (platform === 'nxos') nxosChecks(policy, dirs.get(policy.name), add);
		else if (hardware === 'router') routerChecks(config, policy, add);
		else if (hardware === 'catalyst9300') catalystChecks(config, policy, dirs.get(policy.name), add);
		// Levels, counted from the top of each hierarchy.
		if (platform === 'ios' && hardware && !parents.has(policy.name)) {
			const levels = depth(config, policy);
			const most = hardware === 'router' ? 3 : 2;
			if (levels > most)
				add({ kind: 'finding', line: policy.line, text: `policy-map ${policy.name}`, source: hardware === 'router' ? 'hierarchy' : 'c9300', message: hardware === 'router' ? `With its child policies it has ${levels} levels, and three is “the maximum number of layers we support”.` : `With its child policies it has ${levels} levels, and “No more than two levels are supported in a QoS hierarchy”.` });
		}
	}
	report.checks.sort((a, b) => a.line - b.line);
	return report;
}
