import { describe, expect, it } from 'vitest';
import { analyzePolicy } from '../src/lib/policy/analyze';
import { parsePolicy } from '../src/lib/policy/cisco';
import { evaluate, makeRoute } from '../src/lib/policy/evaluate';
import { countsOf } from '../src/lib/policy/words';

// The random cross-check takes seconds, more when other test files run beside it.
const SLOW = 20_000;

type P = 'ios' | 'nxos' | 'auto';
const analyze = (text: string, platform: P = 'auto') => analyzePolicy(parsePolicy(text, platform), text);
// [seq, status, by, family] for each sequence.
const statuses = (text: string, platform: P = 'auto') => analyze(text, platform).sequences.map((s) => [s.seq, s.status, s.by, s.family ?? null]);

const LISTS = `ip prefix-list P1 seq 5 permit 10.0.0.0/8 le 16
ip prefix-list P2 seq 5 permit 10.0.0.0/8 ge 17 le 24
ip prefix-list P3 seq 5 permit 10.1.0.0/16 le 24
ip prefix-list P3W seq 5 permit 10.1.0.0/16 le 25
ip prefix-list NONE seq 5 deny 10.0.0.0/8 le 32
ipv6 prefix-list V6 seq 5 permit 2001:db8::/32 le 48
ip as-path access-list 1 permit ^65001_
ip as-path access-list 2 permit _65002$
`;

describe('sequences that never match', () => {
	it('finds sequences after a catch-all', () => {
		expect(statuses('route-map M permit 10\nroute-map M deny 20\n match tag 1\nroute-map M permit 30\n match tag 2')).toEqual([
			[10, 'ok', [], null],
			[20, 'shadowed', [10], null],
			[30, 'redundant', [10], null],
		]);
		expect(analyze('route-map M permit 10\nroute-map M deny 20\n match tag 1').sequences[1].catchAll).toBe(10);
	});

	it('adds up several earlier sequences, for the address family the sequence matches on', () => {
		const text = `${LISTS}route-map M permit 10
 match ip address prefix-list P1
route-map M permit 20
 match ip address prefix-list P2
route-map M deny 30
 match ip address prefix-list P3
route-map M deny 40
 match ip address prefix-list P3W`;
		// 30 is covered for IPv4 routes; what an IPv4 prefix-list does to IPv6 routes is not documented.
		expect(statuses(text)).toEqual([
			[10, 'ok', [], null],
			[20, 'ok', [], null],
			[30, 'shadowed', [10, 20], 4],
			[40, 'ok', [], null],
		]);
	});

	it('needs every kind of match covered (AND), and any one of several values (OR)', () => {
		expect(statuses('route-map M permit 10\n match tag 1 2\nroute-map M permit 20\n match tag 2\n match local-preference 50').map((s) => s[1])).toEqual(['ok', 'redundant']);
		expect(statuses(`${LISTS}route-map M permit 10\n match ip address prefix-list P1\n match tag 1\nroute-map M permit 20\n match ip address prefix-list P1`).map((s) => s[1])).toEqual(['ok', 'ok']);
		expect(statuses('route-map M permit 10\n match tag 1\nroute-map M permit 20\n match tag 1 2').map((s) => s[1])).toEqual(['ok', 'ok']);
		expect(statuses('route-map M permit 10\n match metric 5\nroute-map M permit 11\n match metric 6\nroute-map M deny 20\n match metric 5 6').map((s) => s[1])).toEqual(['ok', 'ok', 'shadowed']);
	});

	it('covers AS-path, community and missing-list matches only with the same or more lists', () => {
		const run = (first: string, second: string) => statuses(`${LISTS}route-map M permit 10\n ${first}\nroute-map M permit 20\n ${second}`)[1][1];
		expect(run('match as-path 1', 'match as-path 1\n match tag 5')).toBe('redundant');
		expect(run('match as-path 1 2', 'match as-path 2')).toBe('redundant');
		expect(run('match as-path 1', 'match as-path 2')).toBe('ok');
		expect(run('match as-path 2', 'match as-path 1 2')).toBe('ok');
		expect(run('match community C', 'match community C exact-match')).toBe('ok');
		expect(run('match ip address prefix-list MISSING', 'match ip address prefix-list MISSING\n match tag 1')).toBe('redundant');
		expect(run('match ip address prefix-list MISSING', 'match ip address prefix-list P1')).toBe('ok');
	});

	it('finds a sequence that no route can match', () => {
		expect(statuses(`${LISTS}route-map M deny 10\n match ip address prefix-list NONE`)).toEqual([[10, 'never', [], 4]]);
	});

	it('never uses an earlier sequence it cannot fully read as proof, but can find such a sequence dead', () => {
		expect(statuses('route-map M permit 10\n match tag 1\n match source-protocol ospf\nroute-map M permit 20\n match tag 1').map((s) => s[1])).toEqual(['ok', 'ok']);
		expect(statuses('route-map M permit 10\n match tag 1\nroute-map M permit 20\n match tag 1\n match source-protocol ospf').map((s) => s[1])).toEqual(['ok', 'redundant']);
	});

	it('does not compare across address families', () => {
		expect(statuses(`${LISTS}route-map M permit 10\n match ipv6 address prefix-list V6\nroute-map M permit 20\n match ip address prefix-list P1`).map((s) => s[1])).toEqual(['ok', 'ok']);
	});

	it('tells shadowed from redundant by the action and the set lines', () => {
		const run = (sets: string, action = 'permit') => statuses(`route-map M permit 10\n match tag 1\n set local-preference 200\nroute-map M ${action} 20\n match tag 1\n ${sets}`)[1][1];
		expect(run('set local-preference 200')).toBe('redundant');
		expect(run('set local-preference 300')).toBe('shadowed');
		expect(run('', 'deny')).toBe('shadowed');
	});

	it('stops after continue', () => {
		expect(statuses('route-map M permit 10\n match tag 1\n continue\nroute-map M permit 20\n match tag 1\nroute-map M permit 30', 'ios').map((s) => s[1])).toEqual(['ok', 'not analyzed', 'not analyzed']);
	});
});

describe('notes on route-maps', () => {
	it('reports missing lists, set lines in a deny, mixed families and continue problems', () => {
		const notes = analyze(
			`${LISTS}route-map M deny 10
 match ip address prefix-list MISSING
 match as-path 9
 set local-preference 5
route-map M permit 20
 match ip address prefix-list P1
 match ipv6 address prefix-list V6
 continue 5
route-map M permit 30
 match community NOPE
 set comm-list GONE delete
 set extcommunity rt 1:1`,
			'ios',
		).notes;
		expect(notes.map((n) => [n.seq, n.level, n.message.split(' ').slice(0, 4).join(' ')])).toEqual([
			[10, 'bad', 'IPv4 prefix-list MISSING is'],
			[10, 'bad', 'AS-path list 9 is'],
			[10, 'warning', 'Set lines in a'],
			[20, 'warning', '"continue 5" points back;'],
			[20, 'warning', 'This sequence matches both'],
			[30, 'bad', 'Community list NOPE is'],
			[30, 'bad', 'Community list GONE is'],
			[30, 'note', 'Not modelled: "set extcommunity'],
		]);
	});
});

describe('lists', () => {
	it('finds community-list lines an earlier line always takes first', () => {
		const lines = analyze(`ip community-list standard C permit 65000:1
ip community-list standard C deny 65000:1 65000:2
ip community-list standard C permit 65000:2
ip community-list standard C permit 65000:2 65000:3`).listLines;
		expect(lines.map((l) => [l.line, l.status, l.by])).toEqual([
			[2, 'shadowed', [1]],
			[4, 'redundant', [3]],
		]);
	});

	it('finds repeated AS-path lines and lines after a match-all', () => {
		const lines = analyze(`ip as-path access-list 1 permit ^65001_
ip as-path access-list 1 deny ^65001_
ip as-path access-list 2 permit .*
ip as-path access-list 2 deny _65002_
ip as-path access-list 3 permit ^65001_
ip as-path access-list 3 permit ^65001_.*`).listLines;
		expect(lines.map((l) => [l.line, l.status])).toEqual([
			[2, 'shadowed'],
			[4, 'shadowed'],
		]);
	});

	it('reuses the ACL analyzer prefix-list findings', () => {
		const lines = analyze('ip prefix-list P seq 5 permit 10.0.0.0/8 le 24\nip prefix-list P seq 10 deny 10.1.0.0/16').listLines;
		expect(lines).toMatchObject([{ kind: 'prefix-list', name: 'P', line: 2, status: 'shadowed', by: [1] }]);
	});

	it('lists what nothing in the paste uses, counting neighbor and filter-list references', () => {
		const unused = analyze(`ip prefix-list USED permit 10.0.0.0/8
ip prefix-list NEIGHBOR permit 10.0.0.0/8
ip prefix-list SPARE permit 10.0.0.0/8
ipv6 prefix-list SPARE6 permit 2001:db8::/32
ip as-path access-list 1 permit ^$
ip as-path access-list 2 permit ^$
ip community-list standard C permit 65000:1
route-map M permit 10
 match ip address prefix-list USED
router bgp 65000
 neighbor 192.0.2.1 prefix-list NEIGHBOR in
 neighbor 192.0.2.1 filter-list 2 out`).unused;
		expect(unused.map((u) => `${u.kind} ${u.name}`)).toEqual(['prefix-list SPARE', 'prefix-list SPARE6', 'as-path 1', 'community C']);
	});
});

// Random route-maps without continue: no route may ever be decided by a sequence found to never
// match, for the address family the finding is about.
describe('random cross-check: findings are never contradicted', () => {
	let seed = 2024;
	const rand = (n: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return seed % n;
	};
	const pick = <T,>(items: T[]) => items[rand(items.length)];
	const MATCHES = [
		'match ip address prefix-list P1',
		'match ip address prefix-list P2',
		'match ip address prefix-list P3',
		'match ip address prefix-list P1 P2',
		'match ip address prefix-list NONE',
		'match ipv6 address prefix-list V6',
		'match ipv6 address prefix-list V6B',
		'match tag 1',
		'match tag 1 2',
		'match tag 2',
		'match local-preference 100',
		'match local-preference 100 200',
		'match metric 0',
		'match as-path 1',
		'match as-path 1 2',
		'match community C1',
		'match community C2',
	];
	const LISTS_ALL = `${LISTS}ipv6 prefix-list V6B seq 5 permit 2001:db8:1::/48 le 64
ip community-list standard C1 permit 65000:1
ip community-list standard C2 permit 65000:1 65000:2
`;
	const ROUTES = [
		...['10.0.0.0/8', '10.0.0.0/16', '10.0.0.0/17', '10.1.0.0/16', '10.1.0.0/24', '10.1.0.0/25', '10.2.0.0/24', '11.0.0.0/8', '0.0.0.0/0'],
		...['2001:db8::/32', '2001:db8:1::/48', '2001:db8:1::/64', '2001:db8:1::/65', '2001:db9::/32'],
	];

	it('holds for 400 random route-maps', () => {
		let found = 0;
		for (let round = 0; round < 400; round++) {
			const seqs = Array.from({ length: 2 + rand(4) }, (_, i) => {
				const lines = Array.from({ length: rand(3) }, () => ` ${pick(MATCHES)}`);
				const set = rand(2) ? [` set local-preference ${pick([150, 250])}`] : [];
				return `route-map R ${rand(3) ? 'permit' : 'deny'} ${(i + 1) * 10}\n${[...lines, ...set].join('\n')}`;
			});
			const text = `${LISTS_ALL}${seqs.join('\n')}`;
			const policy = parsePolicy(text, 'ios');
			const map = policy.routeMaps.get('R')!;
			const findings = analyzePolicy(policy, text).sequences.filter((s) => ['never', 'shadowed', 'redundant'].includes(s.status));
			found += findings.length;
			for (const prefix of ROUTES) {
				for (const tag of ['0', '1', '2', '3']) {
					for (const lp of ['100', '200', '300']) {
						for (const [path, communities] of [
							['65001', '65000:1'],
							['65003 65002', '65000:1 65000:2'],
							['65004', ''],
						]) {
							const r = makeRoute({ prefix, tag, localPref: lp, asPath: path, communities, med: pick(['0', '5']) });
							if (typeof r === 'string') throw new Error(r);
							const e = evaluate(policy, map, r);
							if (e.permitted === null || e.decidedBy === null) continue;
							const dead = findings.find((f) => f.seq === e.decidedBy && (f.family === undefined || f.family === r.family));
							expect(dead ? { text, prefix, tag, lp, path, communities, seq: dead.seq } : null).toBeNull();
						}
					}
				}
			}
		}
		expect(found).toBeGreaterThan(100);
	}, SLOW);
});

describe('random cross-check: removing a redundant sequence changes nothing', () => {
	let seed = 99;
	const rand = (n: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return seed % n;
	};
	const MATCHES = ['match ip address prefix-list P1', 'match ip address prefix-list P2 P3', 'match tag 1', 'match tag 1 2', 'match as-path 1', ''];
	it('holds for 300 random route-maps', () => {
		let checked = 0;
		for (let round = 0; round < 300; round++) {
			const seqs = Array.from({ length: 2 + rand(4) }, (_, i) => ({
				seq: (i + 1) * 10,
				text: `route-map R ${rand(4) ? 'permit' : 'deny'} ${(i + 1) * 10}\n ${MATCHES[rand(MATCHES.length)]}\n ${rand(2) ? 'set tag 7' : ''}`,
			}));
			const text = `${LISTS}${seqs.map((s) => s.text).join('\n')}`;
			const policy = parsePolicy(text, 'ios');
			for (const f of analyzePolicy(policy, text).sequences.filter((s) => s.status === 'redundant' && !s.family)) {
				const without = `${LISTS}${seqs.filter((s) => s.seq !== f.seq).map((s) => s.text).join('\n')}`;
				const p2 = parsePolicy(without, 'ios');
				for (const prefix of ['10.0.0.0/8', '10.0.0.0/17', '10.1.0.0/24', '11.0.0.0/8', '2001:db8::/32']) {
					for (const tag of ['0', '1', '2']) {
						for (const asPath of ['65001', '65009']) {
							const r = makeRoute({ prefix, tag, asPath });
							if (typeof r === 'string') throw new Error(r);
							const a = evaluate(policy, policy.routeMaps.get('R')!, r);
							const b = evaluate(p2, p2.routeMaps.get('R')!, r);
							expect([b.permitted, b.after?.tag]).toEqual([a.permitted, a.after?.tag]);
							checked++;
						}
					}
				}
			}
		}
		expect(checked).toBeGreaterThan(200);
	});
});

describe('community-list findings against every combination', () => {
	let seed = 7;
	const rand = (n: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return seed % n;
	};
	const ALL = ['65000:1', '65000:2', '65000:3'];
	it('no route ever stops at a line found never to match', () => {
		for (let round = 0; round < 300; round++) {
			const lines = Array.from({ length: 2 + rand(4) }, () => {
				const comms = ALL.filter(() => rand(2));
				return { action: rand(2) ? 'permit' : 'deny', comms: comms.length ? comms : [ALL[rand(3)]] };
			});
			const text = lines.map((l) => `ip community-list standard C ${l.action} ${l.comms.join(' ')}`).join('\n');
			const dead = new Set(analyze(text).listLines.map((l) => l.line - 1));
			for (let mask = 0; mask < 8; mask++) {
				const have = ALL.filter((_, i) => mask & (1 << i));
				const first = lines.findIndex((l) => l.comms.every((c) => have.includes(c)));
				if (first >= 0) expect(dead.has(first)).toBe(false);
			}
			// And a line is found dead whenever no combination stops at it.
			lines.forEach((_, i) => {
				const reachable = [...Array(8).keys()].some((mask) => {
					const have = ALL.filter((_, k) => mask & (1 << k));
					return lines.findIndex((l) => l.comms.every((c) => have.includes(c))) === i;
				});
				expect(dead.has(i)).toBe(!reachable);
			});
		}
	});
});

describe('the samples', () => {
	it('show the findings their comments describe', async () => {
		const { COMPLEX_POLICY, SIMPLE_POLICY } = await import('../src/lib/policy/examples');
		const simple = analyze(SIMPLE_POLICY);
		expect(simple.sequences.map((s) => [s.seq, s.status, s.by, s.family ?? null])).toEqual([
			[10, 'ok', [], null],
			[20, 'ok', [], null],
			[30, 'ok', [], null],
			[40, 'shadowed', [30], null],
		]);
		expect([simple.notes, simple.listLines, simple.unused.map((u) => u.name)]).toEqual([[], [], ['OLD-CUSTOMER']]);

		const complex = analyze(COMPLEX_POLICY);
		expect(complex.sequences.map((s) => `${s.map} ${s.seq} ${s.status}`)).toEqual([
			'TO-TRANSIT 5 ok',
			'TO-TRANSIT 10 ok',
			'TO-TRANSIT 20 not analyzed',
			'TO-TRANSIT 30 not analyzed',
			'TO-TRANSIT 40 not analyzed',
			'TO-TRANSIT 50 not analyzed',
			'TO-TRANSIT-V6 10 ok',
			'TO-TRANSIT-V6 20 ok',
		]);
		expect(complex.notes.map((n) => [n.map, n.seq, n.level])).toEqual([['TO-TRANSIT-V6', 20, 'bad']]);
		expect([complex.listLines, complex.unused]).toEqual([[], []]);
	});
});

describe('the counts over the findings', () => {
	it('have every finding that gets a row, the list lines included', () => {
		const a = analyze(`ip prefix-list L seq 5 permit 10.0.0.0/8 le 24
ip prefix-list L seq 10 deny 10.1.0.0/16
ip prefix-list L seq 15 permit 10.2.0.0/16
ip prefix-list N seq 5 permit 10.1.0.0/16
ip prefix-list N seq 10 permit 10.0.0.0/8 le 24
route-map M permit 10
route-map M deny 20
 match ip address prefix-list L N`);
		expect(a.listLines.map((l) => l.status)).toEqual(['shadowed', 'redundant', 'unneeded']);
		expect(countsOf(a)).toEqual({ never: 0, shadowed: 2, redundant: 1, unneeded: 1, rejected: 0, 'not analyzed': 0 });
	});
});
