import { describe, expect, it } from 'vitest';
import { type Packet, analyzeAcl, analyzePrefixList, blocksNeighborDiscovery, listText, pendingConditions, readDscpValue, removableLines, testPacket, testRoute } from '../src/lib/acl/analyze';
import { handle, summaryOf } from '../src/lib/acl/report';
import { type Acl, type PrefixList, parseConfig } from '../src/lib/acl/cisco';
import { detectPlatform } from '../src/lib/platform';
import { HOME_ACL, SAMPLES, SAMPLE_CONFIG, SAMPLE_TRIES, SIMPLE_CONFIG, SIMPLE_TRIES } from '../src/lib/acl/examples';
import { parseAddress } from '../src/lib/ip';

// The random cross-check takes seconds, more when other test files run beside it.
const SLOW = 40_000;

const ip = (s: string) => parseAddress(s)!.value;
const acl = (text: string, platform: 'ios' | 'nxos' | 'auto' = 'auto') => parseConfig(text, platform).lists.find((l) => l.kind === 'acl') as Acl;
const prefixList = (text: string) => parseConfig(text).lists.find((l) => l.kind === 'prefix-list') as PrefixList;
const statuses = (a: Acl) => analyzeAcl(a).map((f) => f.status);
// The status of each explicit line, without the implicit ones at the end.
const explicit = (a: Acl) => statuses(a).slice(0, a.entries.filter((e) => !e.implicit).length);

const tcp = (src: string, dst: string, dport: number, extra: Partial<Packet> = {}): Packet => ({ family: 4, protocol: 6, src: ip(src), dst: ip(dst), sport: 50000, dport, ...extra });

describe('reading Cisco ACLs', () => {
	it('reads numbered standard and extended ACLs, with remarks', () => {
		const parsed = parseConfig(`access-list 10 remark Management hosts
access-list 10 permit 192.0.2.10
access-list 10 permit 192.0.2.0 0.0.0.255 log
access-list 101 permit tcp any host 192.0.2.10 eq 22`);
		const [std, ext] = parsed.lists as Acl[];
		expect(std).toMatchObject({ name: '10', type: 'standard', family: 4 });
		expect(std.entries.map((e) => [e.text, e.seq, e.remark])).toEqual([
			['access-list 10 permit 192.0.2.10', 10, 'Management hosts'],
			['access-list 10 permit 192.0.2.0 0.0.0.255 log', 20, undefined],
			['deny any', Infinity, undefined],
		]);
		expect(std.entries[1].logs).toBe(true);
		expect(ext).toMatchObject({ name: '101', type: 'extended' });
		expect(ext.entries.at(-1)).toMatchObject({ text: 'deny ip any any', implicit: true });
	});

	it('orders named ACL lines by sequence number, numbering the rest as the router does', () => {
		const a = acl(`ip access-list extended EDGE-IN
 30 deny ip any any
 10 permit tcp any any eq 443
 permit udp any any eq domain
 20 permit icmp any any echo`);
		expect(a.entries.map((e) => e.seq)).toEqual([10, 20, 30, 40, Infinity]);
		expect(a.entries.map((e) => e.text.split(' ').slice(-1)[0])).toEqual(['443', 'echo', 'any', 'domain', 'any']);
	});

	it('reads NX-OS prefixes and IOS IPv6 "sequence" numbers', () => {
		const nx = acl(`ip access-list SERVERS
  statistics per-entry
  10 permit tcp 10.1.0.0/16 10.2.0.0/24 eq 22
  20 deny ip any any`);
		expect(nx.entries[0].boxes).not.toBeNull();
		const v6 = acl(`ipv6 access-list V6-IN
 sequence 20 permit tcp 2001:db8::/32 any eq 22
 sequence 10 deny ipv6 host 2001:db8::1 any`);
		expect(v6.family).toBe(6);
		expect(v6.entries.map((e) => e.seq).slice(0, 2)).toEqual([10, 20]);
	});

	it('tells IOS-XE from NX-OS', () => {
		expect(detectPlatform('ip access-list extended X\n permit ip any any')).toBe('ios');
		expect(detectPlatform('ip access-list X\n  statistics per-entry\n  10 permit ip 10.0.0.0/8 any')).toBe('nxos');
		expect(detectPlatform('access-list 101 permit ip any any')).toBe('ios');
	});

	it('reads port names per protocol', () => {
		const a = acl(`ip access-list extended P
 permit tcp any any eq cmd
 permit udp any any eq syslog
 permit udp any any eq telnet`);
		expect(a.entries[0].boxes![0].dport).toEqual({ lo: 514, hi: 514 });
		expect(a.entries[1].boxes![0].dport).toEqual({ lo: 514, hi: 514 });
		expect(a.entries[2].boxes).toBeNull();
		expect(a.entries[2].problem).toMatch(/not a UDP port/);
	});

	it('reads several ports after eq, neq, lt, gt and range', () => {
		const a = acl(`ip access-list extended P
 permit tcp any any eq 80 443 8080
 permit tcp any any neq 22
 permit tcp any range 1024 65535 any lt 1024
 permit tcp any any gt 1023`);
		expect(a.entries[0].boxes!.map((b) => b.dport.lo)).toEqual([80, 443, 8080]);
		expect(a.entries[1].boxes!.map((b) => b.dport)).toEqual([{ lo: 0, hi: 21 }, { lo: 23, hi: 65535 }]);
		expect(a.entries[2].boxes![0]).toMatchObject({ sport: { lo: 1024, hi: 65535 }, dport: { lo: 0, hi: 1023 } });
		expect(a.entries[3].boxes![0].dport).toEqual({ lo: 1024, hi: 65535 });
	});

	it('warns about host bits and non-contiguous wildcards', () => {
		const a = acl(`ip access-list extended W
 permit ip 10.1.1.5 0.0.0.255 any
 permit ip 10.0.0.0 0.0.255.0 any`);
		expect(a.entries[0].notes[0].message).toMatch(/host bits set; it matches 10\.1\.1\.0 0\.0\.0\.255/);
		expect(a.entries[1].notes[0].message).toMatch(/not contiguous/);
	});

	it('marks what it cannot read as not analyzed, never guessed', () => {
		const a = acl(`ip access-list extended U
 permit tcp object-group WEB any eq 443
 permit tcp any any eq 443 frobnicate
 10 permit ip any any`);
		const sorted = a.entries.map((e) => e.problem);
		expect(sorted.some((p) => /"WEB" is not in the pasted configuration/.test(p ?? ''))).toBe(true);
		expect(sorted.some((p) => /frobnicate/.test(p ?? ''))).toBe(true);
	});

	it('records options that narrow a match as conditions', () => {
		const a = acl(`ip access-list extended C
 permit tcp any any eq 22 time-range WORKHOURS
 permit ip any any tos max-throughput log`);
		expect(a.entries[0].conditions).toEqual(['time-range WORKHOURS']);
		expect(a.entries[1]).toMatchObject({ conditions: ['tos max-throughput'], logs: true });
	});

	it('rejects a repeated sequence number, as the router does', () => {
		const a = acl(`ip access-list extended D
 10 permit ip any any
 10 deny ip any any`);
		expect(a.entries[1].problem).toMatch(/already used/);
	});
});

describe('DSCP and precedence', () => {
	const dscpOf = (line: string, family: 4 | 6 = 4) => {
		const e = acl(`${family === 4 ? 'ip' : 'ipv6'} access-list D\n ${line}`).entries[0];
		return { dscp: e.boxes?.[0].dscp, conditions: e.conditions, text: e.dscp, problem: e.problem };
	};

	it('reads dscp as one value and precedence as its eight', () => {
		expect(dscpOf('permit ip any any dscp ef')).toEqual({ dscp: { lo: 46, hi: 46 }, conditions: [], text: 'dscp ef', problem: undefined });
		expect(dscpOf('permit udp any any eq 5060 dscp 26 log').dscp).toEqual({ lo: 26, hi: 26 });
		expect(dscpOf('permit ip any any dscp AF41').dscp).toEqual({ lo: 34, hi: 34 });
		expect(dscpOf('permit ip any any dscp default').dscp).toEqual({ lo: 0, hi: 0 });
		expect(dscpOf('permit ip any any precedence critical').dscp).toEqual({ lo: 40, hi: 47 });
		expect(dscpOf('permit ip any any precedence 0').dscp).toEqual({ lo: 0, hi: 7 });
		expect(dscpOf('permit ipv6 any any dscp cs6', 6).dscp).toEqual({ lo: 48, hi: 48 });
		expect(dscpOf('permit ip any any').dscp).toEqual({ lo: 0, hi: 63 });
	});

	it('keeps what Cisco does not document as conditions', () => {
		// Both on one line, either one twice, and precedence on an IPv6 line.
		expect(dscpOf('permit ip any any dscp ef precedence 5')).toMatchObject({ dscp: { lo: 0, hi: 63 }, conditions: ['dscp ef', 'precedence 5'] });
		expect(dscpOf('permit ip any any dscp ef dscp 10')).toMatchObject({ dscp: { lo: 0, hi: 63 }, conditions: ['dscp ef', 'dscp 10'] });
		expect(dscpOf('permit ipv6 any any precedence 5', 6)).toMatchObject({ dscp: { lo: 0, hi: 63 }, conditions: ['precedence 5'] });
		// tos reaches into the ECN bits, outside the DSCP.
		expect(dscpOf('permit ip any any dscp ef tos 4')).toMatchObject({ dscp: { lo: 46, hi: 46 }, conditions: ['tos 4'] });
	});

	it('does not analyze a value it cannot read, or an NX-OS DSCP mask', () => {
		expect(dscpOf('permit ip any any dscp 64').problem).toMatch(/0 to 63/);
		expect(dscpOf('permit ip any any dscp cs0').problem).toMatch(/not a DSCP value/);
		expect(dscpOf('permit ip any any precedence 8').problem).toMatch(/0 to 7/);
		expect(dscpOf('10 permit ip 192.0.2.0/24 any dscp 33 30').problem).toMatch(/DSCP mask/);
	});

	it('finds lines that DSCP lines make dead', () => {
		const a = acl(`ip access-list extended Q
 10 permit ip any any precedence critical
 20 deny udp any any dscp ef
 30 permit tcp any any dscp 34
 40 deny tcp any any dscp af41
 50 permit ip any any dscp 34`);
		// ef (46) is within precedence 5 (40 to 47); 34 is not, and 50 is covered only for TCP.
		expect(explicit(a)).toEqual(['ok', 'shadowed', 'ok', 'shadowed', 'ok']);
		expect(analyzeAcl(a)[1].by).toEqual([0]);
		const b = acl(`ip access-list extended R
 10 deny ip any any dscp ef
 20 permit ip any any precedence 5
 30 permit ip any any dscp 40`);
		// A single DSCP never covers a precedence.
		expect(explicit(b)).toEqual(['ok', 'ok', 'redundant']);
	});

	it('tests a packet by its DSCP, or names the line when the DSCP is not given', () => {
		const a = acl(`ip access-list extended Q
 10 deny tcp any any eq 443 dscp ef
 20 permit tcp any any eq 443 precedence flash
 30 permit ip any any time-range WORK`);
		const packet = (dscp?: number) => tcp('203.0.113.5', '192.0.2.10', 443, dscp === undefined ? {} : { dscp });
		expect(testPacket(a, packet(46)).decided).toBe(0);
		expect(testPacket(a, packet(26)).decided).toBe(1);
		expect(testPacket(a, packet(0))).toEqual({ decided: 3, conditional: [2], unknown: [] });
		expect(testPacket(a, packet())).toEqual({ decided: 3, conditional: [0, 1, 2], unknown: [] });
		expect(pendingConditions(a.entries[0], packet())).toEqual(['dscp ef']);
		expect(pendingConditions(a.entries[0], packet(0))).toEqual([]);
		expect([readDscpValue(' EF '), readDscpValue('63'), readDscpValue('64'), readDscpValue('cs0'), readDscpValue('')]).toEqual([46, 63, null, null, null]);
	});
});

describe('finding lines that never match', () => {
	it('finds a line shadowed by an earlier broader one', () => {
		const a = acl(`ip access-list extended A
 10 permit ip 10.1.1.0 0.0.0.255 any
 20 deny ip host 10.1.1.5 any`);
		expect(analyzeAcl(a)[1]).toEqual({ status: 'shadowed', by: [0] });
	});

	it('finds a line covered only by several earlier lines together', () => {
		const a = acl(`ip access-list extended A
 10 permit tcp any any eq 80
 20 permit tcp any any neq 80
 30 permit tcp any any eq 443`);
		expect(analyzeAcl(a)[2]).toEqual({ status: 'redundant', by: [1] });
		const b = acl(`ip access-list extended B
 10 permit ip 10.0.0.0 0.0.0.127 any
 20 deny ip 10.0.0.128 0.0.0.127 any
 30 permit ip 10.0.0.0 0.0.0.255 any`);
		expect(analyzeAcl(b)[2]).toEqual({ status: 'shadowed', by: [0, 1] });
	});

	it('works with non-contiguous wildcards', () => {
		// Even and odd addresses together are the whole /24, so the third line is dead; and each
		// of the first two is unneeded on its own, because the /24 would permit the same traffic.
		const a = acl(`ip access-list extended W
 permit ip 10.0.0.0 0.0.0.254 any
 permit ip 10.0.0.1 0.0.0.254 any
 permit ip 10.0.0.0 0.0.0.255 any`);
		expect(explicit(a)).toEqual(['unneeded', 'unneeded', 'redundant']);
		expect(analyzeAcl(a)[2].by).toEqual([0, 1]);
	});

	it('does not call a line dead when only part of it is covered', () => {
		const a = acl(`ip access-list extended A
 10 permit tcp any any established
 20 permit tcp any any
 30 permit tcp 10.0.0.0 0.0.0.255 any eq 22
 40 deny tcp 10.0.0.0 0.0.255.255 any eq 22`);
		// Line 10 is unneeded: line 20 permits all TCP anyway.
		expect(explicit(a)).toEqual(['unneeded', 'ok', 'redundant', 'shadowed']);
		// Established packets meet line 10 first, the rest line 20.
		expect(analyzeAcl(a)[3].by).toEqual([0, 1]);
		const b = acl(`ip access-list extended B
 10 permit tcp any any established
 20 deny tcp any any eq 22
 30 permit tcp 10.0.0.0 0.0.0.255 any`);
		expect(explicit(b)).toEqual(['ok', 'ok', 'ok']);
	});

	it('never uses a line with conditions as proof, but can find it dead', () => {
		const a = acl(`ip access-list extended C
 10 permit tcp any any time-range WORKHOURS
 20 deny tcp any any eq 22
 30 permit ip any any
 40 permit tcp any any eq 80 dscp ef`);
		expect(explicit(a)).toEqual(['ok', 'ok', 'ok', 'redundant']);
	});

	it('finds lines that later lines make unneeded', () => {
		const a = acl(`ip access-list extended U
 10 permit tcp host 10.0.0.1 any eq 22
 20 permit tcp 10.0.0.0 0.0.0.255 any eq 22
 30 deny tcp host 10.0.1.9 any eq 22
 40 permit ip any any`);
		expect(analyzeAcl(a)[0]).toEqual({ status: 'unneeded', by: [1] });
		// Line 30 is needed: without it, 10.0.1.9 would reach the permit at line 40.
		expect(analyzeAcl(a)[2].status).toBe('ok');
	});

	it('keeps logging lines and a deliberate final deny', () => {
		const a = acl(`ip access-list extended L
 10 deny ip host 192.0.2.66 any log
 20 deny ip 192.0.2.0 0.0.0.255 any
 30 permit tcp any any eq 443
 40 deny ip any any`);
		expect(explicit(a)).toEqual(['ok', 'ok', 'ok', 'ok']);
	});

	it('reports why an unreadable line is not analyzed', () => {
		const a = acl('ip access-list extended X\n permit tcp any any eq 443 frobnicate');
		expect(analyzeAcl(a)[0]).toMatchObject({ status: 'unknown', message: expect.stringMatching(/frobnicate/) });
	});
});

describe('testing packets', () => {
	const a = acl(`ip access-list extended EDGE-IN
 10 permit tcp any host 192.0.2.10 eq 443
 20 permit tcp any any established
 30 permit tcp 198.51.100.0 0.0.0.255 host 192.0.2.10 eq 22 time-range WORKHOURS
 40 deny tcp any any eq 22 log`);

	it('finds the first line that matches, or the implicit deny', () => {
		expect(testPacket(a, tcp('203.0.113.5', '192.0.2.10', 443)).decided).toBe(0);
		expect(testPacket(a, tcp('203.0.113.5', '192.0.2.10', 8080)).decided).toBe(4);
		expect(a.entries[4].implicit).toBe(true);
	});

	it('understands established', () => {
		expect(testPacket(a, tcp('203.0.113.5', '192.0.2.20', 8080, { established: true })).decided).toBe(1);
	});

	it('names lines that match only if their conditions hold', () => {
		const r = testPacket(a, tcp('198.51.100.7', '192.0.2.10', 22));
		expect(r).toEqual({ decided: 3, conditional: [2], unknown: [] });
	});

	it('lets IPv6 neighbor solicitations through before the implicit deny, and not router advertisements', () => {
		const text = 'ipv6 access-list V6\n permit tcp any any eq 443';
		const nd = (type: number, platform: 'ios' | 'nxos') => {
			const list = acl(text, platform);
			const r = testPacket(list, { family: 6, protocol: 58, src: ip('fe80::1'), dst: ip('fe80::2'), icmpType: type, icmpCode: 0 });
			return list.entries[r.decided].text;
		};
		expect(nd(135, 'ios')).toBe('permit icmp any any nd-ns');
		expect(nd(134, 'ios')).toBe('deny ipv6 any any');
		expect(nd(135, 'nxos')).toBe('permit icmp any any nd-ns');
		expect(nd(134, 'nxos')).toBe('deny ipv6 any any');
	});
});

describe('prefix-lists', () => {
	const pl = prefixList(`ip prefix-list CUSTOMERS seq 10 permit 10.0.0.0/8 ge 16 le 24
ip prefix-list CUSTOMERS deny 10.1.0.0/16
ip prefix-list CUSTOMERS seq 5 deny 10.99.0.0/16 le 32
ip prefix-list CUSTOMERS permit 0.0.0.0/0`);

	it('orders by sequence number, numbering the rest in fives', () => {
		expect(pl.entries.map((e) => e.seq)).toEqual([5, 10, 15, 20]);
		expect(pl.entries[1]).toMatchObject({ lo: 16, hi: 24 });
	});

	it('matches routes by prefix and length', () => {
		const route = (r: string) => {
			const [a, l] = r.split('/');
			const d = testRoute(pl, ip(a), Number(l)).decided;
			return d === null ? 'implicit deny' : pl.entries[d].seq;
		};
		expect(route('10.99.5.0/24')).toBe(5);
		expect(route('10.20.0.0/16')).toBe(10);
		expect(route('10.20.30.0/25')).toBe('implicit deny');
		expect(route('0.0.0.0/0')).toBe(20);
		expect(route('10.0.0.0/8')).toBe('implicit deny');
	});

	it('finds a line the earlier ones make dead', () => {
		// 10.1.0.0/16 exactly is already permitted by "10.0.0.0/8 ge 16 le 24".
		expect(analyzePrefixList(pl)[2]).toEqual({ status: 'shadowed', by: [1] });
	});

	it('finds a line covered by two halves together', () => {
		const p = prefixList(`ip prefix-list P permit 10.0.0.0/9 le 24
ip prefix-list P permit 10.128.0.0/9 le 24
ip prefix-list P permit 10.0.0.0/8 ge 16 le 20`);
		expect(analyzePrefixList(p)[2]).toEqual({ status: 'redundant', by: [0, 1] });
	});

	it('rejects ge and le the router would refuse', () => {
		const p = prefixList(`ip prefix-list P permit 10.0.0.0/16 ge 16
ip prefix-list P permit 10.0.0.0/16 ge 24 le 20
ipv6 prefix-list Q permit 2001:db8::/32 le 129`);
		expect(p.entries[0].problem).toMatch(/must be greater/);
		expect(p.entries[1].problem).toMatch(/less than ge/);
		expect(parseConfig('ipv6 prefix-list Q permit 2001:db8::/32 le 129').lists[0]).toMatchObject({ entries: [{ problem: expect.stringMatching(/128/) }] });
	});

	it('says where a line of the other family belongs', () => {
		expect(prefixList('ip prefix-list P permit 2001:db8::/32').entries[0]).toMatchObject({
			rejected: true,
			problem: '"2001:db8::/32" is an IPv6 prefix in an IPv4 list; it belongs in an "ipv6 prefix-list".',
		});
		expect(prefixList('ipv6 prefix-list Q permit 192.0.2.0/24').entries[0].problem).toBe('"192.0.2.0/24" is an IPv4 prefix in an IPv6 list; it belongs in an "ip prefix-list".');
		const a = acl(`ip access-list extended A
 permit ip host 2001:db8::1 any
 permit ip 2001:db8::/32 any
ipv6 access-list B
 permit ipv6 192.0.2.0/24 any`);
		expect(a.entries[0].problem).toBe('"2001:db8::1" is an IPv6 address in an IPv4 list; it belongs in an "ipv6 access-list".');
		expect(a.entries[1].problem).toBe('"2001:db8::/32" is an IPv6 prefix in an IPv4 list; it belongs in an "ipv6 access-list".');
		const b = parseConfig('ipv6 access-list B\n permit ipv6 192.0.2.0/24 any').lists[0] as Acl;
		expect(b.entries[0].problem).toBe('"192.0.2.0/24" is an IPv4 prefix in an IPv6 list; it belongs in an "ip access-list".');
	});
});

// --- Exhaustive cross-check

// A small seeded random generator, so failures repeat.
function rng(seed: number) {
	return () => {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		return seed / 0x7fffffff;
	};
}

describe('the analysis agrees with brute force', () => {
	// Every address, port and ICMP pattern the random lines use, and a value just either side of
	// each boundary, so every distinct packet behavior is represented.
	const ADDRESSES = ['any', 'host 10.0.0.1', 'host 10.0.0.2', '10.0.0.0 0.0.0.1', '10.0.0.2 0.0.0.1', '10.0.0.0 0.0.0.3', '10.0.0.0 0.0.0.2', '10.0.0.1 0.0.0.2', 'object-group G1', 'object-group G2'];
	// G1 is .1, .2 and .3 (a netmask member); G2 is .0 to .2 (a range); S1 is used as the protocol.
	const GROUPS = ['object-group network G1', ' host 10.0.0.1', ' 10.0.0.2 255.255.255.254', 'object-group network G2', ' range 10.0.0.0 10.0.0.2', 'object-group service S1', ' tcp eq 22', ' udp range 20 23', ' icmp echo'];
	const PORTS = ['', 'eq 22', 'eq 22 80', 'range 20 23', 'gt 79', 'neq 22', 'lt 23'];
	const UNIVERSE_ADDRESSES = ['10.0.0.0', '10.0.0.1', '10.0.0.2', '10.0.0.3', '192.0.2.1'].map(ip);
	const UNIVERSE_PORTS = [0, 20, 22, 23, 24, 79, 80, 81];
	// The DSCP options split the 64 values into these classes: none of them, precedence 4 alone,
	// af41 (34, in precedence 4), dscp 40 (in precedence 5), precedence 5 alone, and ef (46).
	const MARKS = ['dscp ef', 'dscp 40', 'dscp af41', 'precedence 5', 'precedence flash-override'];
	const UNIVERSE_DSCP = [0, 32, 34, 40, 41, 46];

	const packets: Packet[] = [];
	for (const src of UNIVERSE_ADDRESSES)
		for (const dst of UNIVERSE_ADDRESSES)
			for (const dscp of UNIVERSE_DSCP) {
				for (const dport of UNIVERSE_PORTS) {
					packets.push({ family: 4, protocol: 6, src, dst, dport, established: false, dscp });
					packets.push({ family: 4, protocol: 6, src, dst, dport, established: true, dscp });
					packets.push({ family: 4, protocol: 17, src, dst, dport, dscp });
				}
				for (const icmpType of [0, 3, 8]) packets.push({ family: 4, protocol: 1, src, dst, icmpType, icmpCode: 0, dscp });
				packets.push({ family: 4, protocol: 47, src, dst, dscp });
			}

	function randomAcl(next: () => number) {
		const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)];
		const lines = Array.from({ length: 3 + Math.floor(next() * 6) }, () => {
			const action = pick(['permit', 'deny']);
			const proto = pick(['ip', 'tcp', 'udp', 'icmp', 'object-group S1']);
			const ported = proto === 'tcp' || proto === 'udp';
			const parts = [action, proto, pick(ADDRESSES), pick(ADDRESSES)];
			if (ported) parts.push(pick(PORTS));
			if (proto === 'icmp') parts.push(pick(['', 'echo', 'echo-reply']));
			if (proto === 'tcp' && next() < 0.2) parts.push('established');
			if (next() < 0.45) parts.push(pick(MARKS));
			if (next() < 0.1) parts.push('log');
			if (parts.length === 4 && next() < 0.15) parts.push('fragments');
			return ` ${parts.filter(Boolean).join(' ')}`;
		});
		return acl([...GROUPS, 'ip access-list extended R', ...lines].join('\n'));
	}

	// Plain first match, written independently of the analysis.
	const decide = (a: Acl, packet: Packet, skip = -1) => {
		const r = testPacket({ ...a, entries: a.entries.filter((_, i) => i !== skip) }, packet);
		const entries = a.entries.filter((_, i) => i !== skip);
		return { index: a.entries.indexOf(entries[r.decided]), action: entries[r.decided].action };
	};

	// Fragments after the first, as the IOS-XE guide has lines meet them: by addresses, protocol and
	// DSCP; a deny that names ports, an ICMP type or established passes over them.
	const fragments = packets.filter((p) => !p.established && (p.dport ?? 0) === 0 && (p.icmpType ?? 0) === 0);
	const decideFragment = (a: Acl, p: Packet, skip = -1) => {
		const index = a.entries.findIndex((e, i) => {
			if (i === skip || (e.layer4 && e.action === 'deny')) return false;
			return e.boxes!.some(
				(b) => p.protocol >= b.proto.lo && p.protocol <= b.proto.hi && (p.src & b.src.care) === b.src.value && (p.dst & b.dst.care) === b.dst.value && p.dscp! >= b.dscp.lo && p.dscp! <= b.dscp.hi,
			);
		});
		return { index, action: a.entries[index].action };
	};

	it('on 400 random ACLs', () => {
		const next = rng(20261114);
		let checked = 0;
		// Dead lines with a DSCP option, and dead lines that a DSCP line helps take.
		let deadMarked = 0;
		let takenByMarked = 0;
		let deadFragments = 0;
		for (let n = 0; n < 400; n++) {
			const a = randomAcl(next);
			const findings = analyzeAcl(a);
			// What decides each packet. Taking a line out can only change the packets it decided.
			const decided = packets.map((p) => decide(a, p));
			const decidedFragments = fragments.map((p) => decideFragment(a, p));
			const firstMatches = new Set(decided.map((d) => d.index));
			const fragmentMatches = new Set(decidedFragments.map((d) => d.index));
			a.entries.forEach((entry, i) => {
				if (entry.implicit) return;
				const { status } = findings[i];
				const context = `${a.entries.map((e) => e.text).join(' | ')} -> line ${i}: ${status}`;
				expect(status, context).not.toBe('unknown');
				// A line that names ports is judged by whole packets, any other by later fragments as well,
				// and one with "fragments" by those alone.
				const onlyFragments = entry.conditions.includes('fragments');
				const withFragments = onlyFragments || !entry.layer4;
				const neverMatches = (onlyFragments || !firstMatches.has(i)) && !(withFragments && fragmentMatches.has(i));
				if (onlyFragments && neverMatches) deadFragments++;
				expect(status === 'shadowed' || status === 'redundant', context).toBe(neverMatches);
				const removable = packets.every((p, k) => decided[k].index !== i || decide(a, p, i).action === entry.action) &&
					fragments.every((p, k) => decidedFragments[k].index !== i || decideFragment(a, p, i).action === entry.action);
				if (status === 'unneeded') expect(removable, context).toBe(true);
				// "ok" may still be removable only when the implicit deny would do its work.
				if (status === 'ok' && removable) expect(entry.action === 'deny' || entry.logs, context).toBe(true);
				if (neverMatches && entry.dscp) deadMarked++;
				if (neverMatches && findings[i].by.some((j) => a.entries[j].dscp)) takenByMarked++;
				checked++;
			});
			// A cleaned-up list decides every packet exactly as the original does.
			const removed = new Set(removableLines(a));
			const cleaned = { ...a, entries: a.entries.filter((_, i) => !removed.has(i)) };
			const lines = a.entries.map((e) => e.text).join(' | ');
			if (removed.size) {
				expect(packets.filter((p, k) => decide(cleaned, p).action !== decided[k].action), lines).toEqual([]);
				expect(fragments.filter((p, k) => decideFragment(cleaned, p).action !== decidedFragments[k].action), lines).toEqual([]);
			}
		}
		expect(checked).toBeGreaterThan(1500);
		expect(deadFragments, 'dead lines with fragments').toBeGreaterThan(10);
		expect(deadMarked, 'dead lines with a DSCP option').toBeGreaterThan(30);
		expect(takenByMarked, 'dead lines taken partly by a DSCP line').toBeGreaterThan(30);
	}, SLOW);

	it('on 400 random prefix-lists', () => {
		const next = rng(5);
		const routes: [bigint, number][] = [];
		// Every route inside 10.0.0.0/21 from /21 to /27, one shorter route on the way to it for each
		// length from /0, and one route elsewhere at every length.
		const masked = (a: string, length: number) => (length === 0 ? 0n : (ip(a) >> BigInt(32 - length)) << BigInt(32 - length));
		for (let length = 0; length <= 27; length++) {
			if (length <= 21) routes.push([masked('10.0.0.0', length), length]);
			else for (let k = 0; k < 2 ** (length - 21); k++) routes.push([ip('10.0.0.0') + (BigInt(k) << BigInt(32 - length)), length]);
			routes.push([masked('192.0.2.0', length), length]);
		}
		const NETWORKS = ['10.0.0.0/21', '10.0.0.0/22', '10.0.4.0/22', '10.0.0.0/23', '10.0.2.0/23', '10.0.0.0/24', '10.0.1.0/24', '0.0.0.0/0'];
		for (let n = 0; n < 400; n++) {
			const lines = Array.from({ length: 2 + Math.floor(next() * 5) }, () => {
				const net = NETWORKS[Math.floor(next() * NETWORKS.length)];
				const len = Number(net.split('/')[1]);
				const ge = next() < 0.5 ? Math.max(len + 1, 21 + Math.floor(next() * 5)) : undefined;
				const le = next() < 0.6 ? Math.max(ge ?? len, len) + Math.floor(next() * 3) : undefined;
				const geText = ge !== undefined && ge > len && ge <= 26 ? ` ge ${ge}` : '';
				const leText = le !== undefined && le <= 26 && le >= (ge ?? len) ? ` le ${le}` : '';
				return `ip prefix-list R ${next() < 0.5 ? 'permit' : 'deny'} ${net}${geText}${leText}`;
			});
			const p = prefixList(lines.join('\n'));
			const findings = analyzePrefixList(p);
			const decideRoute = (skip: number, [net, len]: [bigint, number]) => {
				const entries = p.entries.filter((_, i) => i !== skip);
				const d = testRoute({ ...p, entries }, net, len).decided;
				return { index: d === null ? -1 : p.entries.indexOf(entries[d]), action: d === null ? 'deny' : entries[d].action };
			};
			const firstMatches = new Set(routes.map((r) => decideRoute(-1, r).index));
			p.entries.forEach((entry, i) => {
				if (entry.problem) return;
				const { status } = findings[i];
				const context = `${lines.join(' | ')} -> line ${i}: ${status}`;
				expect(status === 'shadowed' || status === 'redundant', context).toBe(!firstMatches.has(i));
				const removable = routes.every((r) => decideRoute(-1, r).action === decideRoute(i, r).action);
				if (status === 'unneeded') expect(removable, context).toBe(true);
				if (status === 'ok' && removable) expect(entry.action, context).toBe('deny');
			});
			const removed = new Set(removableLines(p));
			const cleanedEntries = p.entries.filter((_, i) => !removed.has(i));
			for (const [net, len] of routes) {
				const before = testRoute(p, net, len).decided;
				const after = testRoute({ ...p, entries: cleanedEntries }, net, len).decided;
				expect(after === null ? 'deny' : cleanedEntries[after].action, lines.join(' | ')).toBe(before === null ? 'deny' : p.entries[before].action);
			}
		}
	});
});

describe('the sample configuration', () => {
	const parsed = parseConfig(SAMPLE_CONFIG);
	const find = (name: string) => parsed.lists.find((l) => l.name === name)!;
	// Every explicit line as "seq status [seqs it is decided by]".
	const summary = (name: string) => {
		const list = find(name);
		const findings = list.kind === 'acl' ? analyzeAcl(list) : analyzePrefixList(list);
		return list.entries
			.map((e, i) => ({ e, f: findings[i] }))
			.filter(({ e }) => !('implicit' in e && e.implicit))
			.map(({ e, f }) => `${e.seq} ${f.status}${f.by.length ? ` ${f.by.map((j) => list.entries[j].seq).join(',')}` : ''}`);
	};

	it('is read as IOS-XE, with every list found', () => {
		expect(parsed.platform).toBe('ios');
		expect(parsed.lists.map((l) => `${l.kind} ${l.name} v${l.family}`)).toEqual([
			'acl INTERNET-IN v4',
			'acl 10 v4',
			'acl INTERNET-IN-V6 v6',
			'prefix-list CUSTOMER-IN v4',
			'prefix-list CUSTOMER-IN-V6 v6',
		]);
	});

	it('shows each finding its remarks describe in INTERNET-IN', () => {
		expect(summary('INTERNET-IN')).toEqual([
			'10 ok',
			'20 redundant 10',
			'30 shadowed 10',
			'40 ok',
			'50 unneeded 70',
			'60 unneeded 70',
			'70 redundant 50,60',
			'80 unneeded 90',
			'90 ok',
			'100 ok',
			'110 ok',
			'120 ok',
			'130 ok',
			'131 ok',
			'132 redundant 40,131',
			'133 unknown',
			'140 ok',
			'150 ok',
			'160 redundant 150',
			'170 ok',
			'180 ok',
			'1000 ok',
			'1010 shadowed 40,1000',
		]);
		const acl = find('INTERNET-IN') as Acl;
		const bySeq = (seq: number) => acl.entries.find((e) => e.seq === seq)!;
		expect(bySeq(100).notes[0].message).toMatch(/host bits/);
		expect(bySeq(110).conditions).toEqual(['time-range MAINTENANCE']);
		expect(bySeq(130).boxes).toHaveLength(4);
		expect(bySeq(130).notes[0].message).toMatch(/PARTNER-LABS.*takes a netmask \(here 255\.255\.0\.0\)/);
		expect(bySeq(133).problem).toMatch(/"VENDORS" is not in the pasted configuration/);
		expect(bySeq(180).text).toBe('permit udp any host 192.0.2.53 eq ntp');
		expect(bySeq(70).remark).toMatch(/only one side can be removed/);
	});

	it('shows the standard ACL findings', () => {
		expect(summary('10')).toEqual(['10 ok', '20 redundant 10', '30 ok', '40 ok']);
		expect((find('10') as Acl).entries[2].notes[0].message).toMatch(/not contiguous/);
	});

	it('shows the IPv6 findings, and the final deny blocking neighbor discovery', () => {
		expect(summary('INTERNET-IN-V6')).toEqual(['10 ok', '20 ok', '25 shadowed 10,20', '30 ok', '40 ok']);
		const acl = find('INTERNET-IN-V6') as Acl;
		const blocked = blocksNeighborDiscovery(acl);
		expect([...blocked.keys()].map((i) => acl.entries[i].seq)).toEqual([40]);
		expect(blocked.get(4)!.sort()).toEqual(['neighbor advertisements', 'neighbor solicitations']);
	});

	it('shows the prefix-list findings', () => {
		expect(summary('CUSTOMER-IN')).toEqual([
			'5 ok',
			'10 ok',
			'15 ok',
			'20 ok',
			'25 shadowed 20',
			'30 ok',
			'35 ok',
			'40 ok',
			'45 redundant 35,40',
			'50 redundant 10',
			'55 rejected',
			'60 ok',
		]);
		expect(summary('CUSTOMER-IN-V6')).toEqual(['10 ok', '20 redundant 10']);
		const pl = find('CUSTOMER-IN') as PrefixList;
		expect(pl.entries.at(-1)!.notes[0].message).toMatch(/host bits/);
	});

	it('gives the answer each suggested try describes', () => {
		const answers = SAMPLE_TRIES.map((t) => {
			const list = find(t.list);
			if (list.kind === 'acl' && t.packet) {
				const p = t.packet;
				const r = testPacket(list, { family: list.family, ...p, src: ip(p.src), dst: ip(p.dst) });
				return `${list.entries[r.decided].seq} conditional ${r.conditional.map((i) => list.entries[i].seq)} unknown ${r.unknown.map((i) => list.entries[i].seq)}`;
			}
			const [a, l] = t.route!.split('/');
			const r = testRoute(list as PrefixList, ip(a), Number(l));
			return r.decided === null ? 'implicit deny' : `${(list as PrefixList).entries[r.decided].seq}`;
		});
		expect(answers).toEqual([
			'10 conditional  unknown ',
			'120 conditional 110 unknown ',
			// Line 130 is a TCP line, so it cannot match an ICMP packet even though it is not analyzed.
			'150 conditional  unknown ',
			'131 conditional  unknown ',
			'40 conditional  unknown ',
			// Seq 55 is rejected by the router, so it is not listed as a line that might match.
			'implicit deny',
			'20',
		]);
	});

	it('still lists an unanalyzed line that could match', () => {
		const acl = find('INTERNET-IN') as Acl;
		const r = testPacket(acl, tcp('198.51.100.9', '192.0.2.30', 443));
		expect(r.unknown.map((i) => acl.entries[i].seq)).toEqual([133]);
	});
});

describe('cleaning up', () => {
	const parsed = parseConfig(SAMPLE_CONFIG);
	const list = (name: string) => parsed.lists.find((l) => l.name === name)!;

	it('drops unneeded lines one at a time, keeping the broad line, then redundant ones', () => {
		const acl = list('INTERNET-IN') as Acl;
		expect(removableLines(acl).map((i) => acl.entries[i].seq)).toEqual([20, 50, 60, 80, 132, 160]);
		const pl = list('CUSTOMER-IN') as PrefixList;
		expect(removableLines(pl).map((i) => pl.entries[i].seq)).toEqual([45, 50]);
	});

	it('writes the list back as configuration, remarks included', () => {
		const NL = String.fromCharCode(10);
		const acl = list('10') as Acl;
		expect(listText(acl, removableLines(acl))).toBe(
			['access-list 10 remark Management network', 'access-list 10 permit 10.10.0.0 0.0.255.255', 'access-list 10 remark Non-contiguous wildcard: the .1 gateway in every 10.20.x.0/24', 'access-list 10 permit 10.20.0.1 0.0.255.0', 'access-list 10 deny any log'].join(NL),
		);
		const v6 = list('INTERNET-IN-V6') as Acl;
		expect(listText(v6).split(NL).slice(0, 3)).toEqual(['ipv6 access-list INTERNET-IN-V6', ' sequence 10 permit tcp any host 2001:db8:100::10 eq 443', ' remark A bad network is denied, but only after line 10 lets it reach the web server']);
		// Read back, the cleaned text gives the same lists.
		const named = list('INTERNET-IN') as Acl;
		const again = parseConfig(listText(named, removableLines(named))).lists[0] as Acl;
		expect(again.entries.filter((e) => !e.implicit).map((e) => e.seq)).toEqual(named.entries.filter((e, i) => !e.implicit && !removableLines(named).includes(i)).map((e) => e.seq));
	});

	it('answers the page through the worker handler', () => {
		const analyzed = handle({ kind: 'analyze', text: SAMPLE_CONFIG, platform: 'auto' });
		expect(analyzed.kind === 'analyzed' && analyzed.reports.length).toBe(5);
		expect(analyzed.kind === 'analyzed' && analyzed.reports[2].neighborDiscovery.map(([i]) => i)).toEqual([4]);
		const cleaned = handle({ kind: 'clean', text: SAMPLE_CONFIG, platform: 'auto', list: 1 });
		expect(cleaned).toMatchObject({ kind: 'cleaned', list: 1, removed: [1] });
		// The worker's answer must survive structuredClone (BigInt, Infinity).
		expect(structuredClone(analyzed)).toEqual(analyzed);
	});
});

describe('object groups', () => {
	const line = (config: string[], platform: 'ios' | 'nxos' = 'ios') => (parseConfig(config.join('\n'), platform).lists.find((l) => l.kind === 'acl') as Acl).entries[0];
	const matches = (entry: { boxes: { src: { value: bigint; care: bigint } }[] | null }, address: string) =>
		entry.boxes!.some((b) => (ip(address) & b.src.care) === b.src.value);

	it('reads IOS network groups: host, netmask, prefix, range, any and nesting', () => {
		const e = line([
			'ip access-list extended A',
			' permit ip object-group SRC any',
			'object-group network SRC',
			' description Sources',
			' host 192.0.2.1',
			' 198.51.100.0 255.255.255.128',
			' range 203.0.113.10 203.0.113.12',
			' group-object INNER',
			'object-group network INNER',
			' 10.0.0.0 /8',
		]);
		expect(e.problem).toBeUndefined();
		for (const a of ['192.0.2.1', '198.51.100.127', '203.0.113.10', '203.0.113.12', '10.9.9.9']) expect(matches(e, a), a).toBe(true);
		for (const a of ['192.0.2.2', '198.51.100.128', '203.0.113.13', '11.0.0.0']) expect(matches(e, a), a).toBe(false);
	});

	it('flags a wildcard typed into an IOS network group, which takes a netmask', () => {
		const e = line(['object-group network G', ' 10.1.0.0 0.0.255.255', ' host 10.2.0.1', 'ip access-list extended A', ' permit ip object-group G any']);
		expect(e.notes[0].message).toMatch(/is a wildcard, but an IOS network group takes a netmask \(here 255\.255\.0\.0\)/);
		expect(matches(e, '10.2.0.1')).toBe(true);
		expect(matches(e, '10.1.5.5')).toBe(false);
	});

	it('reads IOS service groups in place of the protocol', () => {
		const a = acl([
			'object-group service SVC',
			' tcp eq www',
			' tcp-udp eq domain',
			' tcp source range 1 1023 eq 22',
			' icmp echo',
			' esp',
			' group-object MORE',
			'object-group service MORE',
			' udp eq ntp',
			'ip access-list extended A',
			' permit object-group SVC any host 192.0.2.1',
		].join('\n'));
		// 0 is the group line, 1 the implicit deny.
		const hit = (packet: Partial<Packet>) => testPacket(a, { family: 4, protocol: 6, src: ip('203.0.113.1'), dst: ip('192.0.2.1'), sport: 50000, dport: 80, ...packet }).decided;
		expect(hit({})).toBe(0);
		expect(hit({ protocol: 17, dport: 53 })).toBe(0);
		expect(hit({ protocol: 6, dport: 53 })).toBe(0);
		expect(hit({ protocol: 6, sport: 1000, dport: 22 })).toBe(0);
		expect(hit({ protocol: 6, sport: 50000, dport: 22 })).toBe(1);
		expect(hit({ protocol: 1, icmpType: 8, icmpCode: 0 })).toBe(0);
		expect(hit({ protocol: 1, icmpType: 0, icmpCode: 0 })).toBe(1);
		expect(hit({ protocol: 50 })).toBe(0);
		expect(hit({ protocol: 17, dport: 123 })).toBe(0);
		expect(hit({ protocol: 17, dport: 161 })).toBe(1);
	});

	it('reads NX-OS address and port groups', () => {
		const config = [
			'object-group ip address SERVERS',
			'  10 host 192.0.2.10',
			'  20 198.51.100.0/25',
			'  30 203.0.113.0 0.0.0.255',
			'object-group ip port WEB',
			'  10 eq www',
			'  20 range 8000 8080',
			'object-group ipv6 address V6',
			'  10 2001:db8::/64',
			'ip access-list A',
			'  10 permit tcp any addrgroup SERVERS portgroup WEB',
			'ipv6 access-list B',
			'  10 permit tcp addrgroup V6 any eq 443',
		];
		const parsed = parseConfig(config.join('\n'));
		expect(parsed.platform).toBe('nxos');
		const [a, b] = parsed.lists as Acl[];
		const test = (dst: string, dport: number) => a.entries[testPacket(a, tcp('192.0.2.99', dst, dport)).decided].seq;
		expect(test('192.0.2.10', 80)).toBe(10);
		expect(test('203.0.113.200', 8080)).toBe(10);
		expect(test('198.51.100.200', 80)).toBe(Infinity);
		expect(test('192.0.2.10', 443)).toBe(Infinity);
		expect(b.entries[0].problem).toBeUndefined();
		expect(b.entries[0].boxes![0].src.care).toBe(((1n << 64n) - 1n) << 64n);
	});

	it('finds lines shadowed through a group', () => {
		const a = acl(['object-group network HALVES', ' 10.0.0.0 255.255.255.128', ' 10.0.0.128 255.255.255.128', 'ip access-list extended A', ' 10 permit ip object-group HALVES any', ' 20 deny ip 10.0.0.0 0.0.0.255 any'].join('\n'));
		expect(analyzeAcl(a)[1]).toEqual({ status: 'shadowed', by: [0] });
	});

	it('does not guess about groups it cannot use', () => {
		const problem = (config: string[]) => line(config).problem;
		expect(problem(['ip access-list extended A', ' permit ip object-group NOPE any'])).toMatch(/"NOPE" is not in the pasted configuration/);
		expect(problem(['object-group network L1', ' group-object L2', 'object-group network L2', ' group-object L1', 'ip access-list extended A', ' permit ip object-group L1 any'])).toMatch(/contains itself/);
		expect(problem(['object-group service S', ' tcp eq 22', 'ip access-list extended A', ' permit ip object-group S any'])).toMatch(/is a service group, not a network group/);
		expect(problem(['object-group network G', ' fqdn www.example.com', 'ip access-list extended A', ' permit ip object-group G any'])).toMatch(/not something this tool reads/);
		expect(problem(['object-group network G', ' host 10.0.0.1', 'ipv6 access-list A', ' permit ipv6 object-group G any'])).toMatch(/holds IPv4 addresses, not IPv6/);
	});

	it('refuses to analyze a line whose groups multiply past the limit', () => {
		const big = Array.from({ length: 70 }, (_, i) => ` host 10.0.${i}.1`);
		const e = line(['object-group network BIG', ...big, 'ip access-list extended A', ' permit ip object-group BIG object-group BIG']);
		expect(e.problem).toMatch(/4,900 separate matches/);
	});
});

// Found by a search for wrong answers on 2026-12-25.
describe('awkward but valid configuration', () => {
	const x = (body: string) => acl(`ip access-list extended X\n${body}`);
	const seqs = (a: Acl) => a.entries.filter((e) => !e.implicit && !e.rejected).map((e) => e.seq);

	it('keeps reading a list past a comment, and an object group past comments and blank lines', () => {
		expect(seqs(x(' permit tcp any any eq 80\n ! the rest\n!\n deny ip any any'))).toEqual([10, 20]);
		const a = acl(`object-group network G
 ! servers
 host 10.0.0.1

 host 10.0.0.2
!
object-group network G
 host 10.0.0.3
!
interface Vlan1
 ip address 10.9.9.9 255.255.255.0
!
ip access-list extended X
 deny ip object-group G any
 permit ip host 10.0.0.2 any
 permit ip host 10.0.0.3 any
 permit ip host 10.9.9.9 any`);
		expect(explicit(a)).toEqual(['ok', 'shadowed', 'shadowed', 'ok']);
	});

	it('reads groups and lists from a paste where every line is set in', () => {
		const a = acl([' object-group network G', '  host 10.0.0.1', ' !', ' interface Vlan1', '  shutdown', ' ip access-list extended X', '  permit ip object-group G any', ' interface Vlan2'].join('\n'));
		expect(explicit(a)).toEqual(['ok']);
	});

	it('keeps the list going past lines it does not read, and names them', () => {
		const a = x(' permit tcp any any eq 80\n evaluate MIRROR\n frobnicate now\n permit udp any any\n permit ip any any');
		expect(seqs(a)).toEqual([10, 20, 30, 40, 50]);
		expect(explicit(a)).toEqual(['ok', 'unknown', 'unknown', 'unneeded', 'ok']);
		expect(testPacket(a, tcp('10.0.0.1', '10.0.0.2', 22)).unknown).toEqual([1, 2]);
		const d = acl('access-list 101 dynamic GUEST timeout 5 permit ip any any\naccess-list 101 deny ip any any');
		expect(explicit(d)).toEqual(['unknown', 'ok']);
	});

	it('numbers a line 10 above the last, and a prefix-list line 5 above', () => {
		expect(seqs(x(' 15 permit ip host 10.0.0.1 any\n permit ip host 10.0.0.2 any\n 20 permit ip host 10.0.0.3 any'))).toEqual([15, 20, 25]);
		const p = prefixList('ip prefix-list P seq 3 permit 10.0.0.0/8\nip prefix-list P permit 11.0.0.0/8\nip prefix-list P permit 12.0.0.0/8');
		expect(p.entries.map((e) => e.seq)).toEqual([3, 8, 13]);
		const nx = parseConfig('ip access-list X\n 10 remark web\n 20 permit tcp any 10.0.0.0/8 eq 80\n 30 remark rest\n deny ip any any').lists[0] as Acl;
		expect(seqs(nx)).toEqual([20, 40]);
	});

	it('takes lines out with "no", as the router does', () => {
		const a = x(' 10 permit tcp any any eq 80\n 20 deny ip any any\n no 20\n 20 permit udp any any\n no permit tcp any any eq 80');
		expect(a.entries.map((e) => e.text)).toEqual(['20 permit udp any any', 'deny ip any any']);
		const n = acl('access-list 101 permit ip any any\nno access-list 101\naccess-list 101 deny ip any any');
		expect(explicit(n)).toEqual(['ok']);
		const p = prefixList('ip prefix-list P seq 5 permit 10.0.0.0/8\nip prefix-list P seq 10 deny 0.0.0.0/0 le 32\nno ip prefix-list P seq 5');
		expect(p.entries.map((e) => e.seq)).toEqual([10]);
		expect(parseConfig('ip access-list extended X\n permit ip any any\nno ip access-list extended X').lists).toEqual([]);
		const g = acl('object-group network G\n host 10.0.0.1\n host 10.0.0.2\n no host 10.0.0.1\nip access-list extended X\n deny ip object-group G any\n permit ip host 10.0.0.1 any');
		expect(explicit(g)).toEqual(['ok', 'ok']);
	});

	it('does not move a line that is already further down the list on IOS-XE', () => {
		const body = ' 10 deny tcp any any eq 23\n 20 permit ip any any\n 5 permit ip any any';
		expect(x(body).entries[0]).toMatchObject({ seq: 5, rejected: true });
		const nx = parseConfig(`ip access-list X\n${body}`).lists[0] as Acl;
		expect(nx.entries[0].rejected).toBeUndefined();
	});

	it('never takes an option after log for a cookie', () => {
		const a = acl('ipv6 access-list X\n deny ipv6 any any log undetermined-transport\n permit tcp any any eq 443');
		expect(a.entries[0].conditions).toEqual(['undetermined-transport']);
		expect(explicit(a)).toEqual(['ok', 'ok']);
		expect(x(' permit tcp any any eq 22 log SSH-IN').entries[0]).toMatchObject({ logs: true, conditions: [] });
	});

	it('reads the sequence number at the end of an IPv6 line', () => {
		const a = acl('ipv6 access-list X\n permit tcp any any eq 443 sequence 20\n deny ipv6 any any log sequence 10');
		expect(a.entries.map((e) => e.seq).slice(0, 2)).toEqual([10, 20]);
		expect(explicit(a)).toEqual(['ok', 'shadowed']);
	});

	it('does not read a bare address in an extended line as a host', () => {
		expect(explicit(x(' permit ip 10.0.0.1 any\n permit tcp any 10.0.0.1 eq 80'))).toEqual(['unknown', 'unknown']);
	});

	it('knows that a deny with ports lets later fragments pass', () => {
		expect(explicit(x(' deny tcp any any range 0 65535 log\n deny tcp any any fragments\n permit ip any any'))).toEqual(['ok', 'ok', 'ok']);
		expect(explicit(x(' deny tcp any any range 0 65535 log\n deny tcp any any\n permit ip any any'))).toEqual(['ok', 'ok', 'ok']);
		// A permit with ports takes them, so this deny comes too late.
		expect(explicit(x(' permit tcp any host 10.0.0.1 eq 80\n deny tcp any host 10.0.0.1 fragments'))).toEqual(['ok', 'shadowed']);
		// The IOS-XE guide is on IPv4: on NX-OS nothing is claimed.
		expect(explicit(parseConfig('ip access-list X\n permit tcp any host 10.0.0.1 eq 80\n deny tcp any host 10.0.0.1 fragments').lists[0] as Acl)).toEqual(['ok', 'ok']);
	});

	it('permits everything while a list has no line, and denies once it has one', () => {
		const empty = x('');
		expect(empty.empty).toBe(true);
		expect(empty.entries.map((e) => [e.action, e.implicit, e.empty])).toEqual([['permit', true, true]]);
		expect(x(' permit udp any any').empty).toBe(false);
	});

	it('opens no list for commands that are not one', () => {
		expect(parseConfig('ip access-list persistent\nip access-list match-local-traffic').lists).toEqual([]);
	});

	it('writes every remark and setting back, and never a line the router rejects', () => {
		const a = x(' remark one\n remark two\n 10 permit tcp any any eq 80\n 10 deny tcp any any\n 20 permit tcp any any\n remark three\n remark four\n 30 deny ip any any\n remark end');
		expect(listText(a, removableLines(a))).toBe('ip access-list extended X\n 20 permit tcp any any\n remark three\n remark four\n 30 deny ip any any\n remark end');
		const nx = parseConfig('ip access-list X\n statistics per-entry\n 10 permit ip any any').lists[0] as Acl;
		expect(listText(nx)).toBe('ip access-list X\n statistics per-entry\n 10 permit ip any any');
	});
});

describe('the simple sample', () => {
	const parsed = parseConfig(SIMPLE_CONFIG);
	const [acl, pl] = parsed.lists as [Acl, PrefixList];

	it('shows one finding of each common kind', () => {
		expect(parsed.lists.map((l) => l.name)).toEqual(['OFFICE-IN', 'FROM-ISP']);
		const f = analyzeAcl(acl);
		expect(acl.entries.filter((e) => !e.implicit).map((e, i) => `${e.seq} ${f[i].status}${f[i].by.length ? ` ${f[i].by.map((j) => acl.entries[j].seq)}` : ''}`)).toEqual([
			'10 ok',
			'20 ok',
			'30 shadowed 10',
			'40 redundant 10',
			'50 ok',
			'60 ok',
		]);
		expect(analyzePrefixList(pl).map((x) => x.status)).toEqual(['ok', 'shadowed']);
	});

	it('gives the answer each suggested try describes', () => {
		const answers = SIMPLE_TRIES.map((t) => {
			if (t.packet) {
				const p = t.packet;
				return acl.entries[testPacket(acl, { family: 4, ...p, src: ip(p.src), dst: ip(p.dst) }).decided].seq;
			}
			const [a, l] = t.route!.split('/');
			const d = testRoute(pl, ip(a), Number(l)).decided;
			return d === null ? 'implicit deny' : pl.entries[d].seq;
		});
		expect(answers).toEqual([10, 60, 10, 'implicit deny']);
	});

	it('is listed with the complex sample, each with its own tries', () => {
		expect(SAMPLES.map((s) => [s.id, s.tries.length])).toEqual([
			['simple', 4],
			['complex', 7],
		]);
	});
});

describe('the summary above the results', () => {
	const summary = (text: string) => {
		const result = handle({ kind: 'analyze', text, platform: 'auto' });
		if (result.kind !== 'analyzed') throw new Error(result.kind);
		return summaryOf(result.parsed, result.reports);
	};

	it('shows a finding only when there is one', () => {
		expect(summary(HOME_ACL)).toEqual({
			counts: [['Lists', 1], ['Lines', 7], ['Shadowed', 1], ['Redundant', 1], ['Not analyzed', 1]],
			clean: false,
		});
	});

	it('is clean, with no zeros, when no line has a finding', () => {
		const clean = HOME_ACL.replace(' 25 permit tcp object-group VENDORS any eq 22\n', '')
			.replace(' 30 deny tcp host 203.0.113.66 host 192.0.2.10 eq 443\n', '')
			.replace(' 40 permit tcp any host 192.0.2.10 eq 443\n', '');
		expect(clean).not.toContain('VENDORS');
		expect(summary(clean)).toEqual({ counts: [['Lists', 1], ['Lines', 4]], clean: true });
	});

	it('is not clean when a line was not analyzed', () => {
		const s = summary('ip access-list extended A\n 10 permit tcp any any eq 443 dscp ef time-range WORK\n 20 permit ip any any foo');
		expect(s.clean).toBe(false);
		expect(s.counts.map(([label]) => label)).toContain('Not analyzed');
	});
});
