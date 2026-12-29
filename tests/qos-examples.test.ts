// Pins the QoS policy analyzer's samples: every finding, every try's class and the words the page
// shows for them, and the worker's handler. Change a sample, its tries and this file together.
import { describe, expect, it } from 'vitest';
import { parseAddress } from '../src/lib/ip';
import { analyzeQos } from '../src/lib/qos/analyze';
import { parseQos } from '../src/lib/qos/cisco';
import { classify } from '../src/lib/qos/classify';
import { QOS_SAMPLES, type QosTry } from '../src/lib/qos/examples';
import { handle } from '../src/lib/qos/report';
import { NO_FINDINGS, checkedAgainst, childSentence, classSentence, decisionWords, findingsText, inventory, missingPolicy, names, summaryOf, unlessWords } from '../src/lib/qos/words';

const sample = (id: string) => QOS_SAMPLES.find((s) => s.id === id)!;

function findings(id: string) {
	const config = parseQos(sample(id).config);
	const analysis = analyzeQos(config);
	const classes: [string, string, string][] = [];
	for (const [policy, list] of analysis.policies)
		for (const f of list) if (f.status !== 'ok') classes.push([policy, f.name, classSentence(f, config.policyMaps.get(policy)!.classes.map((c) => c.name))]);
	return {
		config,
		analysis,
		classes,
		lines: analysis.lines.map((l) => [l.classMap, l.line.text]),
		children: analysis.children.map((c) => childSentence(c, config)),
		problems: analysis.problems.map((p) => [p.line, p.message]),
		notes: analysis.notes.map((p) => p.line),
		summary: summaryOf(analysis),
	};
}

// [policy, class] for each policy the packet goes through, and the classes that might take it first.
function tried(id: string) {
	const config = parseQos(sample(id).config);
	return sample(id).tries.map((t: QosTry) => {
		const src = parseAddress(t.packet.src)!;
		const words = decisionWords(classify(config, t.policy, { ...t.packet, family: src.family, src: src.value, dst: parseAddress(t.packet.dst)!.value }));
		return { path: words.map((w) => `${w.policy}:${w.className}`), maybe: words.flatMap((w) => w.maybeClasses), words };
	});
}

describe('QoS samples', () => {
	it('simple: one finding of each kind', () => {
		const f = findings('simple');
		expect(f.config.platform).toBe('ios');
		expect(f.classes).toEqual([
			['WAN-EDGE', 'LEGACY-VOICE', '“VOICE” takes all of its traffic first.'],
			['WAN-EDGE', 'SCAVENGER', '“match dscp cs1” and “match dscp af11” never hold together.'],
		]);
		expect(f.lines).toEqual([['VIDEO', 'match dscp af41']]);
		expect(f.children).toEqual(['Under class “VIDEO” of “WAN-EDGE”, it never sees a packet: no packet in that class matches it.']);
		expect(f.problems).toEqual([[31, 'Access list “BULK-DATA” is not in the pasted configuration. Paste it too.']]);
		expect(f.notes).toEqual([]);
		expect(inventory(f.config)).toBe('3 policy-maps with 12 classes');
		expect(f.summary).toEqual({
			counts: [
				{ key: 'covered', label: 'Never matches', n: 1 },
				{ key: 'empty', label: 'Matches nothing', n: 1 },
				{ key: 'lines', label: 'Changes nothing', n: 1 },
				{ key: 'children', label: 'Out of reach', n: 1 },
				{ key: 'problems', label: 'Problems', n: 1 },
			],
			clean: false,
			checksNotRun: false,
		});
	});

	it('simple: each try lands where its description says', () => {
		const t = tried('simple');
		expect(t.map((x) => x.path)).toEqual([
			['WAN-EDGE:VOICE'],
			['WAN-EDGE:SIGNALING'],
			['WAN-EDGE:VIDEO', 'VIDEO-SPLIT:class-default'],
			['WAN-EDGE:CRITICAL'],
			['WAN-EDGE:class-default'],
			['WAN-SHAPE:class-default', 'WAN-EDGE:VOICE'],
		]);
		expect(t.map((x) => x.maybe)).toEqual([[], [], [], [], ['BULK'], []]);
		expect(t[1].words[0].why).toBe('“match access-group name VOICE-SIGNALING” (access list “VOICE-SIGNALING”, “permit tcp any any eq 5060”) matches.');
		expect(t[3].words[0].why).toBe('Every one of its match lines matches.');
		expect(t[4].words[0]).toEqual({
			policy: 'WAN-EDGE',
			className: 'class-default',
			why: 'No class before it surely matches.',
			does: ['Fair queuing'],
			maybeClasses: ['BULK'],
			maybe: ['“BULK” might take it first. Access list “BULK-DATA” is not in the pasted configuration. Paste it too.'],
		});
		expect(t[5].words.map((w) => w.does)).toEqual([['Shaped to 100 Mb/s'], ['Priority queue, 10 percent']]);
		expect(t[2].words.map((w) => w.does)).toEqual([['Bandwidth 30 percent'], []]);
	});

	it('simple: the router checks', () => {
		const result = handle({ text: sample('simple').config, platform: 'auto', hardware: sample('simple').hardware });
		if (result.kind !== 'analyzed') throw new Error(result.message);
		expect(sample('simple').hardware).toBe('router');
		expect(result.config.attachments).toEqual([{ line: 63, text: 'service-policy output WAN-SHAPE', interface: 'GigabitEthernet0/0/1', direction: 'output', policy: 'WAN-SHAPE' }]);
		expect(result.checks.checks.map((c) => [c.kind, c.line, c.source])).toEqual([
			['note', 40, 'scheduling'],
			['note', 44, 'scheduling'],
			['finding', 46, 'hierarchy'],
		]);
		expect(result.checks.checks[2].message).toBe('Its child policy “VIDEO-SPLIT” has queues, so this class is not a leaf, and “The Minimum Bandwidth parameter is only supported in leaf schedules”; a parent class divides bandwidth with “bandwidth remaining”.');
		expect(result.checks.unread).toEqual([]);
		expect(result.checks.missing).toEqual([]);
		expect(result.checks.notChecked).toBeUndefined();
		expect(summaryOf(result.analysis, result.checks).counts).toContainEqual({ key: 'unsupported', label: 'Not supported', n: 1 });
		const text = findingsText(result.config, result.analysis, result.checks).split('\n');
		expect(text).toEqual([
			'Problem, line 31: Access list “BULK-DATA” is not in the pasted configuration. Paste it too.',
			'WAN-EDGE, class LEGACY-VOICE (line 43, never matches): “VOICE” takes all of its traffic first.',
			'WAN-EDGE, class SCAVENGER (line 50, matches nothing): “match dscp cs1” and “match dscp af11” never hold together.',
			expect.stringMatching(/^WAN-EDGE, class VIDEO \(line 46, not supported\): Its child policy “VIDEO-SPLIT” has queues.*\(Cisco’s QoS Hierarchical Scheduling guide, IOS XE 17\.x\)$/),
			'Class-map VIDEO (line 19, changes nothing): “match dscp af41”: its class-map matches the same packets without it.',
			'VIDEO-SPLIT, class STREAMING-VIDEO (line 36, out of reach): Under class “VIDEO” of “WAN-EDGE”, it never sees a packet: no packet in that class matches it.',
		]);
		expect(checkedAgainst(result.config.platform, 'router')).toBe('Cisco’s IOS XE 17 QoS guides for routers');
		expect(checkedAgainst(result.config.platform, null)).toBeNull();
		expect(missingPolicy('X')).toBe('Policy-map “X” is not in the pasted configuration. Paste it too.');
	});

	it('simple: without a platform family, its checks wait for one', () => {
		const result = handle({ text: sample('simple').config, platform: 'auto' });
		if (result.kind !== 'analyzed') throw new Error(result.message);
		expect(result.checks.checks).toEqual([]);
		expect(result.checks.notChecked).toMatch(/not checked: choose the device above/);
	});

	it('complex: NX-OS reads match-all as match-any and a deny as a match', () => {
		const f = findings('complex');
		expect(f.config.platform).toBe('nxos');
		expect(f.classes).toEqual([['LEAF-IN', 'BACKUP', '“NETWORK-CONTROL”, “VOICE”, “VIDEO”, “STORAGE” and “MGMT” take all of its traffic first.']]);
		expect(f.lines).toEqual([]);
		expect(f.children).toEqual([]);
		expect(f.problems).toEqual([]);
		expect(f.notes).toEqual([21, 28]);
		expect(f.summary.counts).toEqual([{ key: 'covered', label: 'Never matches', n: 1 }]);
		expect(inventory(f.config)).toBe('1 policy-map with 8 classes');
	});

	it('complex: each try lands where its description says', () => {
		const t = tried('complex');
		expect(t.map((x) => x.path)).toEqual([['LEAF-IN:VIDEO'], ['LEAF-IN:MGMT'], ['LEAF-IN:STORAGE'], ['LEAF-IN:class-default'], ['LEAF-IN:MGMT']]);
		expect(t.map((x) => x.maybe)).toEqual([[], [], [], ['NETWORK-CONTROL'], ['NETWORK-CONTROL', 'VOICE', 'VIDEO']]);
		expect(t[1].words[0].note).toMatch(/deny line, which counts as a match/);
		expect(t[1].words[0].why).toContain('“30 deny ip any any”');
		expect(t[1].words[0].does).toEqual(['Sets QoS group to 2']);
		expect(t[4].words[0].maybe).toEqual([expect.stringMatching(/^“NETWORK-CONTROL”, “VOICE” and “VIDEO” might take it first\. /)]);
		// With the CoS left out, the classes that match by CoS cannot tell, and the page offers to set it.
		const config = parseQos(sample('complex').config);
		const noCos = decisionWords(classify(config, 'LEAF-IN', { family: 4, protocol: 6, src: parseAddress('203.0.113.5')!.value, dst: parseAddress('192.0.2.10')!.value, sport: 51000, dport: 443, dscp: 0 }));
		expect(noCos[0].needsCos).toBe(true);
		expect(noCos[0].maybe).toEqual(['“NETWORK-CONTROL”, “VOICE” and “VIDEO” might take it first. The packet’s CoS is not given.']);
	});

	it('complex: read on input, with no check failing', () => {
		const result = handle({ text: sample('complex').config, platform: 'auto' });
		if (result.kind !== 'analyzed') throw new Error(result.message);
		expect(result.config.attachments.map((a) => [a.interface, a.direction, a.policy])).toEqual([['Ethernet1/1', 'input', 'LEAF-IN']]);
		expect(result.checks).toEqual({ checks: [], unread: [], missing: [] });
		const backup = result.config.policyMaps.get('LEAF-IN')!.classes.find((c) => c.name === 'BACKUP')!;
		expect(backup.actions.map((a) => a.action)).toEqual([
			{ kind: 'set', field: 'qos-group', value: '1' },
			{ kind: 'police', cir: { unit: 'bps', value: 2e9 }, conform: 'transmit', violate: 'drop' },
		]);
	});

	it('every try names a policy of its sample, and descriptions use curly quotes', () => {
		for (const s of QOS_SAMPLES) {
			const config = parseQos(s.config);
			for (const t of s.tries) {
				expect(config.policyMaps.has(t.policy)).toBe(true);
				expect(t.description).not.toMatch(/['"]/);
			}
		}
	});
});

describe('QoS words and worker', () => {
	it('lists names', () => {
		expect(unlessWords(['BULK'])).toBe('unless “BULK” takes it first');
		expect(unlessWords(['A', 'B', 'C'])).toBe('unless “A”, “B” or “C” take it first');
		expect(names(['A'])).toBe('“A”');
		expect(names(['A', 'B'])).toBe('“A” and “B”');
		expect(names(['A', 'B', 'C'])).toBe('“A”, “B” and “C”');
	});

	it('says a clean paste is clean', () => {
		const config = parseQos('class-map match-any V\n match dscp ef\npolicy-map P\n class V\n  priority percent 10\n');
		expect(summaryOf(analyzeQos(config))).toEqual({ counts: [], clean: true, checksNotRun: false });
		expect(findingsText(config, analyzeQos(config), { checks: [], unread: [], missing: [] })).toBe(NO_FINDINGS);
	});

	it('the worker handler parses and analyzes', () => {
		const result = handle({ text: sample('simple').config, platform: 'auto' });
		expect(result.kind).toBe('analyzed');
		if (result.kind === 'analyzed') {
			expect(result.config.policyMaps.size).toBe(3);
			expect(result.config.policyMaps.get('WAN-EDGE')!.classes[0].actions).toEqual([{ line: 40, text: 'priority percent 10', action: { kind: 'priority', rate: { unit: 'percent', value: 10 } } }]);
		}
	});
});
