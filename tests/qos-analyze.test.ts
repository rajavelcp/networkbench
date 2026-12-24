import { describe, expect, it } from 'vitest';
import { boxContains } from '../src/lib/acl/space';
import { parseAddress } from '../src/lib/ip';
import type { Platform } from '../src/lib/platform';
import { analyzeQos } from '../src/lib/qos/analyze';
import { parseQos } from '../src/lib/qos/cisco';
import { type ClassResult, type QosPacket, type Truth, classifyClass, combine } from '../src/lib/qos/classify';
import { classSets } from '../src/lib/qos/sets';

// The random cross-check takes seconds, more when other test files run beside it.
const SLOW = 60_000;

const ip = (s: string) => parseAddress(s)!.value;
const statusOf = (text: string, policy = 'P', platform: Platform | 'auto' = 'auto') =>
	analyzeQos(parseQos(text, platform))
		.policies.get(policy)!
		.map((f) => `${f.name} ${f.status}${f.by.length ? ` by ${f.by.join(',')}` : ''}`);

describe('classes that never match', () => {
	it('finds a class earlier classes take all of, in both families', () => {
		const text = `class-map match-any REALTIME
 match precedence 5
class-map match-any EF4
 match ip dscp ef
class-map match-any EF
 match dscp ef
policy-map P
 class REALTIME
 class EF4
 class EF`;
		// Precedence 5 surely takes IPv4 EF; for IPv6 Cisco does not say what precedence means, so
		// plain "dscp ef" may still be reached by IPv6 packets.
		expect(statusOf(text)).toEqual(['REALTIME ok', 'EF4 covered by 0', 'EF ok', 'class-default ok']);
	});

	it('finds that an NX-OS deny-all in a QoS ACL takes every packet of its family', () => {
		const text = `ip access-list CRITICAL
  10 permit tcp any any eq 443
  20 deny ip any any
ip access-list WEB
  10 permit tcp any any eq 80
class-map type qos match-any CRITICAL
  match access-group name CRITICAL
class-map type qos match-any WEB
  match access-group name WEB
policy-map type qos P
  class CRITICAL
  class WEB`;
		expect(statusOf(text, 'P', 'nxos')).toEqual(['CRITICAL ok', 'WEB covered by 0', 'class-default ok']);
		const notes = analyzeQos(parseQos(text, 'nxos')).notes.map((n) => n.message);
		expect(notes).toContainEqual(expect.stringMatching(/“20 deny ip any any”.*matches like a permit/));
	});

	it('finds a class that matches no packet, naming the lines that cannot hold together', () => {
		const text = `ip access-list extended V4
 permit ip any any
ipv6 access-list V6
 permit ipv6 any any
class-map match-all TWO-DSCP
 match dscp ef
 match dscp af41
class-map match-all TWO-FAMILIES
 match cos 5
 match access-group name V4
 match access-group name V6
class-map match-any NOTHING
 match not any
policy-map P
 class TWO-DSCP
 class TWO-FAMILIES
 class NOTHING`;
		const findings = analyzeQos(parseQos(text, 'ios')).policies.get('P')!;
		expect(findings.map((f) => f.status)).toEqual(['empty', 'empty', 'empty', 'ok']);
		expect(findings[0].conflict!.map((l) => l.text)).toEqual(['match dscp ef', 'match dscp af41']);
		expect(findings[1].conflict!.map((l) => l.text)).toEqual(['match access-group name V4', 'match access-group name V6']);
		expect(findings[2].conflict!.map((l) => l.text)).toEqual(['match not any']);
	});

	it('finds class-default never reached when an earlier class takes everything', () => {
		expect(statusOf('class-map match-any ALL\n match any\npolicy-map P\n class ALL')).toEqual(['ALL ok', 'class-default covered by 0']);
	});

	it('does not count a class that cannot tell as taking traffic', () => {
		const text = `class-map match-any NBAR
 match protocol http
class-map match-any WEB
 match dscp af21
policy-map P
 class NBAR
 class WEB`;
		expect(statusOf(text)).toEqual(['NBAR ok', 'WEB ok', 'class-default ok']);
	});

	it('merges a class entered twice in a policy-map, as the device does', () => {
		const config = parseQos('policy-map P\n class A\n  priority\n class B\n class A\n  service-policy C');
		expect(config.policyMaps.get('P')!.classes.map((c) => [c.name, c.child])).toEqual([
			['A', 'C'],
			['B', undefined],
			['class-default', undefined],
		]);
	});
});

describe('match lines that change nothing', () => {
	const lines = (text: string, platform: Platform | 'auto' = 'auto') => analyzeQos(parseQos(text, platform)).lines.map((l) => `${l.classMap}: ${l.line.text}`);

	it('finds a line another line already covers in a match-any class', () => {
		expect(lines('class-map match-any RT\n match ip precedence 5\n match ip dscp ef')).toEqual(['RT: match ip dscp ef']);
		// Without "ip", IPv6 EF is surely in the class only through "dscp ef".
		expect(lines('class-map match-any RT\n match precedence 5\n match dscp ef')).toEqual([]);
	});

	it('finds a line a match-all class does not need', () => {
		expect(lines('class-map match-all VOICE\n match ip dscp ef\n match ip precedence 5')).toEqual(['VOICE: match ip precedence 5']);
		expect(lines('class-map match-all C\n match cos 5\n match cos 3 5')).toEqual(['C: match cos 3 5']);
	});

	it('reads NX-OS match-all as match-any here too', () => {
		expect(lines('class-map type qos match-all C\n  match dscp 46\n  match dscp 46, 34', 'nxos')).toEqual(['C: match dscp 46']);
	});
});

describe('child classes', () => {
	it('finds a child class that never sees traffic under its parent class', () => {
		const text = `class-map match-any VOICE
 match dscp ef
class-map match-any VIDEO
 match dscp af41
policy-map CHILD
 class VOICE
 class VIDEO
policy-map P
 class VOICE
  service-policy CHILD`;
		const a = analyzeQos(parseQos(text, 'ios'));
		// VIDEO sees no EF packet at all; class-default none either, as the child's VOICE takes
		// every EF packet first.
		expect(a.children).toEqual([
			{ parent: 'P', parentClass: 0, child: 'CHILD', childClass: 1, by: [] },
			{ parent: 'P', parentClass: 0, child: 'CHILD', childClass: 2, by: [0] },
		]);
		const under = analyzeQos(parseQos(`${text}\npolicy-map Q\n class VIDEO\n  service-policy CHILD`, 'ios'));
		expect(under.children.filter((c) => c.parent === 'Q').map((c) => c.childClass)).toEqual([0, 2]);
	});
});

describe('references and notes', () => {
	const TEXT = `class-map match-any A
 match class-map b
 match access-group name web
 match class-map LOOP
 match protocol http
class-map match-any LOOP
 match class-map LOOP
class-map match-any B
 match dscp ef
class-map EMPTY
ip access-list extended WEB
 permit tcp any any eq 80
ip access-list extended DENY
 deny tcp any any eq 22
 permit ip any any
class-map match-any D
 match access-group name DENY
class-map type queuing Q1
 match qos-group 1
policy-map P
 class A
 class Q1
 class MISSING
  service-policy GONE
 class EMPTY`;

	it('names each reference it cannot read, once, with its line', () => {
		const a = analyzeQos(parseQos(TEXT, 'ios'));
		expect(a.problems.map((p) => [p.line, p.message])).toEqual([
			[22, 'Class-map “Q1” is a type queuing class-map, not a type qos one.'],
			[23, 'Class-map “MISSING” is not in the pasted configuration. Paste it too.'],
			[23, 'Policy-map “GONE” is not in the pasted configuration.'],
			[2, 'Class-map “b” is not in the pasted configuration; “B” is, but names are case-sensitive.'],
			[3, 'Access list “web” is not in the pasted configuration; “WEB” is, but names are case-sensitive.'],
			[10, 'Class-map “EMPTY” has no match lines, and Cisco’s documents do not say what an empty class matches.'],
			[7, 'Class-map “LOOP” contains itself through “match class-map”.'],
		]);
	});

	it('notes lines read from Cisco’s documents a particular way', () => {
		const ios = analyzeQos(parseQos(TEXT, 'ios')).notes.map((n) => [n.line, n.message]);
		expect(ios).toContainEqual([5, expect.stringMatching(/NBAR/)]);
		expect(ios).toContainEqual([17, expect.stringMatching(/deny line .* Catalyst 9000/)]);
		const nx = analyzeQos(parseQos('class-map type qos match-all C\n  match dscp 46', 'nxos')).notes.map((n) => n.message);
		expect(nx).toEqual([expect.stringMatching(/match-all is not supported/)]);
	});
});

// --- Random cross-check against the classifier

function rng(seed: number) {
	return () => {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		return seed / 0x7fffffff;
	};
}

describe('the findings agree with classifying every packet', () => {
	// The boundaries every random line uses. DSCP: default (0), precedence 0 alone (1), cs1 (8),
	// precedence 1 alone (9), none of them (20), af41 (34), precedence 4 alone (35), 40, precedence
	// 5 alone (41) and ef (46). CoS: 0, 3, 5, another (1) and untagged. Addresses .0 to .3 and
	// ports either side of each test, and an address no line names but "any".
	const DSCPS = [0, 1, 8, 9, 20, 34, 35, 40, 41, 46];
	const COSES: (number | 'untagged')[] = [0, 1, 3, 5, 'untagged'];
	// .9 is an address no line names but "any".
	const V4 = ['10.0.0.0', '10.0.0.1', '10.0.0.2', '10.0.0.3', '10.0.0.9'];
	const V6 = ['2001:db8::', '2001:db8::1', '2001:db8::2', '2001:db8::3', '2001:db8::9'];
	// Besides TCP and UDP: ICMP echo, ICMPv6 echo and the neighbor discovery messages the hidden
	// lines of an IPv6 ACL permit, and GRE for every other protocol.
	const packets: QosPacket[] = [];
	for (const family of [4, 6] as const)
		for (const src of family === 4 ? V4 : V6)
			for (const dscp of DSCPS)
				for (const cos of COSES) {
					const base = { family, src: ip(src), dst: ip(family === 4 ? '192.0.2.1' : '2001:db8:9::1'), dscp, cos };
					for (const dport of [0, 22, 23, 80]) for (const protocol of [6, 17]) packets.push({ ...base, protocol, sport: 1000, dport });
					for (const icmpType of family === 4 ? [8] : [128, 135, 136]) packets.push({ ...base, protocol: family === 4 ? 1 : 58, icmpType, icmpCode: 0 });
					packets.push({ ...base, protocol: 47 });
				}
	// A packet as a point in the boxes, as the ACL analyzer's packet test writes it.
	const pointOf = (p: QosPacket) => {
		const ported = p.protocol === 6 || p.protocol === 17;
		const icmp = p.protocol === 1 || p.protocol === 58;
		return {
			proto: p.protocol,
			src: p.src,
			dst: p.dst,
			sport: ported ? p.sport! : 0,
			dport: ported ? p.dport! : 0,
			icmp: icmp ? p.icmpType! * 256 + (p.icmpCode ?? 0) : 0,
			est: 0,
			dscp: p.dscp!,
			cos: p.cos === 'untagged' ? 8 : (p.cos as number),
		};
	};

	const ADDRESSES: Record<4 | 6, string[]> = {
		4: ['any', 'host 10.0.0.1', '10.0.0.0 0.0.0.1', '10.0.0.2 0.0.0.1'],
		6: ['any', 'host 2001:db8::1', '2001:db8::/127', '2001:db8::2/127'],
	};
	const PORTS = ['', 'eq 22', 'range 20 23', 'gt 79', 'neq 22'];

	function randomText(next: () => number, platform: Platform) {
		const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
		const nx = platform === 'nxos';
		const acl = (name: string, family: 4 | 6) => {
			const lines = Array.from({ length: 1 + Math.floor(next() * 3) }, () => {
				const proto = pick(['ip', 'tcp', 'udp']);
				const action = nx ? pick(['permit', 'permit', 'deny']) : next() < 0.1 ? 'deny' : 'permit';
				const words = [action, proto === 'ip' && family === 6 ? 'ipv6' : proto, pick(ADDRESSES[family]), 'any', proto === 'ip' ? '' : pick(PORTS), next() < 0.25 ? pick(['dscp ef', 'dscp 41', family === 4 ? 'precedence 4' : 'dscp af41', 'time-range WORK']) : ''];
				return ` ${words.filter(Boolean).join(' ')}`;
			});
			return [family === 4 ? `ip access-list extended ${name}` : `ipv6 access-list ${name}`, ...lines].join('\n');
		};
		const dscpWords = ['ef', '46', 'af41', 'cs1', 'default', '40'];
		const precWords = ['critical', '5', '0', '1', '4'];
		const values = (words: string[]) => {
			const chosen = words.filter(() => next() < 0.3);
			return (chosen.length ? chosen : [pick(words)]).join(nx ? ', ' : ' ');
		};
		const classes = 2 + Math.floor(next() * 4);
		const maps: string[] = [];
		for (let i = 0; i < classes; i++) {
			const mode = pick(['', ' match-any', ' match-all']);
			const lines = Array.from({ length: 1 + Math.floor(next() * 3) }, () => {
				const r = next();
				const ip4 = !nx && next() < 0.3 ? 'ip ' : '';
				const notWord = next() < 0.2 ? 'not ' : '';
				if (r < 0.2) return ` match ${notWord}${ip4}dscp ${values(dscpWords)}`;
				if (r < 0.32) return ` match ${notWord}${ip4}precedence ${values(precWords)}`;
				if (r < 0.47) return ` match ${notWord}cos ${values(['0', '3', '5'])}`;
				if (r < 0.7) return ` match ${nx ? '' : notWord}access-group name ${pick(['R4', 'R6', 'R4', 'R6', 'GONE'])}`;
				if (!nx && r < 0.85 && i > 0) return ` match ${notWord}class-map C${Math.floor(next() * i)}`;
				if (!nx && r < 0.9) return ` match ${notWord}any`;
				return ` match ${notWord}qos-group 3`;
			});
			maps.push([`class-map${nx ? ' type qos' : ''}${mode} C${i}`, ...lines].join('\n'));
		}
		const order = Array.from({ length: classes }, (_, i) => i).filter(() => next() < 0.8);
		const childOrder = Array.from({ length: classes }, (_, i) => i).filter(() => next() < 0.6);
		const withChild = order.length ? pick(order) : -1;
		const pm = nx ? 'policy-map type qos' : 'policy-map';
		const policy = [`${pm} P`, ...order.flatMap((i) => [` class C${i}`, ...(i === withChild ? ['  service-policy Q'] : [])])].join('\n');
		const child = [`${pm} Q`, ...childOrder.map((i) => ` class C${i}`)].join('\n');
		return [acl('R4', 4), acl('R6', 6), ...maps, policy, child].join('\n');
	}

	// Every way a packet's unknown lines can turn out: lines naming the same thing turn out alike,
	// and CoS or precedence lines follow one value (or none) between them.
	const resolutions = (lines: ClassResult['lines']): Truth[][] => {
		const thing = ({ line: { criterion: c, text } }: ClassResult['lines'][number]) =>
			c.kind === 'cos' || c.kind === 'precedence' ? c.kind : c.kind === 'unknown' ? text.replace('match not ', 'match ') : JSON.stringify(c);
		const things = [...new Set(lines.filter((l) => l.truth === 'unknown').map(thing))];
		let picks: Map<string, number>[] = [new Map()];
		for (const t of things) {
			const values = t === 'cos' || t === 'precedence' ? [-1, 0, 1, 2, 3, 4, 5, 6, 7] : [0, 1];
			picks = picks.flatMap((p) => values.map((v) => new Map([...p, [t, v]])));
		}
		return picks.map((p) =>
			lines.map((l): Truth => {
				if (l.truth !== 'unknown') return l.truth;
				const v = p.get(thing(l))!;
				const c = l.line.criterion;
				const holds = c.kind === 'cos' || c.kind === 'precedence' ? c.values.includes(v) : v === 1;
				return holds !== l.line.not ? 'yes' : 'no';
			}),
		);
	};

	// Whether class i of a policy may get the packet: it may match, and no earlier class surely does.
	const reaches = (t: Truth[], i: number) => t[i] !== 'no' && t.slice(0, i).every((x) => x !== 'yes');
	const show = (p: QosPacket) => JSON.stringify({ ...p, src: String(p.src), dst: String(p.dst) });

	for (const platform of ['ios', 'nxos'] as const) {
		it(
			`on 100 random ${platform === 'ios' ? 'IOS-XE' : 'NX-OS'} configurations`,
			() => {
				const next = rng(platform === 'ios' ? 314 : 2718);
				const count = { covered: 0, empty: 0, ok: 0, line: 0, child: 0, tooComplex: 0 };
				for (let n = 0; n < 100; n++) {
					const text = randomText(next, platform);
					const config = parseQos(text, platform);
					const analysis = analyzeQos(config);
					// Every class-map's result for every packet, classified once.
					const table = new Map<string, ClassResult[]>();
					const resultsOf = (name: string) => {
						let r = table.get(name);
						if (!r) table.set(name, (r = packets.map((p) => classifyClass(config, name, p))));
						return r;
					};
					const policyTruths = (policy: string) => {
						const classes = config.policyMaps.get(policy)!.classes.map((c) => resultsOf(c.name));
						return packets.map((_, k) => classes.map((c) => c[k].truth));
					};
					const P = policyTruths('P');
					const Q = policyTruths('Q');

					// The sets hold exactly what the classifier says, class by class.
					for (const name of config.classMaps.keys()) {
						const sets = classSets(config, name);
						const results = resultsOf(name);
						packets.forEach((p, k) => {
							const point = pointOf(p);
							const t = results[k].truth;
							const b = sets[p.family];
							const sure = b.sure.some((x) => boxContains(x, point));
							const maybe = b.maybe.some((x) => boxContains(x, point));
							if (sure !== (t === 'yes') || maybe !== (t !== 'no')) expect({ sure, maybe }, `${text}\n${name} ${show(p)}`).toEqual({ sure: t === 'yes', maybe: t !== 'no' });
						});
					}

					// A policy class is covered or empty exactly when no packet can reach it.
					for (const [policy, truths] of [['P', P], ['Q', Q]] as const) {
						analysis.policies.get(policy)!.forEach((f, i) => {
							const context = `${text}\n${policy} class ${f.name}: ${f.status}`;
							if (f.status === 'too complex') {
								count.tooComplex++;
								return;
							}
							const empty = truths.every((t) => t[i] === 'no');
							const unreached = truths.every((t) => !reaches(t, i));
							expect(f.status === 'empty', context).toBe(empty);
							expect(f.status === 'covered', context).toBe(!empty && unreached);
							count[f.status === 'covered' ? 'covered' : f.status === 'empty' ? 'empty' : 'ok']++;
							if (f.conflict) {
								// The named lines alone, all of them required, match no packet.
								const lines = f.conflict.map((l) => resultsOf(f.name).map((r) => r.lines.find((x) => x.line === l)!.truth));
								expect(packets.every((_, k) => combine('all', lines.map((l) => l[k])) === 'no'), context).toBe(true);
							}
						});
					}

					// A line is said to change nothing only when removing it changes no packet's answer,
					// whatever the lines that cannot tell turn out to match; and always, when every line tells.
					for (const map of config.classMaps.values()) {
						if (map.matches.length < 2 || analysis.tooComplex.includes(map.name)) continue;
						const results = resultsOf(map.name);
						// Packets whose lines come out alike have the same resolutions.
						const answers = [...new Map(results.map((r) => [r.lines.map((l) => l.truth).join(), r.lines])).values()].flatMap(resolutions);
						const known = results.every((r) => r.lines.every((l) => l.truth !== 'unknown'));
						map.matches.forEach((m, k) => {
							const unchanged = answers.every((a) => combine(map.mode, a.filter((_, j) => j !== k)) === combine(map.mode, a));
							const found = analysis.lines.some((l) => l.classMap === map.name && l.line === m);
							const context = `${text}\n${map.name}: ${m.text}`;
							if (known) expect(found, context).toBe(unchanged);
							else if (found) expect(unchanged, context).toBe(true);
							if (found) count.line++;
						});
					}

					// A child class never sees traffic under its parent class exactly when no packet
					// that may reach the parent class may reach it.
					const parent = config.policyMaps.get('P')!.classes.findIndex((c) => c.child === 'Q');
					const pf = analysis.policies.get('P')!;
					const qf = analysis.policies.get('Q')!;
					if (parent >= 0 && pf[parent].status === 'ok')
						qf.forEach((f, k) => {
							if (f.status !== 'ok') return;
							const unreached = packets.every((_, x) => !(reaches(P[x], parent) && reaches(Q[x], k)));
							const found = analysis.children.some((c) => c.parentClass === parent && c.childClass === k);
							expect(found, `${text}\nunder P class ${parent}, Q class ${k}`).toBe(unreached);
							if (found) count.child++;
						});
				}
				expect(count.tooComplex, 'too complex').toBeLessThan(10);
				// On NX-OS match-all works as match-any, so a class that matches nothing is rare.
				for (const kind of ['covered', ...(platform === 'ios' ? (['empty'] as const) : []), 'line', 'child'] as const) expect(count[kind], kind).toBeGreaterThan(15);
				expect(count.ok, 'ok').toBeGreaterThan(200);
			},
			SLOW,
		);
	}
});
