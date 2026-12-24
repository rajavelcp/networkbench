import { describe, expect, it } from 'vitest';
import { testPacket } from '../src/lib/acl/analyze';
import { boxContains } from '../src/lib/acl/space';
import { parseAddress } from '../src/lib/ip';
import { type Platform } from '../src/lib/platform';
import { type Criterion, parseQos } from '../src/lib/qos/cisco';
import { detectPlatform } from '../src/lib/platform';
import { type QosPacket, type Truth, classify, classifyClass, combine } from '../src/lib/qos/classify';

const ip = (s: string) => parseAddress(s)!.value;
const tcp = (dport: number, extra: Partial<QosPacket> = {}): QosPacket => ({ family: 4, protocol: 6, src: ip('192.0.2.10'), dst: ip('198.51.100.20'), sport: 50000, dport, dscp: 0, ...extra });
const tcp6 = (dport: number, extra: Partial<QosPacket> = {}): QosPacket => ({ family: 6, protocol: 6, src: ip('2001:db8::10'), dst: ip('2001:db8:1::20'), sport: 50000, dport, dscp: 0, ...extra });

// The class a packet falls into, by name.
const classOf = (text: string, policy: string, packet: QosPacket, platform: Platform | 'auto' = 'auto') => {
	const config = parseQos(text, platform);
	const r = classify(config, policy, packet);
	return { name: r.policy.classes[r.decided].name, maybe: r.maybe.map((i) => r.policy.classes[i].name), result: r };
};
const truthOf = (text: string, name: string, packet: QosPacket, platform: Platform | 'auto' = 'auto') => classifyClass(parseQos(text, platform), name, packet);

describe('reading class-maps and policy-maps', () => {
	it('tells NX-OS by “type qos”', () => {
		expect(detectPlatform('class-map type qos match-any VOICE\n  match dscp 46')).toBe('nxos');
		expect(detectPlatform('class-map match-any VOICE\n match dscp ef')).toBe('ios');
	});

	it('reads match-all as the IOS-XE default and match-any as the NX-OS one', () => {
		expect(parseQos('class-map VOICE\n match dscp ef', 'ios').classMaps.get('VOICE')!.mode).toBe('all');
		expect(parseQos('class-map type qos VOICE\n  match dscp 46', 'nxos').classMaps.get('VOICE')!.mode).toBe('any');
	});

	it('reads NX-OS match-all as match-any, as Cisco’s Nexus 9000 guide says, and says so', () => {
		const map = parseQos('class-map type qos match-all TWO\n  match dscp 46\n  match cos 5', 'nxos').classMaps.get('TWO')!;
		expect(map.mode).toBe('any');
		expect(map.notes[0]).toMatch(/not supported .* works as match-any/);
		expect(truthOf('class-map type qos match-all TWO\n  match dscp 46\n  match cos 5', 'TWO', tcp(443, { dscp: 46, cos: 0 }), 'nxos').truth).toBe('yes');
		expect(truthOf('class-map match-all TWO\n match dscp 46\n match cos 5', 'TWO', tcp(443, { dscp: 46, cos: 0 }), 'ios').truth).toBe('no');
	});

	it('reads values as each platform writes them', () => {
		const criterion = (text: string, platform: Platform) => parseQos(`class-map${platform === 'nxos' ? ' type qos' : ''} match-any C\n match ${text}`, platform).classMaps.get('C')!.matches[0].criterion;
		expect(criterion('dscp ef af41 cs1 10', 'ios')).toEqual({ kind: 'dscp', values: [8, 10, 34, 46], ipv4Only: false });
		expect(criterion('ip dscp ef', 'ios')).toEqual({ kind: 'dscp', values: [46], ipv4Only: true });
		expect(criterion('precedence critical 0', 'ios')).toEqual({ kind: 'precedence', values: [0, 5], ipv4Only: false });
		expect(criterion('dscp af21, af32', 'nxos')).toEqual({ kind: 'dscp', values: [18, 28], ipv4Only: false });
		expect(criterion('cos 4,5-6', 'nxos')).toEqual({ kind: 'cos', values: [4, 5, 6] });
		expect(criterion('precedence 1-2, 5-7', 'nxos')).toEqual({ kind: 'precedence', values: [1, 2, 5, 6, 7], ipv4Only: false });
		expect(criterion('precedence flash-override', 'nxos')).toEqual({ kind: 'precedence', values: [4], ipv4Only: false });
		const reason = (text: string, platform: Platform) => (criterion(text, platform) as Extract<Criterion, { kind: 'unknown' }>).reason;
		expect(reason('dscp 10-20', 'nxos')).toMatch(/range/);
		expect(reason('cos 4-6', 'ios')).toMatch(/range/);
		expect(reason('dscp 1 2 3 4 5 6 7 8 9', 'ios')).toMatch(/up to eight/);
		expect(reason('dscp 64', 'ios')).toMatch(/0 to 63/);
		expect(reason('cos inner 3', 'ios')).toMatch(/inner/);
		expect(reason('ip dscp 46', 'nxos')).toMatch(/without “ip”/);
		expect(reason('protocol http', 'ios')).toMatch(/NBAR/);
		expect(reason('qos-group 4', 'ios')).toMatch(/inside the device/);
		expect(reason('class-map X', 'nxos')).toMatch(/no “match class-map”/);
		expect(reason('any', 'nxos')).toMatch(/no “match any”/);
	});

	it('keeps policy classes in order, class-default last, and child policies', () => {
		const config = parseQos(`policy-map WAN
 class class-default
  fair-queue
 class VOICE
  priority percent 10
 class DATA
  service-policy DATA-CHILD`);
		expect(config.policyMaps.get('WAN')!.classes.map((c) => c.name)).toEqual(['VOICE', 'DATA', 'class-default']);
		expect(config.policyMaps.get('WAN')!.classes[1].child).toBe('DATA-CHILD');
		expect(parseQos('policy-map P\n class A').policyMaps.get('P')!.classes.map((c) => c.name)).toEqual(['A', 'class-default']);
	});

	it('skips other types, and names them when a policy uses one', () => {
		const text = `class-map type queuing match-any c-out-q1
  match qos-group 1
policy-map type queuing OUT
  class type queuing c-out-q1
policy-map type qos IN
  class c-out-q1`;
		const config = parseQos(text, 'nxos');
		expect(config.skipped.map((s) => s.line)).toEqual([1, 3]);
		expect(config.policyMaps.has('OUT')).toBe(false);
		expect(classifyClass(config, 'c-out-q1', tcp(443)).reason).toMatch(/type queuing class-map/);
	});
});

describe('matching one line', () => {
	const ios = (match: string, packet: QosPacket) => truthOf(`class-map C\n match ${match}`, 'C', packet, 'ios');

	it('matches DSCP and precedence in both families, “ip” only in IPv4', () => {
		expect(ios('dscp ef', tcp(443, { dscp: 46 })).truth).toBe('yes');
		expect(ios('dscp ef', tcp6(443, { dscp: 46 })).truth).toBe('yes');
		expect(ios('dscp ef', tcp(443, { dscp: 34 })).truth).toBe('no');
		expect(ios('ip dscp ef', tcp6(443, { dscp: 46 })).lines[0]).toMatchObject({ truth: 'no', reason: expect.stringMatching(/IPv4 packets only/) });
		expect(ios('precedence 5', tcp(443, { dscp: 46 })).truth).toBe('yes');
		expect(ios('precedence 5', tcp(443, { dscp: 39 })).truth).toBe('no');
		expect(ios('precedence 5', tcp6(443, { dscp: 46 })).lines[0]).toMatchObject({ truth: 'unknown', reason: expect.stringMatching(/IPv6/) });
	});

	it('cannot tell without the packet’s DSCP or CoS, or for an untagged frame', () => {
		expect(ios('dscp ef', tcp(443, { dscp: undefined })).lines[0]).toMatchObject({ truth: 'unknown', reason: 'The packet’s DSCP is not given.' });
		expect(ios('cos 5', tcp(443)).truth).toBe('unknown');
		expect(ios('cos 5', tcp(443, { cos: 'untagged' })).lines[0].reason).toMatch(/untagged/);
		expect(ios('cos 3 5', tcp(443, { cos: 5 })).truth).toBe('yes');
		expect(ios('cos 3 5', tcp(443, { cos: 0 })).truth).toBe('no');
	});

	it('turns a criterion round with “not”, leaving “cannot tell” as it is', () => {
		expect(ios('not dscp ef', tcp(443, { dscp: 46 })).truth).toBe('no');
		expect(ios('not dscp ef', tcp(443, { dscp: 0 })).truth).toBe('yes');
		expect(ios('not dscp ef', tcp(443, { dscp: undefined })).truth).toBe('unknown');
		expect(ios('any', tcp(443)).truth).toBe('yes');
	});

	it('combines lines as Kleene logic does', () => {
		expect(combine('any', ['unknown', 'yes'])).toBe('yes');
		expect(combine('any', ['unknown', 'no'])).toBe('unknown');
		expect(combine('all', ['unknown', 'no'])).toBe('no');
		expect(combine('all', ['unknown', 'yes'])).toBe('unknown');
		// A line it does not model still leaves the answer to the others where they settle it.
		const text = 'class-map match-any WEB\n match protocol http\n match dscp af21';
		expect(truthOf(text, 'WEB', tcp(80, { dscp: 18 })).truth).toBe('yes');
		expect(truthOf(text, 'WEB', tcp(80, { dscp: 0 })).truth).toBe('unknown');
	});
});

describe('access-group matches', () => {
	const IOS = `ip access-list extended VOICE-ACL
 permit udp any any range 16384 32767
 permit tcp any any eq 5060
ipv6 access-list VOICE6
 permit udp any any range 16384 32767
access-list 101 permit tcp any any eq 22
class-map match-any VOICE
 match access-group name VOICE-ACL
 match access-group name VOICE6
class-map SSH
 match access-group 101`;
	const udp = (dport: number, family: 4 | 6 = 4): QosPacket =>
		family === 4 ? { ...tcp(dport), protocol: 17 } : { ...tcp6(dport), protocol: 17 };

	it('on IOS-XE, matches the ACL’s permit lines, naming the one that matched', () => {
		const r = truthOf(IOS, 'VOICE', tcp(5060), 'ios');
		expect(r.truth).toBe('yes');
		expect(r.lines[0].acl?.list.entries[r.lines[0].acl.entry!].text).toBe('permit tcp any any eq 5060');
		expect(truthOf(IOS, 'VOICE', tcp(443), 'ios').truth).toBe('no');
		expect(truthOf(IOS, 'VOICE', udp(20000, 6), 'ios').truth).toBe('yes');
		// An IPv4 ACL never matches an IPv6 packet.
		expect(truthOf(IOS, 'VOICE', udp(20000, 6), 'ios').lines[0]).toMatchObject({ truth: 'no', reason: expect.stringMatching(/IPv4 access list/) });
		expect(truthOf(IOS, 'SSH', tcp(22), 'ios').truth).toBe('yes');
	});

	it('on IOS-XE, does not model an ACL with a deny or log line', () => {
		const deny = 'ip access-list extended A\n deny tcp any any eq 80\n permit tcp any any\nclass-map C\n match access-group name A';
		expect(truthOf(deny, 'C', tcp(443), 'ios').lines[0]).toMatchObject({ truth: 'unknown', reason: expect.stringMatching(/Catalyst 9000 .* Catalyst 9400/) });
		const log = 'ip access-list extended A\n permit tcp any any log\nclass-map C\n match access-group name A';
		expect(truthOf(log, 'C', tcp(443), 'ios').lines[0].reason).toMatch(/log/);
	});

	it('on NX-OS, counts a deny line as a match, as Cisco’s guide says', () => {
		const text = `ip access-list CRITICAL
  10 deny tcp any any eq 22
class-map type qos match-any C
  match access-group name CRITICAL`;
		expect(truthOf(text, 'C', tcp(22), 'nxos').lines[0]).toMatchObject({ truth: 'yes', reason: expect.stringMatching(/ignored/) });
		expect(truthOf(text, 'C', tcp(80), 'nxos').truth).toBe('no');
		// An explicit deny-all makes the ACL match every packet.
		const all = 'ip access-list A\n  10 permit tcp any any eq 443\n  20 deny ip any any\nclass-map type qos match-any C\n  match access-group name A';
		expect(truthOf(all, 'C', { ...tcp(9), protocol: 47 }, 'nxos').truth).toBe('yes');
	});

	it('cannot tell where an ACL line is conditional, missing or written in another case', () => {
		const cond = 'ip access-list extended A\n permit tcp any any eq 443 dscp ef\nclass-map C\n match access-group name A';
		expect(truthOf(cond, 'C', tcp(443, { dscp: undefined }), 'ios').lines[0].reason).toMatch(/dscp ef/);
		expect(truthOf(cond, 'C', tcp(443, { dscp: 46 }), 'ios').truth).toBe('yes');
		expect(truthOf(cond, 'C', tcp(443, { dscp: 0 }), 'ios').truth).toBe('no');
		expect(truthOf('class-map C\n match access-group name NOPE', 'C', tcp(443)).lines[0].reason).toMatch(/not in the pasted configuration/);
		expect(truthOf('ip access-list extended web\n permit tcp any any\nclass-map C\n match access-group name WEB', 'C', tcp(443)).lines[0].reason).toMatch(/case-sensitive/);
	});

	it('cannot tell when only an IPv6 ACL’s hidden neighbor discovery line matches', () => {
		const text = 'ipv6 access-list V6\n permit tcp any any eq 443\nclass-map C\n match access-group name V6';
		const ns: QosPacket = { family: 6, protocol: 58, src: ip('fe80::1'), dst: ip('ff02::1:ff00:10'), icmpType: 135, icmpCode: 0, dscp: 0 };
		expect(truthOf(text, 'C', ns, 'ios').lines[0]).toMatchObject({ truth: 'unknown', reason: expect.stringMatching(/neighbor discovery/) });
	});
});

describe('nested classes and policies', () => {
	const TEXT = `class-map match-all VOICE-RTP
 match dscp ef
 match access-group name RTP
class-map match-any REALTIME
 match class-map VOICE-RTP
 match dscp cs5
class-map match-any LOOP
 match class-map LOOP
ip access-list extended RTP
 permit udp any any range 16384 32767
policy-map CHILD
 class REALTIME
policy-map WAN
 class MISSING
 class REALTIME
 class LOOP
 class class-default
  service-policy CHILD`;
	const rtp = (dscp: number): QosPacket => ({ ...tcp(20000), protocol: 17, dport: 20000, dscp });

	it('evaluates a nested class-map, and refuses one that contains itself', () => {
		expect(truthOf(TEXT, 'REALTIME', rtp(46)).truth).toBe('yes');
		expect(truthOf(TEXT, 'REALTIME', rtp(40)).truth).toBe('yes');
		expect(truthOf(TEXT, 'REALTIME', tcp(443, { dscp: 46 })).truth).toBe('no');
		expect(truthOf(TEXT, 'LOOP', rtp(0)).lines[0].reason).toMatch(/contains itself/);
	});

	it('takes the first class that surely matches, naming earlier ones that might', () => {
		const voice = classOf(TEXT, 'WAN', rtp(46));
		expect(voice.name).toBe('REALTIME');
		expect(voice.maybe).toEqual(['MISSING']);
		expect(voice.result.steps[0].reason).toMatch(/“MISSING” is not in the pasted configuration/);
		const other = classOf(TEXT, 'WAN', tcp(443));
		expect(other.name).toBe('class-default');
		expect(other.maybe).toEqual(['MISSING', 'LOOP']);
		// class-default's child policy classifies the packet again.
		expect(other.result.child!.policy.name).toBe('CHILD');
		expect(other.result.child!.policy.classes[other.result.child!.decided].name).toBe('class-default');
	});

	it('cannot tell for an empty class-map, and names a missing child policy', () => {
		expect(truthOf('class-map EMPTY', 'EMPTY', tcp(443)).reason).toMatch(/no match lines/);
		expect(classOf('class-map match-any A\n match dscp 0\npolicy-map P\n class A\n  service-policy GONE', 'P', tcp(443)).result.childProblem).toMatch(/GONE/);
	});
});

// --- Random cross-checks

function rng(seed: number) {
	return () => {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		return seed / 0x7fffffff;
	};
}

describe('classification agrees with an independent reading', () => {
	// Leaves as data, written out as config, and evaluated here without the engine's reader.
	type Leaf =
		| { kind: 'dscp'; words: string[]; values: number[]; ipv4Only: boolean }
		| { kind: 'precedence'; words: string[]; values: number[]; ipv4Only: boolean }
		| { kind: 'cos'; words: string[]; values: number[] }
		| { kind: 'any' }
		| { kind: 'class'; index: number }
		| { kind: 'unmodelled' };
	interface Line {
		not: boolean;
		leaf: Leaf;
	}
	const DSCP_WORDS: [string, number][] = [['ef', 46], ['46', 46], ['af41', 34], ['cs1', 8], ['default', 0], ['40', 40]];
	const PREC_WORDS: [string, number][] = [['critical', 5], ['5', 5], ['0', 0], ['routine', 0], ['1', 1]];
	const COS_WORDS: [string, number][] = [['0', 0], ['3', 3], ['5', 5]];
	const DSCPS = [0, 8, 34, 40, 46, undefined];
	const COSES: (number | 'untagged' | undefined)[] = [0, 3, 5, 'untagged', undefined];

	const packets: QosPacket[] = [];
	for (const family of [4, 6] as const) for (const dscp of DSCPS) for (const cos of COSES) packets.push(family === 4 ? tcp(443, { dscp, cos }) : tcp6(443, { dscp, cos }));

	function expected(platform: Platform, lines: Line[][], modes: ('any' | 'all')[], i: number, p: QosPacket): Truth {
		const truths = lines[i].map(({ not, leaf }): Truth => {
			let t: Truth;
			switch (leaf.kind) {
				case 'any':
					t = 'yes';
					break;
				case 'unmodelled':
					t = 'unknown';
					break;
				case 'class':
					t = expected(platform, lines, modes, leaf.index, p);
					break;
				case 'cos':
					t = typeof p.cos !== 'number' ? 'unknown' : leaf.values.includes(p.cos) ? 'yes' : 'no';
					break;
				default:
					if (leaf.ipv4Only && p.family === 6) t = 'no';
					else if (leaf.kind === 'precedence' && p.family === 6) t = 'unknown';
					else if (p.dscp === undefined) t = 'unknown';
					else t = leaf.values.includes(leaf.kind === 'dscp' ? p.dscp : Math.floor(p.dscp / 8)) ? 'yes' : 'no';
			}
			return not ? (t === 'yes' ? 'no' : t === 'no' ? 'yes' : 'unknown') : t;
		});
		const mode = platform === 'nxos' ? 'any' : modes[i];
		if (!truths.length) return 'unknown';
		return mode === 'any' ? (truths.includes('yes') ? 'yes' : truths.every((t) => t === 'no') ? 'no' : 'unknown') : truths.includes('no') ? 'no' : truths.every((t) => t === 'yes') ? 'yes' : 'unknown';
	}

	for (const platform of ['ios', 'nxos'] as const) {
		it(`on 300 random ${platform === 'ios' ? 'IOS-XE' : 'NX-OS'} policies`, () => {
			const next = rng(platform === 'ios' ? 20261214 : 7);
			const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
			const some = <T,>(list: [string, T][]) => {
				const chosen = list.filter(() => next() < 0.4);
				return chosen.length ? chosen : [pick(list)];
			};
			const count = { nested: 0, not: 0, yes: 0, no: 0, unknown: 0, maybe: 0 };
			for (let n = 0; n < 300; n++) {
				const classes = 2 + Math.floor(next() * 4);
				const lines: Line[][] = [];
				const modes: ('any' | 'all')[] = [];
				for (let i = 0; i < classes; i++) {
					modes.push(next() < 0.5 ? 'any' : 'all');
					lines.push(
						Array.from({ length: 1 + Math.floor(next() * 3) }, (): Line => {
							const r = next();
							let leaf: Leaf;
							if (r < 0.3) {
								const w = some(DSCP_WORDS);
								leaf = { kind: 'dscp', words: w.map(([s]) => s), values: w.map(([, v]) => v), ipv4Only: platform === 'ios' && next() < 0.3 };
							} else if (r < 0.5) {
								const w = some(PREC_WORDS);
								leaf = { kind: 'precedence', words: w.map(([s]) => s), values: w.map(([, v]) => v), ipv4Only: platform === 'ios' && next() < 0.3 };
							} else if (r < 0.7) {
								const w = some(COS_WORDS);
								leaf = { kind: 'cos', words: w.map(([s]) => s), values: w.map(([, v]) => v) };
							} else if (r < 0.75 && platform === 'ios') leaf = { kind: 'any' };
							else if (r < 0.9 && platform === 'ios' && i > 0) leaf = { kind: 'class', index: Math.floor(next() * i) };
							else leaf = { kind: 'unmodelled' };
							return { not: (leaf.kind === 'dscp' || leaf.kind === 'precedence' || leaf.kind === 'cos' || platform === 'ios') && next() < 0.2, leaf };
						}),
					);
				}
				const sep = platform === 'nxos' ? ', ' : ' ';
				const text = lines
					.map((ls, i) => {
						const head = `class-map${platform === 'nxos' ? ' type qos' : ''}${next() < 0.3 ? '' : ` match-${modes[i]}`} C${i}`;
						if (head.endsWith(` C${i}`) && !head.includes('match-')) modes[i] = platform === 'nxos' ? 'any' : 'all';
						const body = ls.map(({ not, leaf }) => {
							const prefix = ` match ${not ? 'not ' : ''}`;
							switch (leaf.kind) {
								case 'any':
									return `${prefix}any`;
								case 'class':
									return `${prefix}class-map C${leaf.index}`;
								case 'unmodelled':
									return `${prefix}qos-group 3`;
								default:
									return `${prefix}${'ipv4Only' in leaf && leaf.ipv4Only ? 'ip ' : ''}${leaf.kind} ${leaf.words.join(sep)}`;
							}
						});
						return [head, ...body].join('\n');
					})
					.join('\n');
				const policy = `policy-map${platform === 'nxos' ? ' type qos' : ''} P\n${lines.map((_, i) => ` class C${i}`).join('\n')}`;
				const config = parseQos(`${text}\n${policy}`, platform);
				count.nested += lines.flat().filter((l) => l.leaf.kind === 'class').length;
				count.not += lines.flat().filter((l) => l.not).length;
				for (const p of packets) {
					const r = classify(config, 'P', p);
					const truths = lines.map((_, i) => expected(platform, lines, modes, i, p));
					const first = truths.indexOf('yes');
					const context = `${text}\n${JSON.stringify({ ...p, src: undefined, dst: undefined })}`;
					expect(r.decided, context).toBe(first < 0 ? classes : first);
					expect(r.maybe, context).toEqual(truths.flatMap((t, i) => (t === 'unknown' && (first < 0 || i < first) ? [i] : [])));
					for (const t of truths) count[t]++;
					if (r.maybe.length) count.maybe++;
				}
			}
			if (platform === 'ios') expect(count.nested, 'nested classes').toBeGreaterThan(150);
			expect(count.not, 'lines with not').toBeGreaterThan(150);
			for (const t of ['yes', 'no', 'unknown', 'maybe'] as const) expect(count[t], t).toBeGreaterThan(1000);
		});
	}

	it('matches an access-group as the ACL analyzer reads the ACL', () => {
		// IOS-XE takes permit-only lists; NX-OS any list, every line of it a match.
		const next = rng(99);
		const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
		const ADDRESSES = ['any', 'host 10.0.0.1', '10.0.0.0 0.0.0.1', '10.0.0.2 0.0.0.1'];
		const PORTS = ['', 'eq 22', 'range 20 23', 'gt 79', 'neq 22'];
		const MARKS = ['', '', '', 'dscp ef', 'precedence 5'];
		const UNIVERSE = ['10.0.0.0', '10.0.0.1', '10.0.0.2', '10.0.0.3'].map(ip);
		const probes: QosPacket[] = [];
		for (const src of UNIVERSE)
			for (const dst of UNIVERSE)
				for (const dport of [0, 20, 22, 23, 79, 80])
					for (const dscp of [0, 40, 46]) {
						probes.push({ family: 4, protocol: 6, src, dst, sport: 1000, dport, dscp });
						probes.push({ family: 4, protocol: 17, src, dst, sport: 1000, dport, dscp });
					}
		let yes = 0;
		let denyMatches = 0;
		for (let n = 0; n < 200; n++) {
			const platform: Platform = n % 2 ? 'nxos' : 'ios';
			const lines = Array.from({ length: 1 + Math.floor(next() * 4) }, () => {
				const proto = pick(['ip', 'tcp', 'udp']);
				const action = platform === 'ios' ? 'permit' : pick(['permit', 'deny']);
				return [action, proto, pick(ADDRESSES), pick(ADDRESSES), proto === 'ip' ? '' : pick(PORTS), pick(MARKS)].filter(Boolean).join(' ');
			});
			const text = `ip access-list extended R\n${lines.map((l) => ` ${l}`).join('\n')}\nclass-map${platform === 'nxos' ? ' type qos' : ''} match-any C\n match access-group name R`;
			const config = parseQos(text, platform);
			const acl = config.acls[0];
			for (const p of probes) {
				const r = classifyClass(config, 'C', p).lines[0];
				// Independently: whether any line's boxes hold the packet, by brute force.
				const point = { proto: p.protocol, src: p.src, dst: p.dst, sport: p.sport!, dport: p.dport!, icmp: 0, est: 0, dscp: p.dscp!, cos: 0 };
				const hit = acl.entries.find((e) => !e.implicit && e.boxes!.some((b) => boxContains(b, point)));
				expect(r.truth, `${text}\n${JSON.stringify({ ...p, src: String(p.src), dst: String(p.dst) })}`).toBe(hit ? 'yes' : 'no');
				if (platform === 'ios') expect(r.truth === 'yes').toBe(acl.entries[testPacket(acl, p).decided].action === 'permit' && !acl.entries[testPacket(acl, p).decided].implicit);
				if (hit) yes++;
				if (hit?.action === 'deny') denyMatches++;
			}
		}
		expect(yes).toBeGreaterThan(5000);
		expect(denyMatches, 'NX-OS deny lines that match').toBeGreaterThan(1000);
	});
});
