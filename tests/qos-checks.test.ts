// The QoS policy analyzer's action reader and its checks (milestone 5): each check on both sides
// of its limit, from a policy that passes, changed one line at a time.
import { describe, expect, it } from 'vitest';
import { readAction } from '../src/lib/qos/actions';
import { type Hardware, checkPolicies } from '../src/lib/qos/checks';
import { parseQos } from '../src/lib/qos/cisco';
import { parseTree } from '../src/lib/config/tree';
import { actionWords, rateWords } from '../src/lib/qos/words';
import type { Platform } from '../src/lib/platform';

const read = (text: string, platform: Platform = 'ios') => readAction(parseTree(text)[0], platform).action;

// The checks' messages for a paste, as [line, kind, the message's start].
function checks(text: string, hardware: Hardware | null, platform: Platform = 'ios') {
	const report = checkPolicies(parseQos(text, platform), hardware);
	return report.checks.map((c) => [c.line, c.kind, c.message]);
}
const findings = (text: string, hardware: Hardware | null, platform: Platform = 'ios') =>
	checks(text, hardware, platform)
		.filter((c) => c[1] === 'finding')
		.map((c) => c[0]);

const CLASSES = 'class-map match-any A\n match dscp ef\nclass-map match-any B\n match dscp af41\nclass-map match-any C\n match dscp af21\n';
const policy = (...classes: string[][]) => `${CLASSES}policy-map P\n${classes.map(([name, ...lines]) => ` class ${name}\n${lines.map((l) => `  ${l}\n`).join('')}`).join('')}`;

describe('reading actions', () => {
	it('reads priority, bandwidth and shape on IOS-XE', () => {
		expect(read('priority')).toEqual({ kind: 'priority' });
		expect(read('priority 2000')).toEqual({ kind: 'priority', rate: { unit: 'bps', value: 2e6 } });
		expect(read('priority 2000 1500')).toEqual({ kind: 'priority', rate: { unit: 'bps', value: 2e6 } });
		expect(read('priority percent 10')).toEqual({ kind: 'priority', rate: { unit: 'percent', value: 10 } });
		expect(read('priority level 1')).toEqual({ kind: 'priority', level: 1 });
		expect(read('priority level 2 percent 20')).toEqual({ kind: 'priority', level: 2, rate: { unit: 'percent', value: 20 } });
		expect(read('priority percent 101').kind).toBe('unread');
		expect(read('bandwidth 2000')).toEqual({ kind: 'bandwidth', form: 'kbps', value: 2000 });
		expect(read('bandwidth percent 30')).toEqual({ kind: 'bandwidth', form: 'percent', value: 30 });
		expect(read('bandwidth remaining percent 30')).toEqual({ kind: 'bandwidth', form: 'remaining percent', value: 30 });
		expect(read('bandwidth remaining ratio 4')).toEqual({ kind: 'bandwidth', form: 'remaining ratio', value: 4 });
		expect(read('bandwidth remaining 30').kind).toBe('unread');
		expect(read('shape average 900m')).toEqual({ kind: 'shape', rate: { unit: 'bps', value: 9e8 } });
		expect(read('shape average percent 50')).toEqual({ kind: 'shape', rate: { unit: 'percent', value: 50 } });
		expect(read('shape peak 1000000').kind).toBe('unread');
		expect(read('fair-queue')).toEqual({ kind: 'queue', what: 'fair-queue' });
	});

	it('reads policers in one line and in a block', () => {
		expect(read('police cir 8000000 conform-action transmit exceed-action drop')).toEqual({ kind: 'police', cir: { unit: 'bps', value: 8e6 }, conform: 'transmit', exceed: 'drop' });
		expect(read('police 8000 bc 1500')).toEqual({ kind: 'police', cir: { unit: 'bps', value: 8000 } });
		expect(read('police rate percent 10')).toEqual({ kind: 'police', cir: { unit: 'percent', value: 10 } });
		expect(read('police cir 50m pir 100m conform-action transmit exceed-action set-dscp-transmit af11 violate-action drop')).toEqual({
			kind: 'police',
			cir: { unit: 'bps', value: 5e7 },
			pir: { unit: 'bps', value: 1e8 },
			conform: 'transmit',
			exceed: 'set-dscp-transmit af11',
			violate: 'drop',
		});
		expect(read('police cir 8000000\n conform-action transmit\n exceed-action drop')).toEqual({ kind: 'police', cir: { unit: 'bps', value: 8e6 }, conform: 'transmit', exceed: 'drop' });
		expect(read('police cir 10 mbps bc 200 ms conform transmit violate drop', 'nxos')).toEqual({ kind: 'police', cir: { unit: 'bps', value: 1e7 }, conform: 'transmit', violate: 'drop' });
		expect(read('police cir 8000000 frobnicate').kind).toBe('unread');
		expect(read('police conform-action transmit').kind).toBe('unread');
	});

	it('reads set lines with one value', () => {
		expect(read('set dscp ef')).toEqual({ kind: 'set', field: 'dscp', value: 'ef' });
		expect(read('set ip dscp 46')).toEqual({ kind: 'set', field: 'dscp', value: '46' });
		expect(read('set cos 5')).toEqual({ kind: 'set', field: 'cos', value: '5' });
		expect(read('set qos-group 3', 'nxos')).toEqual({ kind: 'set', field: 'qos-group', value: '3' });
		expect(read('set dscp 64').kind).toBe('unread');
		expect(read('set cos 8').kind).toBe('unread');
		expect(read('set dscp dscp table MAP').kind).toBe('unread');
	});

	it('leaves queuing in an NX-OS type qos policy unread, with the reason', () => {
		expect(read('priority level 1', 'nxos')).toEqual({ kind: 'unread', reason: expect.stringMatching(/type queuing/) });
		expect(read('trust dscp').kind).toBe('unread');
	});

	it('says what each action does, as written', () => {
		const words = (text: string) => actionWords(readAction(parseTree(text)[0], 'ios'));
		expect(words('priority level 1 percent 20')).toBe('Priority queue, level 1, 20 percent');
		expect(words('bandwidth 1500')).toBe('Bandwidth 1.5 Mb/s');
		expect(words('police cir 8000000 conform-action transmit exceed-action drop')).toBe('Policed at 8 Mb/s (conform: transmit; exceed: drop)');
		expect(words('set dscp af21')).toBe('Sets DSCP to af21');
		expect(words('queue-limit 64 packets')).toBe('Queue limit: 64 packets');
		expect(words('estimate bandwidth')).toBe('“estimate bandwidth”, not read');
		expect(rateWords({ unit: 'bps', value: 2.5e9 })).toBe('2.5 Gb/s');
		expect(rateWords({ unit: 'bps', value: 999 })).toBe('999 b/s');
	});
});

describe('router checks', () => {
	it('passes a plain policy, and waits for a platform family', () => {
		const text = policy(['A', 'priority percent 10', 'police rate percent 10'], ['B', 'bandwidth percent 30'], ['class-default', 'fair-queue']);
		expect(checks(text, 'router')).toEqual([]);
		expect(checkPolicies(parseQos(text), null).notChecked).toMatch(/not checked: choose the device above/);
		expect(checkPolicies(parseQos(text), 'other').notChecked).toMatch(/only the Catalyst 9300’s QoS guide/);
		expect(checkPolicies(parseQos(text), 'other').checks).toEqual([]);
		expect(checkPolicies(parseQos(text), null).checks).toEqual([]);
	});

	it('kb/s and percent in one policy', () => {
		expect(findings(policy(['A', 'bandwidth 2000'], ['B', 'bandwidth 3000']), 'router')).toEqual([]);
		expect(findings(policy(['A', 'bandwidth 2000'], ['B', 'bandwidth percent 30']), 'router')).toEqual([11]);
		// Priority may use another unit.
		expect(findings(policy(['A', 'priority 2000', 'police cir 2000000'], ['B', 'bandwidth percent 30']), 'router')).toEqual([]);
	});

	it('priority and bandwidth percent up to 99', () => {
		expect(findings(policy(['A', 'priority percent 30', 'police rate percent 30'], ['B', 'bandwidth percent 69']), 'router')).toEqual([]);
		expect(findings(policy(['A', 'priority percent 30', 'police rate percent 30'], ['B', 'bandwidth percent 70']), 'router')).toEqual([7]);
	});

	it('bandwidth remaining percent up to 100, with a note on what is left', () => {
		expect(findings(policy(['A', 'bandwidth remaining percent 60'], ['B', 'bandwidth remaining percent 40']), 'router')).toEqual([]);
		expect(findings(policy(['A', 'bandwidth remaining percent 60'], ['B', 'bandwidth remaining percent 41']), 'router')).toEqual([7]);
		expect(checks(policy(['A', 'bandwidth remaining percent 60'], ['B', 'bandwidth remaining percent 30']), 'router')).toEqual([
			[7, 'note', 'Its bandwidth remaining percent comes to 90 percent; the other 10 percent is shared equally among “class-default”.'],
		]);
	});

	it('bandwidth remaining ratio from 1 to 1000', () => {
		expect(findings(policy(['A', 'bandwidth remaining ratio 1'], ['B', 'bandwidth remaining ratio 1000']), 'router')).toEqual([]);
		expect(findings(policy(['A', 'bandwidth remaining ratio 0']), 'router')).toEqual([9]);
		expect(findings(policy(['A', 'bandwidth remaining ratio 1001']), 'router')).toEqual([9]);
	});

	it('an unconstrained priority queue with minimum bandwidth', () => {
		expect(findings(policy(['A', 'priority'], ['B', 'bandwidth remaining percent 30']), 'router')).toEqual([]);
		expect(findings(policy(['A', 'priority', 'police cir 8000000'], ['B', 'bandwidth percent 30']), 'router')).toEqual([]);
		expect(findings(policy(['A', 'priority'], ['B', 'bandwidth percent 30']), 'router')).toEqual([9]);
		expect(findings(policy(['A', 'priority level 1'], ['B', 'bandwidth 3000']), 'router')).toEqual([9]);
	});

	it('notes a priority rate with no policer', () => {
		expect(checks(policy(['A', 'priority percent 10']), 'router')).toEqual([[9, 'note', expect.stringMatching(/conditional policer/)]]);
	});

	it('minimum bandwidth only in a leaf, three levels at most', () => {
		const child = 'policy-map CHILD\n class A\n  bandwidth remaining percent 50\n';
		const marking = 'policy-map CHILD\n class A\n  set dscp ef\n';
		expect(findings(`${policy(['B', 'bandwidth percent 30', 'service-policy CHILD'])}${child}`, 'router')).toEqual([9]);
		expect(findings(`${policy(['B', 'bandwidth remaining ratio 2', 'service-policy CHILD'])}${child}`, 'router')).toEqual([]);
		// A child that only marks makes no queues.
		expect(findings(`${policy(['B', 'bandwidth percent 30', 'service-policy CHILD'])}${marking}`, 'router')).toEqual([]);
		const levels = (n: number) =>
			Array.from({ length: n }, (_, i) => `policy-map L${i}\n class class-default\n  ${i < n - 1 ? `service-policy L${i + 1}` : 'fair-queue'}\n`).join('');
		expect(findings(levels(3), 'router')).toEqual([]);
		expect(findings(levels(4), 'router')).toEqual([1]);
	});
});

describe('Catalyst 9300 checks', () => {
	it('passes a plain queuing policy', () => {
		const text = policy(['A', 'priority level 1', 'police rate percent 10'], ['B', 'bandwidth percent 30'], ['C', 'bandwidth percent 20']);
		expect(checks(text, 'catalyst9300')).toEqual([]);
	});

	it('priority only with level 1 or 2, and one class per level unless all are policed', () => {
		expect(findings(policy(['A', 'priority percent 10']), 'catalyst9300')).toEqual([9]);
		expect(findings(policy(['A', 'priority level 3']), 'catalyst9300')).toEqual([9]);
		expect(findings(policy(['A', 'priority level 1', 'police cir 8000000'], ['B', 'priority level 1', 'police cir 8000000']), 'catalyst9300')).toEqual([]);
		expect(findings(policy(['A', 'priority level 1', 'police cir 8000000'], ['B', 'priority level 1']), 'catalyst9300')).toEqual([12]);
		expect(findings(policy(['A', 'priority level 1 percent 10'], ['B', 'priority level 1 percent 10']), 'catalyst9300')).toEqual([]);
	});

	it('bandwidth types and their total', () => {
		expect(findings(policy(['A', 'bandwidth 2000'], ['B', 'bandwidth percent 30']), 'catalyst9300')).toEqual([11]);
		expect(findings(policy(['A', 'bandwidth percent 50'], ['B', 'bandwidth percent 50']), 'catalyst9300')).toEqual([]);
		expect(findings(policy(['A', 'bandwidth percent 50'], ['B', 'bandwidth percent 51']), 'catalyst9300')).toEqual([7]);
	});

	it('priority and set in one policy, and one set per class', () => {
		expect(findings(policy(['A', 'priority level 1'], ['B', 'set dscp af41']), 'catalyst9300')).toEqual([7]);
		expect(findings(policy(['A', 'set dscp ef'], ['B', 'set dscp af41']), 'catalyst9300')).toEqual([]);
		expect(findings(policy(['A', 'set dscp ef', 'set cos 5']), 'catalyst9300')).toEqual([10]);
	});

	it('at most 8 classes that queue', () => {
		const many = (n: number) => {
			let text = '';
			const classes: string[][] = [];
			for (let i = 0; i < n; i++) {
				text += `class-map match-any Q${i}\n match dscp ${i}\n`;
				classes.push([`Q${i}`, `bandwidth percent ${10}`]);
			}
			return `${text}policy-map P\n${classes.map(([n, l]) => ` class ${n}\n  ${l}\n`).join('')}`;
		};
		expect(findings(many(8).replace(/bandwidth percent 10/g, 'bandwidth percent 5'), 'catalyst9300')).toEqual([]);
		expect(findings(many(9).replace(/bandwidth percent 10/g, 'bandwidth percent 5'), 'catalyst9300')).toEqual([19]);
	});

	it('queuing only on DSCP, CoS, QoS group or precedence classes', () => {
		const acl = 'ip access-list extended X\n permit tcp any any eq 22\nclass-map match-any S\n match access-group name X\nclass-map match-any N\n match class-map S\n';
		expect(findings(`${acl}policy-map P\n class S\n  set dscp cs2\n`, 'catalyst9300')).toEqual([]);
		expect(findings(`${acl}policy-map P\n class S\n  bandwidth percent 10\n`, 'catalyst9300')).toEqual([9]);
		expect(findings(`${acl}policy-map P\n class N\n  bandwidth percent 10\n`, 'catalyst9300')).toEqual([9]);
	});

	it('policers: conform transmits, no single-rate three-color', () => {
		expect(findings(policy(['A', 'police cir 8000000 conform-action transmit exceed-action drop']), 'catalyst9300')).toEqual([]);
		expect(findings(policy(['A', 'police cir 8000000 conform-action drop']), 'catalyst9300')).toEqual([9]);
		expect(findings(policy(['A', 'police cir 8000000 conform-action transmit exceed-action drop violate-action drop']), 'catalyst9300')).toEqual([9]);
		expect(findings(policy(['A', 'police cir 8000000 pir 16000000 conform-action transmit exceed-action drop violate-action drop']), 'catalyst9300')).toEqual([]);
	});

	it('two levels, a port shaper over queues, and not policing or marking in both', () => {
		const child = 'policy-map CHILD\n class A\n  priority level 1\n  police cir 8000000\n';
		const shaper = 'policy-map PORT\n class class-default\n  shape average 100000000\n  service-policy CHILD\n';
		expect(findings(shaper + child, 'catalyst9300')).toEqual([]);
		expect(findings('policy-map PORT\n class class-default\n  bandwidth percent 50\n  service-policy CHILD\n' + child, 'catalyst9300')).toEqual([2]);
		expect(findings(`${CLASSES}policy-map PORT\n class B\n  shape average 100000000\n  service-policy CHILD\n${child}`, 'catalyst9300')).toEqual([8]);
		const marks = 'policy-map CHILD\n class A\n  set dscp ef\n';
		expect(findings(`${CLASSES}policy-map PARENT\n class class-default\n  set dscp default\n  service-policy CHILD\n${marks}`, 'catalyst9300')).toEqual([9]);
		const polices = 'policy-map CHILD\n class A\n  police cir 8000000\n';
		expect(findings(`${CLASSES}policy-map PARENT\n class class-default\n  police cir 16000000\n  service-policy CHILD\n${polices}`, 'catalyst9300')).toEqual([9]);
		const third = 'policy-map GRAND\n class class-default\n  set dscp ef\n';
		expect(findings(`${CLASSES}policy-map PARENT\n class class-default\n  service-policy MID\npolicy-map MID\n class class-default\n  service-policy GRAND\n${third}`, 'catalyst9300')).toEqual([7]);
	});

	it('no class without actions; QoS group marking only on input', () => {
		expect(findings(policy(['A']), 'catalyst9300')).toEqual([8]);
		expect(findings(policy(['class-default']), 'catalyst9300')).toEqual([]);
		const marking = policy(['A', 'set qos-group 3']);
		expect(findings(marking, 'catalyst9300')).toEqual([]);
		expect(findings(`${marking}interface Gi1/0/1\n service-policy input P\n`, 'catalyst9300')).toEqual([]);
		expect(findings(`${marking}interface Gi1/0/1\n service-policy output P\n`, 'catalyst9300')).toEqual([9]);
	});
});

describe('NX-OS checks', () => {
	const nx = (lines: string[], attach = '') =>
		`class-map type qos match-any A\n  match dscp 46\npolicy-map type qos P\n  class A\n${lines.map((l) => `    ${l}\n`).join('')}${attach}`;

	it('qos-group and set-qos-transmit only on input', () => {
		const input = 'interface Ethernet1/1\n  service-policy type qos input P\n';
		const output = 'interface Ethernet1/1\n  service-policy type qos output P\n';
		expect(findings(nx(['set qos-group 3']), null, 'nxos')).toEqual([]);
		expect(findings(nx(['set qos-group 3'], input), null, 'nxos')).toEqual([]);
		expect(findings(nx(['set qos-group 3'], output), null, 'nxos')).toEqual([5]);
		expect(findings(nx(['police cir 10 mbps conform set-qos-transmit violate drop'], output), null, 'nxos')).toEqual([5]);
		expect(findings(nx(['set dscp 10'], output), null, 'nxos')).toEqual([]);
		// Other types of service-policy are not this tool's.
		expect(parseQos(nx([], 'interface Ethernet1/1\n  service-policy type queuing output Q\n'), 'nxos').attachments).toEqual([]);
	});

	it('no violate markdown on a one-rate policer', () => {
		expect(findings(nx(['police cir 10 mbps conform transmit violate drop']), null, 'nxos')).toEqual([]);
		expect(findings(nx(['police cir 10 mbps conform transmit violate set-dscp-transmit']), null, 'nxos')).toEqual([5]);
		expect(findings(nx(['police cir 10 mbps pir 20 mbps conform transmit exceed set-dscp-transmit violate set-dscp-transmit']), null, 'nxos')).toEqual([]);
	});

	it('names lines not read and interfaces with a missing policy', () => {
		const report = checkPolicies(parseQos(nx(['priority level 1'], 'interface Ethernet1/1\n  service-policy type qos input Q\n'), 'nxos'), null);
		expect(report.unread.map((u) => [u.line, u.className])).toEqual([[5, 'A']]);
		expect(report.missing).toEqual([{ line: 7, text: 'service-policy type qos input Q', policy: 'Q' }]);
		expect(report.notChecked).toBeUndefined();
	});
});
