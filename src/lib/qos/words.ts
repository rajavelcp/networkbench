// What the QoS policy analyzer page says about each finding and each packet it classifies, kept
// here so the tests can pin it. Curly quotes throughout, as on the other tool pages.
import type { PolicyAction, Rate, SetField } from './actions';
import type { ChildFinding, ClassFinding, QosAnalysis } from './analyze';
import { type CheckReport, type HardwareChoice, SOURCES } from './checks';
import type { QosConfig } from './cisco';
import { COS_NOT_GIVEN, type ClassResult, type Classification, type LineResult } from './classify';

// “A”, “A” and “B”, “A”, “B” and “C”.
export function names(list: string[]): string {
	const quoted = list.map((n) => `“${n}”`);
	return quoted.length < 2 ? (quoted[0] ?? '') : `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}`;
}

export const NO_FINDINGS = 'Every class can match, no match line is needless, and every name used is in the paste.';

export const LINE_CHANGES_NOTHING = 'its class-map matches the same packets without it.';

// The sentence beside a policy's class, after its badge, or '' when there is nothing to say.
export function classSentence(f: ClassFinding, classNames: string[]): string {
	switch (f.status) {
		case 'covered': {
			const by = f.by.map((i) => classNames[i]);
			return `${names(by)} ${by.length === 1 ? 'takes' : 'take'} all of its traffic first.`;
		}
		case 'empty':
			if (!f.conflict) return 'No packet meets its class-map.';
			return f.conflict.length === 1
				? `“${f.conflict[0].text}” matches no packet.`
				: `“${f.conflict[0].text}” and “${f.conflict[1].text}” never hold together.`;
		case 'too complex':
			return 'Its overlaps with the other classes are too many to work out exactly, so nothing is said about it.';
		default:
			return '';
	}
}

// On a child policy's class: under which parent class it never sees a packet.
export function childSentence(c: ChildFinding, config: QosConfig): string {
	const parentClass = config.policyMaps.get(c.parent)!.classes[c.parentClass].name;
	const child = config.policyMaps.get(c.child)!;
	const by = c.by.map((i) => child.classes[i].name);
	const reason = by.length ? `: ${names(by)} ${by.length === 1 ? 'takes' : 'take'} all that reaches it` : ': no packet in that class matches it';
	return `Under class “${parentClass}” of “${c.parent}”, it never sees a packet${reason}.`;
}

// An interface's service-policy naming a policy-map the paste does not hold.
export function missingPolicy(name: string): string {
	return `Policy-map “${name}” is not in the pasted configuration. Paste it too.`;
}

// The badge on a check that fails: the document says the device refuses it or does not support it.
export const CHECK_FAILS = 'Not supported';

// What the checks followed, for the line said when nothing is found; null when they did not run.
export function checkedAgainst(platform: QosConfig['platform'], hardware: HardwareChoice | null): string | null {
	if (platform === 'nxos') return 'Cisco’s Nexus 9000 QoS guide';
	if (hardware === 'router') return 'Cisco’s IOS XE 17 QoS guides for routers';
	if (hardware === 'catalyst9300') return 'Cisco’s Catalyst 9300 QoS guide';
	return null;
}

// What the counts are about, in one line: inventory is not a finding.
export function inventory(config: QosConfig): string {
	const policies = config.policyMaps.size;
	const classes = [...config.policyMaps.values()].reduce((n, p) => n + p.classes.length, 0);
	return `${policies} ${policies === 1 ? 'policy-map' : 'policy-maps'} with ${classes} ${classes === 1 ? 'class' : 'classes'}`;
}

export type CountKey = 'covered' | 'empty' | 'lines' | 'children' | 'unsupported' | 'unread' | 'problems' | 'complex';

export interface Summary {
	// Findings only, each named shortly, and only when there is one.
	counts: { key: CountKey; label: string; n: number }[];
	clean: boolean;
	// The checks on the lines under each class did not run (no device chosen, or another Catalyst).
	checksNotRun: boolean;
}

// The counts above the results, a finding only when there is one, and `clean` when there is none.
// With the checks, those that fail, lines not read and interfaces naming a missing policy count too.
export function summaryOf(analysis: QosAnalysis, checks?: CheckReport): Summary {
	const all = [...analysis.policies.values()].flat();
	const count = (status: ClassFinding['status']) => all.filter((f) => f.status === status).length;
	const counts: Summary['counts'] = [
		{ key: 'covered', label: 'Never matches', n: count('covered') },
		{ key: 'empty', label: 'Matches nothing', n: count('empty') },
		{ key: 'lines', label: 'Changes nothing', n: analysis.lines.length },
		{ key: 'children', label: 'Out of reach', n: analysis.children.length },
		{ key: 'unsupported', label: 'Not supported', n: checks ? checks.checks.filter((c) => c.kind === 'finding').length : 0 },
		{ key: 'unread', label: 'Not read', n: checks ? checks.unread.length : 0 },
		{ key: 'problems', label: 'Problems', n: analysis.problems.length + (checks ? checks.missing.length : 0) },
		{ key: 'complex', label: 'Not analyzed', n: count('too complex') },
	];
	return { counts: counts.filter((c) => c.n > 0), clean: counts.every((c) => c.n === 0), checksNotRun: !!checks?.notChecked };
}

// Why a class could not tell: its own reason, or the first line's that could not.
export function firstReason(step: ClassResult): string {
	if (step.reason) return step.reason;
	for (const line of step.lines) {
		if (line.truth !== 'unknown') continue;
		if (line.reason) return line.reason;
		if (line.nested) return firstReason(line.nested);
	}
	return 'One of its lines cannot be read for this packet.';
}

// The line that put the packet in the class, in words.
function matchedBy(line: LineResult): string {
	let text = `“${line.line.text}”`;
	if (line.acl && line.acl.entry !== null) text += ` (access list “${line.acl.list.name}”, “${line.acl.list.entries[line.acl.entry].text}”)`;
	return text;
}

// A rate in words: "100 Mb/s", "2.5 Gb/s", "10 percent".
export function rateWords(rate: Rate): string {
	if (rate.unit === 'percent') return `${rate.value} percent`;
	for (const [size, unit] of [[1e9, 'Gb/s'], [1e6, 'Mb/s'], [1e3, 'kb/s']] as const)
		if (rate.value >= size) return `${Number((rate.value / size).toFixed(3))} ${unit}`;
	return `${rate.value} b/s`;
}

const SET_NAMES: Record<SetField, string> = { dscp: 'DSCP', precedence: 'precedence', cos: 'CoS', 'qos-group': 'QoS group', 'discard-class': 'discard class' };

// What one action line does, in words, as written: nothing the line does not say is added.
export function actionWords(a: PolicyAction): string {
	const action = a.action;
	switch (action.kind) {
		case 'priority':
			return ['Priority queue', action.level !== undefined ? `level ${action.level}` : '', action.rate ? rateWords(action.rate) : ''].filter(Boolean).join(', ');
		case 'bandwidth':
			if (action.form === 'kbps') return `Bandwidth ${rateWords({ unit: 'bps', value: action.value * 1000 })}`;
			if (action.form === 'percent') return `Bandwidth ${action.value} percent`;
			if (action.form === 'remaining percent') return `Bandwidth remaining ${action.value} percent`;
			return `Bandwidth remaining ratio ${action.value}`;
		case 'shape':
			return `Shaped to ${rateWords(action.rate)}`;
		case 'police': {
			let text = `Policed at ${rateWords(action.cir!)}`;
			if (action.pir) text += `, peak ${rateWords(action.pir)}`;
			const cases = (['conform', 'exceed', 'violate'] as const).filter((c) => action[c]).map((c) => `${c}: ${action[c]}`);
			return cases.length ? `${text} (${cases.join('; ')})` : text;
		}
		case 'set':
			return `Sets ${SET_NAMES[action.field]} to ${action.value}`;
		case 'queue':
			if (action.what === 'fair-queue') return 'Fair queuing';
			if (action.what === 'random-detect') return 'Weighted random early detection';
			return `${action.what === 'queue-limit' ? 'Queue limit' : 'Queue buffers'}: ${a.text.split(/\s+/).slice(1).join(' ')}`;
		case 'unread':
			return `“${a.text}”, not read`;
	}
}

export interface DecisionWords {
	policy: string;
	className: string;
	why: string;
	// What the class does to the packet, a line each.
	does: string[];
	// Earlier classes that might take the packet instead, in order; when there are any, the class
	// named is only where it goes if none of them does.
	maybeClasses: string[];
	// Why each of them cannot tell, classes sharing a reason in one sentence.
	maybe: string[];
	// A note on how the matching line was read (an NX-OS deny line).
	note?: string;
	// Some earlier class cannot tell because the packet's CoS was left out.
	needsCos?: boolean;
}

// “A”, “A” or “B”, “A”, “B” or “C”.
export function orNames(list: string[]): string {
	return names(list).replace(/ and (“[^”]*”)$/, ' or $1');
}

// After the class's name when earlier classes might take the packet: “unless “BULK” takes it first”.
export function unlessWords(classes: string[]): string {
	return `unless ${orNames(classes)} ${classes.length === 1 ? 'takes' : 'take'} it first`;
}

// One entry per policy the packet goes through: the policy, then its child policies.
export function decisionWords(result: Classification): DecisionWords[] {
	const out: DecisionWords[] = [];
	for (let r: Classification | undefined = result; r; r = r.child) {
		const cls = r.policy.classes[r.decided];
		const step = r.steps[r.decided];
		let why: string;
		let note: string | undefined;
		if (!step || step.lines.length === 0) why = r.maybe.length ? 'No class before it surely matches.' : 'No class before it matches.';
		else if (step.map?.mode === 'all' && step.lines.length > 1) why = 'Every one of its match lines matches.';
		else {
			const line = step.lines.find((l) => l.truth === 'yes')!;
			why = `${matchedBy(line)} matches.`;
			if (line.reason) note = line.reason;
		}
		// Classes that cannot tell for the same reason are named together.
		const groups = new Map<string, string[]>();
		for (const i of r.maybe) {
			const reason = firstReason(r.steps[i]);
			groups.set(reason, [...(groups.get(reason) ?? []), r.policy.classes[i].name]);
		}
		const maybeClasses = r.maybe.map((i) => r!.policy.classes[i].name);
		out.push({
			policy: r.policy.name,
			className: cls.name,
			why,
			does: cls.actions.map(actionWords),
			maybeClasses,
			maybe: [...groups].map(([reason, list]) => `${names(list)} might take it first. ${reason}`),
			...(note ? { note } : {}),
			...(groups.has(COS_NOT_GIVEN) ? { needsCos: true } : {}),
		});
		if (r.childProblem) out.push({ policy: cls.child!, className: '', why: r.childProblem, does: [], maybeClasses: [], maybe: [] });
	}
	return out;
}

// Every finding as plain text, a line each, for a change ticket or a review.
export function findingsText(config: QosConfig, analysis: QosAnalysis, checks: CheckReport): string {
	const out: string[] = [];
	const at = (line: number) => (line ? `line ${line}, ` : '');
	for (const p of analysis.problems) out.push(`Problem, line ${p.line}: ${p.message}`);
	for (const m of checks.missing) out.push(`Problem, line ${m.line}: ${missingPolicy(m.policy)}`);
	for (const policy of config.policyMaps.values()) {
		const classNames = policy.classes.map((c) => c.name);
		(analysis.policies.get(policy.name) ?? []).forEach((f, i) => {
			if (f.status === 'ok') return;
			const label = f.status === 'covered' ? 'never matches' : f.status === 'empty' ? 'matches nothing' : 'not analyzed';
			out.push(`${policy.name}, class ${f.name} (${at(policy.classes[i].line)}${label}): ${classSentence(f, classNames)}`);
		});
		for (const c of checks.checks.filter((c) => c.policy === policy.name && c.kind === 'finding'))
			out.push(`${policy.name}${c.className ? `, class ${c.className}` : ''} (line ${c.line}, not supported): ${c.message} (${SOURCES[c.source]})`);
		for (const u of checks.unread.filter((u) => u.policy === policy.name)) out.push(`${policy.name}, class ${u.className} (line ${u.line}, not read): ${u.reason}`);
	}
	for (const l of analysis.lines) out.push(`Class-map ${l.classMap} (line ${l.line.line}, changes nothing): “${l.line.text}”: ${LINE_CHANGES_NOTHING}`);
	for (const c of analysis.children) {
		const cls = config.policyMaps.get(c.child)!.classes[c.childClass];
		out.push(`${c.child}, class ${cls.name} (${at(cls.line)}out of reach): ${childSentence(c, config)}`);
	}
	if (checks.notChecked) out.push(checks.notChecked);
	return out.length ? out.join('\n') : NO_FINDINGS;
}
