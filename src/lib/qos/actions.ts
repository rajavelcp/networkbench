// Reads the lines under a policy-map class: what is done to the packets the class takes. Only the
// forms in Cisco's documents (named in checks.ts's header) are read; any other line is kept and
// "not read", with the reason, so the checks never rest on a line they misunderstood.
//
// Rates are kept in bits per second, or as a percentage. IOS-XE writes "bandwidth" and
// "priority" rates in kb/s and "shape" and "police" rates in bits per second, with an optional
// postfix ("900m"); NX-OS writes a unit after the number ("10 mbps").
//
// A line that is not read still says what it is: `polices` keeps the checks from calling a class with
// a police line they could not read a class without a policer.
//
// NX-OS "type qos" policies mark and police only: queuing is a "type queuing" policy there, which
// this tool does not read, so a queuing line in a type qos policy is "not read" with that reason.
import { DSCP, PRECEDENCE } from '../acl/names';
import type { ConfigLine } from '../config/tree';
import type { Platform } from '../platform';

export type Rate = { unit: 'bps'; value: number } | { unit: 'percent'; value: number };

export type BandwidthForm = 'kbps' | 'percent' | 'remaining percent' | 'remaining ratio';

export type Action =
	| { kind: 'priority'; level?: number; rate?: Rate }
	| { kind: 'bandwidth'; form: BandwidthForm; value: number }
	| { kind: 'shape'; rate: Rate }
	// What the policer does in each case, as written ("transmit", "set-dscp-transmit af11"); a
	// case not written is left out, never filled with the device's default.
	| { kind: 'police'; cir?: Rate; pir?: Rate; conform?: string; exceed?: string; violate?: string }
	| { kind: 'set'; field: SetField; value: string }
	| { kind: 'queue'; what: QueueSetting }
	| { kind: 'unread'; reason: string };

// "queue-buffers" is the Catalyst's ("queue-buffers ratio 10"; its guide also writes "queue-buffer").
export type QueueSetting = 'fair-queue' | 'queue-limit' | 'random-detect' | 'queue-buffers';

export type SetField = 'dscp' | 'precedence' | 'cos' | 'qos-group' | 'discard-class';

export interface PolicyAction {
	line: number;
	text: string;
	action: Action;
	// Lines under it, as a police block's "conform-action transmit".
	sub?: { line: number; text: string }[];
}

// Actions that make or shape a queue.
export const QUEUING = new Set<Action['kind']>(['priority', 'bandwidth', 'shape', 'queue']);

// Whether a class has a police line, read or not.
export const polices = (actions: PolicyAction[]) => actions.some((a) => a.action.kind === 'police' || /^police\b/i.test(a.text));

const isNumber = (s: string | undefined): s is string => !!s && /^\d+$/.test(s);

const NX_UNITS: Record<string, number> = { bps: 1, kbps: 1e3, mbps: 1e6, gbps: 1e9 };
const IOS_POSTFIX: Record<string, number> = { '': 1, k: 1e3, m: 1e6, g: 1e9 };
const BURST_UNITS = new Set(['bytes', 'kbytes', 'mbytes', 'ms', 'us', 'packets']);

// A rate at words[i]: "percent N", "N" with an IOS postfix, or "N unit" on NX-OS. Returns the
// rate and how many words it took, or null.
function readRate(words: string[], i: number, platform: Platform): [Rate, number] | null {
	const w = words[i]?.toLowerCase();
	if (w === 'percent') {
		const n = words[i + 1];
		if (!isNumber(n) || Number(n) < 1 || Number(n) > 100) return null;
		return [{ unit: 'percent', value: Number(n) }, 2];
	}
	if (!w) return null;
	if (platform === 'nxos') {
		if (!isNumber(w)) return null;
		const unit = words[i + 1]?.toLowerCase();
		if (unit && Object.hasOwn(NX_UNITS, unit)) return [{ unit: 'bps', value: Number(w) * NX_UNITS[unit] }, 2];
		return [{ unit: 'bps', value: Number(w) }, 1];
	}
	const m = /^(\d+)([kmg]?)$/.exec(w);
	if (!m) return null;
	return [{ unit: 'bps', value: Number(m[1]) * IOS_POSTFIX[m[2]] }, 1];
}

const POLICE_CASES = ['conform', 'exceed', 'violate'] as const;
type PoliceCase = (typeof POLICE_CASES)[number];

// "conform-action" (IOS-XE) or "conform" (NX-OS).
function policeCase(word: string): PoliceCase | null {
	const w = word.toLowerCase().replace(/-action$/, '');
	return (POLICE_CASES as readonly string[]).includes(w) ? (w as PoliceCase) : null;
}

const POLICE_KEYWORDS = new Set(['cir', 'pir', 'peak-rate', 'rate', 'bc', 'be']);

// The bursts written after the committed rate without a keyword, as in Cisco's examples ("police
// cir 1m 1250", "police 8000 2000 4000"): how many words they take from words[i], at most two.
function plainBursts(words: string[], i: number): number {
	let at = i;
	for (let n = 0; n < 2 && isNumber(words[at]); n++) at += BURST_UNITS.has(words[at + 1]?.toLowerCase()) ? 2 : 1;
	return at - i;
}

function readPolice(node: ConfigLine, platform: Platform): Action {
	const words = node.words.slice(1);
	const police: Extract<Action, { kind: 'police' }> = { kind: 'police' };
	const fail = (why: string): Action => ({ kind: 'unread', reason: why });
	let i = 0;
	// A bare rate first is the committed rate: "police 8000" or "police percent 10".
	if (words[0] && !POLICE_KEYWORDS.has(words[0].toLowerCase()) && !policeCase(words[0])) {
		const rate = readRate(words, 0, platform);
		if (rate) {
			police.cir = rate[0];
			i = rate[1] + plainBursts(words, rate[1]);
		}
	}
	while (i < words.length) {
		const w = words[i].toLowerCase();
		const which = policeCase(w);
		if (which) {
			// The action runs to the next case keyword.
			let j = i + 1;
			while (j < words.length && !policeCase(words[j])) j++;
			if (j === i + 1) return fail(`“${words[i]}” has no action after it.`);
			police[which] = words.slice(i + 1, j).join(' ');
			i = j;
			continue;
		}
		if (w === 'cir' || w === 'rate' || w === 'pir' || w === 'peak-rate') {
			const rate = readRate(words, i + 1, platform);
			if (!rate) return fail(`The rate after “${words[i]}” is not read.`);
			i += 1 + rate[1];
			if (w === 'pir' || w === 'peak-rate') police.pir = rate[0];
			else {
				police.cir = rate[0];
				i += plainBursts(words, i);
			}
			continue;
		}
		if (w === 'bc' || w === 'be') {
			if (!isNumber(words[i + 1])) return fail(`The burst after “${words[i]}” is not read.`);
			i += 2;
			if (words[i] && BURST_UNITS.has(words[i].toLowerCase())) i++;
			continue;
		}
		return fail(`“${words[i]}” in a police line is not read.`);
	}
	for (const sub of node.children) {
		const which = policeCase(sub.words[0]);
		if (!which || sub.words.length < 2) return fail(`“${sub.text}” under the police line is not read.`);
		police[which] = sub.words.slice(1).join(' ');
	}
	if (!police.cir) return fail('No committed rate is read from the police line.');
	return police;
}

function readSet(words: string[], platform: Platform): Action {
	const lower = words.map((w) => w.toLowerCase());
	let at = 1;
	// IOS-XE "set ip dscp" and "set ip precedence" are the IPv4-only forms.
	if (lower[1] === 'ip' && (lower[2] === 'dscp' || lower[2] === 'precedence') && platform === 'ios') at = 2;
	const field = lower[at];
	const value = words[at + 1];
	if (!value || words.length !== at + 2)
		return { kind: 'unread', reason: 'Only “set FIELD VALUE” with one value is read; a table map or other form is not.' };
	const v = value.toLowerCase();
	const within = (max: number) => isNumber(v) && Number(v) <= max;
	if (field === 'dscp' && (within(63) || Object.hasOwn(DSCP, v))) return { kind: 'set', field, value };
	if (field === 'precedence' && (within(7) || Object.hasOwn(PRECEDENCE, v))) return { kind: 'set', field, value };
	if (field === 'cos' && within(7)) return { kind: 'set', field, value };
	if ((field === 'qos-group' || field === 'discard-class') && isNumber(v)) return { kind: 'set', field, value };
	if (field === 'dscp' || field === 'precedence' || field === 'cos') return { kind: 'unread', reason: `“${value}” is not a ${field === 'dscp' ? 'DSCP' : field === 'cos' ? 'CoS' : 'precedence'} value.` };
	return { kind: 'unread', reason: `“set ${words.slice(1, at + 1).join(' ')}” is not read.` };
}

function readQueuing(node: ConfigLine): Action {
	const words = node.words;
	const lower = node.lower;
	const n = words.length;
	if (lower[0] === 'priority') {
		let i = 1;
		let level: number | undefined;
		if (lower[1] === 'level') {
			if (!isNumber(words[2])) return { kind: 'unread', reason: '“priority level” needs a number.' };
			level = Number(words[2]);
			i = 3;
		}
		if (i === n) return { kind: 'priority', ...(level !== undefined ? { level } : {}) };
		let rate: Rate | undefined;
		if (lower[i] === 'percent' && isNumber(words[i + 1]) && Number(words[i + 1]) >= 1 && Number(words[i + 1]) <= 100) {
			rate = { unit: 'percent', value: Number(words[i + 1]) };
			i += 2;
		} else if (isNumber(words[i])) {
			rate = { unit: 'bps', value: Number(words[i]) * 1000 };
			i += 1;
		} else return { kind: 'unread', reason: 'This priority line is not in a form this tool reads.' };
		// An optional burst, in bytes.
		if (i < n && !(i === n - 1 && isNumber(words[i]))) return { kind: 'unread', reason: 'This priority line is not in a form this tool reads.' };
		return { kind: 'priority', ...(level !== undefined ? { level } : {}), rate };
	}
	if (lower[0] === 'bandwidth') {
		const value = (s: string | undefined) => (isNumber(s) ? Number(s) : null);
		let form: BandwidthForm | null = null;
		let v: number | null = null;
		if (n === 2) [form, v] = ['kbps', value(words[1])];
		else if (n === 3 && lower[1] === 'percent') [form, v] = ['percent', value(words[2])];
		else if (n === 4 && lower[1] === 'remaining' && (lower[2] === 'percent' || lower[2] === 'ratio'))
			[form, v] = [lower[2] === 'percent' ? 'remaining percent' : 'remaining ratio', value(words[3])];
		if (!form || v === null) return { kind: 'unread', reason: 'This bandwidth line is not in a form this tool reads.' };
		return { kind: 'bandwidth', form, value: v };
	}
	if (lower[0] === 'shape') {
		if (lower[1] !== 'average') return { kind: 'unread', reason: 'Only “shape average” is read.' };
		const rate = readRate(words, 2, 'ios');
		if (!rate) return { kind: 'unread', reason: 'The rate after “shape average” is not read.' };
		return { kind: 'shape', rate: rate[0] };
	}
	return { kind: 'queue', what: lower[0] === 'queue-buffer' ? 'queue-buffers' : (lower[0] as QueueSetting) };
}

const QUEUING_WORDS = new Set(['priority', 'bandwidth', 'shape', 'fair-queue', 'queue-limit', 'random-detect', 'queue-buffers', 'queue-buffer']);

export function readAction(node: ConfigLine, platform: Platform): PolicyAction {
	const out = (action: Action): PolicyAction => ({
		line: node.line,
		text: node.text,
		action,
		...(node.children.length ? { sub: node.children.map((c) => ({ line: c.line, text: c.text })) } : {}),
	});
	const first = node.lower[0];
	if (first === 'police') return out(readPolice(node, platform));
	if (first === 'set') return out(readSet(node.words, platform));
	if (QUEUING_WORDS.has(first)) {
		if (platform === 'nxos')
			return out({ kind: 'unread', reason: 'On NX-OS, queuing is set in a “type queuing” policy, which this tool does not read; Cisco’s guide shows only marking and policing in a type qos policy.' });
		return out(readQueuing(node));
	}
	return out({ kind: 'unread', reason: `“${node.words[0]}” is not an action this tool reads.` });
}
