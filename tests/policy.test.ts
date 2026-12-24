import { describe, expect, it } from 'vitest';
import { parseCommunity, parsePolicy } from '../src/lib/policy/cisco';
import { detectPlatform } from '../src/lib/platform';
import { type Route, type RouteInput, evaluate, makeRoute, normalizeAsPath } from '../src/lib/policy/evaluate';
import { compileAsPathRegex } from '../src/lib/policy/regex';

const route = (input: Partial<RouteInput> & { prefix: string }): Route => {
	const r = makeRoute(input);
	if (typeof r === 'string') throw new Error(r);
	return r;
};
const run = (config: string, map: string, input: Partial<RouteInput> & { prefix: string }, platform: 'ios' | 'nxos' | 'auto' = 'auto') => {
	const policy = parsePolicy(config, platform);
	const m = policy.routeMaps.get(map);
	if (!m) throw new Error(`no route-map ${map}`);
	return evaluate(policy, m, route(input));
};
const regex = (source: string) => {
	const r = compileAsPathRegex(source);
	if (typeof r === 'string') throw new Error(r);
	return r;
};

describe('Cisco AS-path regular expressions', () => {
	// Examples from Cisco's "Use Regular Expressions in BGP" TechNote and regex appendix.
	it('treats the underscore as a space, comma, brace, parenthesis or either end', () => {
		const r = regex('_4_');
		expect(['4', '1 4 5', '4 5', '1 4', '{1,4}', '(4) 1', '1 {3,4}'].every((p) => r.test(p))).toBe(true);
		expect(['44', '14', '1 45', '400'].some((p) => r.test(p))).toBe(false);
	});

	it('matches anywhere unless anchored', () => {
		expect(regex('1300').test('6513001 2')).toBe(true);
		expect(regex('_1300_').test('6513001 2')).toBe(false);
		expect(regex('^4_').test('4 5 6')).toBe(true);
		expect(regex('^4_').test('5 4 6')).toBe(false);
		expect(regex('_4$').test('5 6 4')).toBe(true);
		expect(regex('^4_[0-9]*$').test('4 1300')).toBe(true);
		expect(regex('^4_[0-9]*$').test('4 1300 5')).toBe(false);
		expect(regex('^$').test('')).toBe(true);
		expect(regex('^$').test('65001')).toBe(false);
	});

	it('supports alternation, groups and repetition', () => {
		expect(regex('^(65001_)+$').test('65001 65001 65001')).toBe(true);
		expect(regex('^(65001_)+$').test('65001 65002')).toBe(false);
		expect(regex('^(100|200)$').test('200')).toBe(true);
		expect(regex('^.*$').test('1 2 3')).toBe(true);
		expect(regex('^65001_?$').test('65001')).toBe(true);
	});

	it('refuses syntax that is not in Cisco’s documentation', () => {
		for (const bad of ['\\d+', '^1{2}$', '(?=1)', 'a', '[a-z]', '[_]', '(1', '']) expect(typeof compileAsPathRegex(bad)).toBe('string');
		expect(compileAsPathRegex('\\(65010\\)')).toBeInstanceOf(RegExp);
	});
});

describe('routes', () => {
	it('reads AS paths as Cisco shows them', () => {
		expect(normalizeAsPath('  65001   65002 ')).toBe('65001 65002');
		expect(normalizeAsPath('65001 { 64512, 64513 }')).toBe('65001 {64512,64513}');
		expect(normalizeAsPath('( 65010  65020 ) 65001')).toBe('(65010 65020) 65001');
		expect(normalizeAsPath('')).toBe('');
		expect(normalizeAsPath('65001 AS2')).toBeNull();
		expect(normalizeAsPath('4294967296')).toBeNull();
	});

	it('reads communities in every form Cisco accepts', () => {
		expect(parseCommunity('65000:100')).toBe('65000:100');
		expect(parseCommunity('4259840100')).toBe('65000:100');
		expect(parseCommunity('no-export')).toBe('65535:65281');
		expect(parseCommunity('local-AS')).toBe('65535:65283');
		expect(parseCommunity('gshut')).toBe('65535:0');
		expect(parseCommunity('65536:1')).toBeNull();
		expect(parseCommunity('internet')).toBeNull();
	});

	it('fills in the defaults and refuses bad input', () => {
		expect(route({ prefix: '192.0.2.77/24' })).toMatchObject({ family: 4, length: 24, localPref: 100, med: 0, weight: 0, origin: 'igp', tag: 0, asPath: '', communities: [] });
		expect(route({ prefix: '192.0.2.77/24' }).network).toBe(route({ prefix: '192.0.2.0/24' }).network);
		expect(route({ prefix: '2001:db8::/32' }).family).toBe(6);
		for (const bad of [{ prefix: '192.0.2.0' }, { prefix: '192.0.2.0/33' }, { prefix: '10.0.0.0/8', weight: '70000' }, { prefix: '10.0.0.0/8', communities: '1:2:3' }, { prefix: '10.0.0.0/8', origin: 'bgp' }]) {
			expect(typeof makeRoute(bad)).toBe('string');
		}
	});
});

describe('reading route policy', () => {
	it('reads route-maps, defaulting to permit 10 and merging a sequence entered twice', () => {
		const p = parsePolicy(`route-map RM
 match ip address prefix-list A
route-map RM deny 20
 description Drop the rest
route-map RM permit 10
 set local-preference 200
 continue
route-map RM 5
 set weight 1`);
		const seqs = p.routeMaps.get('RM')!.sequences;
		expect(seqs.map((s) => [s.seq, s.action])).toEqual([[5, 'permit'], [10, 'permit'], [20, 'deny']]);
		expect(seqs[1].matches.map((m) => m.kind)).toEqual(['prefix']);
		expect(seqs[1].sets.map((s) => s.kind)).toEqual(['local-preference']);
		expect(seqs[1].continue).toMatchObject({ target: undefined });
		expect(seqs[2].description).toBe('Drop the rest');
	});

	it('reads AS-path and community lists on both platforms', () => {
		const ios = parsePolicy(`ip as-path access-list 10 permit ^65001_
ip community-list 1 permit 65000:100 65000:200
ip community-list expanded TRANSIT permit ^65000:
ip community-list standard BLACKHOLE permit 65535:666`);
		expect(ios.platform).toBe('ios');
		expect(ios.asPathLists.get('10')!.entries[0].regex).toBeInstanceOf(RegExp);
		expect(ios.communityLists.get('1')!.entries[0].communities).toEqual(['65000:100', '65000:200']);
		expect(ios.communityLists.get('TRANSIT')!.entries[0].problem).toMatch(/not modelled/);

		const nxos = parsePolicy(`ip as-path access-list FROM-A seq 10 permit "^65001_"
ip community-list standard C seq 5 permit no-export`);
		expect(nxos.platform).toBe('nxos');
		expect(nxos.asPathLists.get('FROM-A')!.entries[0].regex!.test('65001 3')).toBe(true);
		expect(nxos.communityLists.get('C')!.entries[0].communities).toEqual(['65535:65281']);
		expect(detectPlatform('route-map X permit 10')).toBe('ios');
	});

	it('keeps lines it does not understand, with the reason', () => {
		const s = parsePolicy(`route-map RM permit 10
 match ip address 10
 match source-protocol ospf
 set extcommunity rt 65000:1
 set metric +5
 set as-path prepend 65000 65000`).routeMaps.get('RM')!.sequences[0];
		expect(s.matches.map((m) => m.kind)).toEqual(['unknown', 'unknown']);
		expect(s.sets.map((x) => x.kind)).toEqual(['unknown', 'metric', 'prepend']);
	});
});

const EDGE = `ip prefix-list CUSTOMER seq 5 permit 198.51.100.0/24 le 26
ip prefix-list DEFAULT seq 5 permit 0.0.0.0/0
ipv6 prefix-list CUSTOMER6 seq 5 permit 2001:db8:100::/48 le 56
ip as-path access-list 10 permit ^65010_
ip community-list standard NO-EXPORT permit no-export
route-map FROM-CUSTOMER deny 5
 match ip address prefix-list DEFAULT
route-map FROM-CUSTOMER permit 10
 match ip address prefix-list CUSTOMER
 match as-path 10
 set local-preference 200
 set community 65000:10 additive
route-map FROM-CUSTOMER permit 15
 match ipv6 address prefix-list CUSTOMER6
 set local-preference 200
route-map FROM-CUSTOMER permit 20
 match community NO-EXPORT
 set community none`;

describe('evaluating a route-map', () => {
	it('lets the first matching sequence decide and applies its sets', () => {
		const e = run(EDGE, 'FROM-CUSTOMER', { prefix: '198.51.100.0/25', asPath: '65010 65020', communities: '65010:1' });
		expect(e).toMatchObject({ permitted: true, decidedBy: 10, unsure: [] });
		expect(e.trace.map((t) => t.status)).toEqual(['no match', 'matched', 'not reached', 'not reached']);
		expect(e.after).toMatchObject({ localPref: 200, communities: ['65010:1', '65000:10'] });
		expect(e.before.localPref).toBe(100);
	});

	it('needs every kind of match to agree (AND)', () => {
		const e = run(EDGE, 'FROM-CUSTOMER', { prefix: '198.51.100.0/25', asPath: '65020 65010' });
		expect(e.trace[1].status).toBe('no match');
		expect(e.trace[1].matches.map((m) => m.result)).toEqual([true, false]);
		// It then reaches the IPv6 sequence, and Cisco does not document an IPv6 match on an IPv4 route.
		expect(e.trace[2].status).toBe('cannot tell');
		expect(e).toMatchObject({ permitted: null, decidedBy: null });
	});

	it('denies on a deny sequence and at the implicit deny', () => {
		expect(run(EDGE, 'FROM-CUSTOMER', { prefix: '0.0.0.0/0', asPath: '65010' })).toMatchObject({ permitted: false, decidedBy: 5, after: null });
		// Without the IPv6 sequence, which an IPv4 route cannot be told through.
		const v4 = EDGE.replace(/route-map FROM-CUSTOMER permit 15\n.*\n.*\n/, '');
		expect(v4).not.toMatch(/prefix-list CUSTOMER6\n/);
		expect(run(v4, 'FROM-CUSTOMER', { prefix: '198.51.100.0/27', asPath: '65010' })).toMatchObject({ permitted: false, decidedBy: null });
	});

	it('matches IPv6 routes against IPv6 prefix-lists, and cannot tell for an IPv4 match on an IPv6 route', () => {
		// Sequence 5 matches an IPv4 prefix-list: Cisco does not say what that does to an IPv6 route.
		const e = run(EDGE, 'FROM-CUSTOMER', { prefix: '2001:db8:100:10::/56' });
		expect(e).toMatchObject({ permitted: null });
		expect(e.trace[0].status).toBe('cannot tell');

		const v6only = `ipv6 prefix-list CUSTOMER6 seq 5 permit 2001:db8:100::/48 le 56
route-map V6 permit 10
 match ipv6 address prefix-list CUSTOMER6
 set ipv6 next-hop 2001:db8::1`;
		const ok = run(v6only, 'V6', { prefix: '2001:db8:100:10::/56', nextHop: '2001:db8::99' });
		expect(ok).toMatchObject({ permitted: true, decidedBy: 10 });
		expect(ok.after!.nextHop!.value).toBe(route({ prefix: '::/0', nextHop: '2001:db8::1' }).nextHop!.value);
		expect(run(v6only, 'V6', { prefix: '2001:db8:200::/48' })).toMatchObject({ permitted: false, decidedBy: null });
	});

	it('treats several names or lines of one kind as OR', () => {
		const config = `ip prefix-list A permit 10.0.0.0/8
ip prefix-list B permit 172.16.0.0/12
route-map ONE permit 10
 match ip address prefix-list A B
route-map TWO permit 10
 match ip address prefix-list A
 match ip address prefix-list B`;
		for (const map of ['ONE', 'TWO']) {
			expect(run(config, map, { prefix: '172.16.0.0/12' }).permitted).toBe(true);
			expect(run(config, map, { prefix: '10.0.0.0/8' }).permitted).toBe(true);
			expect(run(config, map, { prefix: '192.168.0.0/16' }).permitted).toBe(false);
		}
	});

	it('matches every route with a sequence that has no match lines', () => {
		const e = run('route-map ALL permit 10\n set weight 50', 'ALL', { prefix: '203.0.113.0/24' });
		expect(e).toMatchObject({ permitted: true, decidedBy: 10 });
		expect(e.after!.weight).toBe(50);
		expect(e.trace[0].note).toMatch(/every route/);
	});

	it('needs every community of a standard line, and checks exact-match', () => {
		const config = `ip community-list standard BOTH permit 65000:1 65000:2
ip community-list standard ONE permit 65000:1
route-map C permit 10
 match community BOTH
route-map X permit 10
 match community ONE exact-match`;
		expect(run(config, 'C', { prefix: '10.0.0.0/8', communities: '65000:2 65000:1 65000:3' }).permitted).toBe(true);
		expect(run(config, 'C', { prefix: '10.0.0.0/8', communities: '65000:1' }).permitted).toBe(false);
		expect(run(config, 'X', { prefix: '10.0.0.0/8', communities: '65000:1' }).permitted).toBe(true);
		expect(run(config, 'X', { prefix: '10.0.0.0/8', communities: '65000:1 65000:3' }).permitted).toBe(false);
	});

	it('lets a deny line of a list stop the match', () => {
		const config = `ip as-path access-list 1 deny _65666_
ip as-path access-list 1 permit .*
ip community-list 5 deny 65000:666
ip community-list 5 permit 65000:1
route-map A permit 10
 match as-path 1
route-map C permit 10
 match community 5`;
		expect(run(config, 'A', { prefix: '10.0.0.0/8', asPath: '65001 65666 65002' }).permitted).toBe(false);
		expect(run(config, 'A', { prefix: '10.0.0.0/8', asPath: '65001 65002' }).permitted).toBe(true);
		expect(run(config, 'C', { prefix: '10.0.0.0/8', communities: '65000:1 65000:666' }).permitted).toBe(false);
		expect(run(config, 'C', { prefix: '10.0.0.0/8', communities: '65000:1' }).permitted).toBe(true);
	});

	it('cannot tell when a list is missing or not readable', () => {
		const config = `ip community-list expanded E permit ^65000:
route-map M permit 10
 match ip address prefix-list NOPE
route-map E permit 10
 match community E
route-map F permit 10
 match ip address prefix-list NOPE
 match tag 7`;
		expect(run(config, 'M', { prefix: '10.0.0.0/8' })).toMatchObject({ permitted: null, decidedBy: null });
		expect(run(config, 'E', { prefix: '10.0.0.0/8', communities: '65000:1' }).permitted).toBeNull();
		// A match that fails settles the sequence even beside one that cannot be told.
		expect(run(config, 'F', { prefix: '10.0.0.0/8', tag: '8' }).permitted).toBe(false);
		expect(run(config, 'F', { prefix: '10.0.0.0/8', tag: '7' }).permitted).toBeNull();
	});

	it('applies each set command as Cisco documents it', () => {
		const config = `ip community-list standard STRIP permit 65000:1
ip community-list standard STRIP permit no-export
route-map S permit 10
 set metric +50
 set origin incomplete
 set as-path prepend 65000 65000
 set community 65000:7
 set tag 9
 set ip next-hop peer-address
route-map L permit 10
 set as-path prepend last-as 2
 set comm-list STRIP delete
 set metric -20`;
		const s = run(config, 'S', { prefix: '10.0.0.0/8', asPath: '65010', communities: '65010:1', med: '10', peer: '192.0.2.1' });
		expect(s.after).toMatchObject({ med: 60, origin: 'incomplete', asPath: '65000 65000 65010', communities: ['65000:7'], tag: 9 });
		expect(s.after!.nextHop!.value).toBe(route({ prefix: '0.0.0.0/0', nextHop: '192.0.2.1' }).nextHop!.value);

		const l = run(config, 'L', { prefix: '10.0.0.0/8', asPath: '65010 65020', communities: '65000:1 no-export 65000:2', med: '50' });
		expect(l.after).toMatchObject({ asPath: '65010 65010 65010 65020', communities: ['65000:2'], med: 30 });
		expect(l.unsure).toEqual([]);
	});

	it('marks attributes it cannot work out instead of guessing', () => {
		const config = `route-map U permit 10
 set metric -20
 set as-path prepend last-as 1
 set ip next-hop peer-address
 set extcommunity rt 65000:1`;
		const e = run(config, 'U', { prefix: '10.0.0.0/8', med: '5' });
		expect(e.permitted).toBe(true);
		expect(e.unsure).toEqual(['MED', 'AS path', 'next hop', 'set extcommunity rt 65000:1']);
		expect(e.after!.med).toBe(5);
	});

	it('ignores set lines in a deny sequence', () => {
		const e = run('route-map D deny 10\n set local-preference 50', 'D', { prefix: '10.0.0.0/8' });
		expect(e).toMatchObject({ permitted: false, decidedBy: 10, after: null });
		expect(e.trace[0].sets).toEqual([]);
	});
});

const CONTINUE = `ip prefix-list P permit 10.0.0.0/8 le 24
ip community-list standard TAGGED permit 65000:99
route-map C permit 10
 match ip address prefix-list P
 set local-preference 150
 set community 65000:1 additive
 set as-path prepend 65000
 continue 30
route-map C deny 20
 match tag 1
route-map C permit 30
 match tag 2
 set local-preference 300
 set community 65000:2 additive
 set as-path prepend 65000
route-map C deny 40
 match tag 3
route-map C permit 50
 match tag 4`;

describe('continue on IOS-XE', () => {
	it('goes to the named sequence and builds up additive sets; absolute ones take the last value', () => {
		const e = run(CONTINUE, 'C', { prefix: '10.1.0.0/16', tag: '2', asPath: '65010' }, 'ios');
		expect(e).toMatchObject({ permitted: true, decidedBy: 30 });
		expect(e.trace.map((t) => t.status)).toEqual(['matched', 'skipped', 'matched', 'not reached', 'not reached']);
		expect(e.after).toMatchObject({ localPref: 300, communities: ['65000:1', '65000:2'], asPath: '65000 65000 65010' });
	});

	it('skips a deny between, falls through when the target does not match, and is still denied by a later deny', () => {
		// tag 1: sequence 20 would deny, but continue jumps over it.
		const skip = run(CONTINUE, 'C', { prefix: '10.1.0.0/16', tag: '1' }, 'ios');
		expect(skip).toMatchObject({ permitted: true, decidedBy: 10 });
		expect(skip.after!.localPref).toBe(150);
		// tag 3: 30 does not match, so it falls through to 40, which denies.
		expect(run(CONTINUE, 'C', { prefix: '10.1.0.0/16', tag: '3' }, 'ios')).toMatchObject({ permitted: false, decidedBy: 40 });
		// tag 4: 30 and 40 do not match; 50 permits.
		expect(run(CONTINUE, 'C', { prefix: '10.1.0.0/16', tag: '4' }, 'ios')).toMatchObject({ permitted: true, decidedBy: 50 });
	});

	it('keeps a route permitted on the way from the implicit deny', () => {
		const e = run(CONTINUE, 'C', { prefix: '10.1.0.0/16', tag: '9' }, 'ios');
		expect(e).toMatchObject({ permitted: true, decidedBy: 10 });
		expect(e.reason).toMatch(/continue/);
	});

	it('cannot tell when a later sequence matches an attribute an earlier one changed', () => {
		const config = `route-map M permit 10
 set community 65000:99 additive
 continue
route-map M permit 20
 match community TAGGED
ip community-list standard TAGGED permit 65000:99`;
		expect(run(config, 'M', { prefix: '10.0.0.0/8' }, 'ios').permitted).toBeNull();
	});

	it('goes to the next sequence with no number, and refuses targets that are not documented', () => {
		const next = run('route-map N permit 10\n set weight 1\n continue\nroute-map N permit 20\n set tag 5', 'N', { prefix: '10.0.0.0/8' }, 'ios');
		expect(next).toMatchObject({ permitted: true, decidedBy: 20 });
		expect(next.after).toMatchObject({ weight: 1, tag: 5 });
		for (const config of ['route-map B permit 20\n continue 10\nroute-map B permit 10\n match tag 1', 'route-map B permit 10\n continue 99\nroute-map B permit 20', 'route-map B permit 10\n continue']) {
			expect(run(config, 'B', { prefix: '10.0.0.0/8' }, 'ios').permitted).toBeNull();
		}
	});

	it('is not modelled on NX-OS', () => {
		const e = run(CONTINUE, 'C', { prefix: '10.1.0.0/16', tag: '2' }, 'nxos');
		expect(e.permitted).toBeNull();
		expect(e.reason).toMatch(/NX-OS/);
	});
});

// Random route-maps, built as data and written out as config, so a plain evaluator over the data
// can check the parser and the engine together. No continue, missing lists or IPv6 here: those
// are pinned above, and here every answer must be a definite permit or deny.
describe('random cross-check against a plain evaluator', () => {
	let seed = 12345;
	const rand = (n: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return seed % n;
	};
	const pick = <T,>(items: T[]) => items[rand(items.length)];

	interface Gen {
		action: 'permit' | 'deny';
		prefixLists: string[];
		tags: number[];
		communityLists: string[];
		asPathLists: string[];
		localPref?: number;
	}
	const PREFIXES: Record<string, [string, number, number, number][]> = {
		// name: [network, length, ge, le] lines, all permits but one deny.
		P1: [['10.0.0.0', 8, 8, 24]],
		P2: [['10.1.0.0', 16, 16, 16], ['10.0.0.0', 8, 9, 32]],
		P3: [['192.0.2.0', 24, 25, 32]],
	};
	const COMMUNITIES: Record<string, string[][]> = { C1: [['65000:1']], C2: [['65000:1', '65000:2']], C3: [['65000:3'], ['65000:2']] };
	const AS_PATHS: Record<string, string> = { A1: '^65001_', A2: '_65002$', A3: '^$' };

	const inPrefixList = (name: string, net: number, len: number) =>
		PREFIXES[name].some(([n, l, ge, le], i) => {
			if (name === 'P2' && i === 0) return false; // the deny line, handled below
			const base = Number(n.split('.').reduce((a, o) => a * 256 + Number(o), 0));
			const mask = l === 0 ? 0 : (0xffffffff << (32 - l)) >>> 0;
			return len >= ge && len <= le && ((net & mask) >>> 0) === base;
		});
	const prefixMatch = (name: string, net: number, len: number) => {
		if (name === 'P2' && len === 16 && ((net & 0xffff0000) >>> 0) === 0x0a010000) return false;
		return inPrefixList(name, net, len);
	};
	const communityMatch = (name: string, have: string[]) => {
		const line = COMMUNITIES[name].find((c) => c.every((x) => have.includes(x)));
		return !!line;
	};
	const asPathMatch = (name: string, path: string) => new RegExp(AS_PATHS[name].replaceAll('_', '(?:^|$| )')).test(path);

	const config = (seqs: Gen[]) =>
		[
			'ip prefix-list P1 seq 5 permit 10.0.0.0/8 le 24',
			'ip prefix-list P2 seq 5 deny 10.1.0.0/16',
			'ip prefix-list P2 seq 10 permit 10.0.0.0/8 ge 9',
			'ip prefix-list P3 seq 5 permit 192.0.2.0/24 ge 25',
			...Object.entries(COMMUNITIES).flatMap(([n, lines]) => lines.map((c) => `ip community-list standard ${n} permit ${c.join(' ')}`)),
			...Object.entries(AS_PATHS).map(([n, r]) => `ip as-path access-list ${n} permit ${r}`),
			...seqs.flatMap((s, i) => [
				`route-map R ${s.action} ${(i + 1) * 10}`,
				...(s.prefixLists.length ? [` match ip address prefix-list ${s.prefixLists.join(' ')}`] : []),
				...(s.tags.length ? [` match tag ${s.tags.join(' ')}`] : []),
				...s.communityLists.map((c) => ` match community ${c}`),
				...(s.asPathLists.length ? [` match as-path ${s.asPathLists.join(' ')}`] : []),
				...(s.localPref !== undefined ? [` set local-preference ${s.localPref}`] : []),
			]),
		].join('\n');

	it('agrees on every route', () => {
		for (let round = 0; round < 300; round++) {
			const seqs: Gen[] = Array.from({ length: 1 + rand(4) }, () => ({
				action: rand(3) ? 'permit' : 'deny',
				prefixLists: rand(2) ? [pick(['P1', 'P2', 'P3'])] : rand(2) ? ['P1', 'P3'] : [],
				tags: rand(3) ? [] : [rand(3), rand(3)],
				communityLists: rand(3) ? [] : [pick(['C1', 'C2', 'C3'])],
				asPathLists: rand(3) ? [] : [pick(['A1', 'A2', 'A3'])],
				localPref: rand(2) ? 100 + rand(200) : undefined,
			}));
			const policy = parsePolicy(config(seqs), 'ios');
			for (let k = 0; k < 20; k++) {
				const prefix = pick(['10.0.0.0/8', '10.1.0.0/16', '10.1.2.0/24', '10.2.0.0/16', '10.9.9.0/25', '192.0.2.0/24', '192.0.2.128/25', '198.51.100.0/24']);
				const communities = ['65000:1', '65000:2', '65000:3'].filter(() => rand(2));
				const asPath = pick(['', '65001', '65001 65002', '65003 65002', '650011', '65003']);
				const tag = rand(4);
				const r = route({ prefix, communities: communities.join(' '), asPath, tag: String(tag) });
				const [net, len] = [Number(r.network), r.length];

				const hit = seqs.findIndex(
					(s) =>
						(!s.prefixLists.length || s.prefixLists.some((p) => prefixMatch(p, net, len))) &&
						(!s.tags.length || s.tags.includes(tag)) &&
						s.communityLists.every((c) => communityMatch(c, communities)) &&
						(!s.asPathLists.length || s.asPathLists.some((a) => asPathMatch(a, asPath))),
				);
				const e = evaluate(policy, policy.routeMaps.get('R')!, r);
				const want = hit === -1 ? false : seqs[hit].action === 'permit';
				expect({ prefix, communities, asPath, tag, permitted: e.permitted, by: e.decidedBy }).toEqual({ prefix, communities, asPath, tag, permitted: want, by: hit === -1 ? null : (hit + 1) * 10 });
				if (want) expect(e.after!.localPref).toBe(seqs[hit].localPref ?? 100);
			}
		}
	});
});

describe('route lines', () => {
	it('reads a prefix followed by keywords', async () => {
		const { parseRouteLine, routeLine } = await import('../src/lib/policy/routes');
		expect(parseRouteLine('198.51.100.0/24 path 65010 65020 community 65010:1 no-export med 10 lp 150 nh 192.0.2.1')).toEqual({
			prefix: '198.51.100.0/24',
			asPath: '65010 65020',
			communities: '65010:1 no-export',
			med: '10',
			localPref: '150',
			nextHop: '192.0.2.1',
		});
		expect(parseRouteLine('2001:db8::/32')).toEqual({ prefix: '2001:db8::/32' });
		for (const bad of ['', '10.0.0.0/8 65010', '10.0.0.0/8 med 1 2', '10.0.0.0/8 tag 1 tag 2']) expect(typeof parseRouteLine(bad)).toBe('string');
		const input = { prefix: '10.0.0.0/8', asPath: '65001 65002', communities: '65000:1', origin: 'incomplete', tag: '3' };
		expect(parseRouteLine(routeLine(input))).toEqual(input);
	});
});

describe('the samples', () => {
	it('give the result each try describes', async () => {
		const { COMPLEX_POLICY, COMPLEX_TRIES, SIMPLE_POLICY, SIMPLE_TRIES } = await import('../src/lib/policy/examples');
		const { parseRouteLine } = await import('../src/lib/policy/routes');
		const { handle } = await import('../src/lib/policy/report');
		const outcome = (config: string, tries: { map: string; route: string }[]) =>
			tries.map((t) => {
				const input = parseRouteLine(t.route);
				if (typeof input === 'string') throw new Error(input);
				const result = handle({ text: config, platform: 'auto', map: t.map, routes: [input] });
				if (result.kind !== 'evaluated') throw new Error(result.message);
				const e = result.results[0];
				if (typeof e === 'string') throw new Error(e);
				return [e.permitted, e.decidedBy, e.after && { lp: e.after.localPref, med: e.after.med, path: e.after.asPath, communities: e.after.communities.join(' ') }];
			});

		expect(outcome(SIMPLE_POLICY, SIMPLE_TRIES)).toEqual([
			[true, 30, { lp: 200, med: 0, path: '65010', communities: '65010:1 65000:100' }],
			[true, 30, { lp: 200, med: 0, path: '65010 65010 65010', communities: '65000:100' }],
			[true, 20, { lp: 80, med: 0, path: '65010', communities: '65000:80' }],
			[false, null, null],
			[false, null, null],
			[false, 10, null],
		]);
		expect(outcome(COMPLEX_POLICY, COMPLEX_TRIES)).toEqual([
			[true, 40, { lp: 100, med: 0, path: '', communities: '' }],
			[true, 30, { lp: 100, med: 0, path: '65000 65000', communities: '' }],
			[false, 50, null],
			[true, 20, { lp: 100, med: 0, path: '65010', communities: '' }],
			[false, 5, null],
			[false, 50, null],
			[true, 10, { lp: 100, med: 0, path: '65010 65010', communities: '' }],
			[null, null, null],
		]);
		const both = handle({ text: COMPLEX_POLICY, platform: 'auto', map: '', routes: [] });
		expect(both.kind === 'evaluated' && [both.platform, both.map, both.maps.map((m) => [m.name, m.sequences])]).toEqual(['ios', 'TO-TRANSIT', [['TO-TRANSIT', 6], ['TO-TRANSIT-V6', 2]]]);
	});
});
