import { describe, expect, it } from 'vitest';
import { testPacket, testRoute } from '../src/lib/acl/analyze';
import { type Acl, type PrefixList, parseConfig } from '../src/lib/acl/cisco';
import { type BgpPath, decide, defaultSettings } from '../src/lib/bestpath/decide';
import { parseBgpOutput, withArrival } from '../src/lib/bestpath/parse';
import { explain } from '../src/lib/bestpath/view';
import { remediate } from '../src/lib/config/remediate';
import { parseAddress } from '../src/lib/ip';
import { parsePolicy } from '../src/lib/policy/cisco';
import { type RouteInput, evaluate, makeRoute } from '../src/lib/policy/evaluate';

// Worked examples from Cisco's documents and from RFCs, with the result the document states. AS
// numbers and public addresses are replaced by private and documentation ones; the shapes and the
// stated results are the documents'. They check the tools against what is published, not against a
// device. Examples whose document contradicts itself are left out.

const ip = (t: string) => parseAddress(t)!.value;

const through = (config: string, map: string, input: Partial<RouteInput>, platform: 'ios' | 'nxos' = 'ios') => {
	const policy = parsePolicy(config, platform);
	const route = makeRoute({ prefix: '10.0.0.0/8', ...input });
	if (typeof route === 'string') throw new Error(route);
	return evaluate(policy, policy.routeMaps.get(map)!, route);
};

describe('Examine Border Gateway Protocol Case Studies (Cisco document 26634)', () => {
	it('sets weight and local preference by AS path', () => {
		const weight = `ip as-path access-list 5 permit ^65100$
ip as-path access-list 6 permit ^65200$
route-map setweightin permit 10
 match as-path 5
 set weight 200
route-map setweightin permit 20
 match as-path 6
 set weight 100`;
		expect(through(weight, 'setweightin', { asPath: '65100' }).after?.weight).toBe(200);
		expect(through(weight, 'setweightin', { asPath: '65200' }).after?.weight).toBe(100);
		expect(through(weight, 'setweightin', { asPath: '65300' }).permitted).toBe(false);
		const pref = 'ip as-path access-list 7 permit ^65300$\nroute-map setlocalin permit 10\n match as-path 7\n set local-preference 200\nroute-map setlocalin permit 20\n set local-preference 150';
		expect(through(pref, 'setlocalin', { asPath: '65300' }).after?.localPref).toBe(200);
		expect(through(pref, 'setlocalin', { asPath: '65300 65400' }).after?.localPref).toBe(150);
	});

	it('reads "exact", the internet community and hexadecimal communities', () => {
		const config = `route-map check-community permit 10
 match community 1
 set weight 20
route-map check-community permit 20
 match community 2 exact
 set weight 10
route-map check-community permit 30
 match community 3
ip community-list 1 permit 100
ip community-list 2 permit 200
ip community-list 3 permit internet`;
		const weight = (communities: string) => {
			const r = through(config, 'check-community', { communities });
			return [r.permitted, r.decidedBy, r.after?.weight];
		};
		expect(weight('100 300')).toEqual([true, 10, 20]);
		expect(weight('200')).toEqual([true, 20, 10]);
		expect(weight('200 300')).toEqual([true, 30, 0]);
		expect(weight('')).toEqual([true, 30, 0]);
		// The document shows one community both ways: 6553620 is 100:20.
		for (const c of ['6553620', '0x640014', '100:20']) expect(makeRoute({ prefix: '10.0.0.0/8', communities: c })).toMatchObject({ communities: ['100:20'] });
	});

	it('leaves "internet" unread on NX-OS and with exact-match, where it is not documented', () => {
		const config = (exact: string) => `ip community-list standard ALL permit internet\nroute-map M permit 10\n match community ALL${exact}`;
		expect(through(config(''), 'M', {}, 'nxos').permitted).toBeNull();
		expect(through(config(' exact-match'), 'M', {}).permitted).toBeNull();
	});
});

describe('IOS XE and NX-OS prefix-lists', () => {
	const matches = (config: string, routes: string[], platform: 'ios' | 'nxos') => {
		const list = parseConfig(config, platform).lists[0] as PrefixList;
		return routes.filter((r) => {
			const [a, l] = r.split('/');
			const { decided } = testRoute(list, ip(a), Number(l));
			return decided !== null && list.entries[decided].action === 'permit';
		});
	};

	it('matches ge, le and NX-OS eq as the guides say', () => {
		expect(matches('ip prefix-list max24 seq 5 permit 0.0.0.0/0 ge 8 le 24', ['10.0.0.0/7', '10.0.0.0/8', '10.1.1.0/24', '10.1.1.0/25'], 'ios')).toEqual(['10.0.0.0/8', '10.1.1.0/24']);
		expect(
			matches(
				'ip prefix-list allowprefix seq 10 permit 192.0.2.0/23 eq 24\nip prefix-list allowprefix seq 20 permit 198.51.100.0/27 eq 28',
				['192.0.2.0/23', '192.0.3.0/24', '192.0.2.0/25', '198.51.100.0/27', '198.51.100.16/28'],
				'nxos',
			),
		).toEqual(['192.0.3.0/24', '198.51.100.16/28']);
	});

	it('refuses eq where it cannot match, and does not guess at eq with ge or le', () => {
		const entry = (rest: string) => (parseConfig(`ip prefix-list P seq 5 permit 192.0.2.0/24 ${rest}`, 'nxos').lists[0] as PrefixList).entries[0];
		expect(entry('eq 23')).toMatchObject({ rejected: true });
		expect(entry('eq 33')).toMatchObject({ rejected: true });
		expect(entry('eq 25 le 28')).toMatchObject({ rejected: false, problem: expect.stringContaining('eq together') });
	});
});

describe('best path', () => {
	const read = (text: string) => {
		const parsed = parseBgpOutput(text);
		const s = defaultSettings(parsed.platform);
		return { parsed, decision: decide(withArrival(parsed, s), s) };
	};

	it('chooses path 6 of 9 as in "Select BGP Best-path Algorithm" (13753), comparison by comparison', () => {
		const paths = [
			['(65001 64955 65003) 65089, (Received from a RR-client)', '172.16.224.236', 'confed-internal'],
			['(65008 64955 65003) 65089', '10.131.123.71', 'confed-external'],
			['(65001 64955 65003) 65089', '172.16.216.253', 'confed-external'],
			['(65001 64955 65003) 65089', '172.16.216.252', 'confed-external'],
			['(64955 65003) 65089', '10.77.255.57', 'confed-external'],
			['(64955 65003) 65089', '10.57.255.11', 'confed-external, best'],
			['(64955 65003) 65089', '172.16.224.253', 'confed-internal'],
			['(65003) 65089', '172.16.254.234', 'confed-external'],
			['65089, (Received from a RR-client)', '172.16.228.226', 'confed-internal'],
		];
		const { parsed, decision } = read(`BGP routing table entry for 1100:1001:10.30.116.0/23, version 26765275
Paths: (9 available, best #6, no table)
  Advertised to update-groups:
     1          2          3
${paths.map(([as, peer, kind]) => `  ${as}\n    172.16.254.226 (metric 20645) from ${peer} (${peer})\n      Origin IGP, metric 0, localpref 100, valid, ${kind}\n      Extended Community: RT:1100:1001\n      mpls labels in/out nolabel/362`).join('\n')}`);
		expect(parsed.notes).toEqual([]);
		expect(decision).toMatchObject({ best: '6', agreesWithRouter: true });
		expect(decision.trace.map((o) => `${o.winner}>${o.loser} ${o.step}`)).toEqual(['2>1', '2>3', '2>4', '5>2', '6>5', '6>7', '6>8', '6>9'].map((x) => `${x} router-id`));
	});

	it('reads the lines "best-path-reason" and unknown attributes add, and agrees on the oldest path', () => {
		const { parsed, decision } = read(`BGP routing table entry for 192.0.2.0/24, version 72
Paths: (2 available, best #2, table default)
  Refresh Epoch 1
  65002
    10.0.101.1 from 10.0.101.1  (10.0.101.1 )
      Origin IGP, localpref 100, valid, external
      Extended Community: RT:100:100
      unknown transitive attribute: flag 0xE0 type 0x81 length 0x20
        value 0000 0000 0000 0000 0000 0000 0000 0000
      Best Path Evaluation: Path is younger
  Refresh Epoch 1
  65001
    10.0.96.254 from 10.0.96.254 (10.0.96.254)
      Origin IGP, localpref 100, valid, external, best
      Best Path Evaluation: Overall best path`);
		expect(parsed.notes).toEqual([]);
		expect(decision).toMatchObject({ best: '2', agreesWithRouter: true });
		expect(decision.trace[0].step).toBe('oldest');
	});

	it('says so when the router has no best path', () => {
		const parsed = parseBgpOutput(`BGP routing table entry for 192.0.2.0/32, version 0
Paths: (1 available, no best path)
  Refresh Epoch 1
  Local
    192.168.101.2 from 192.168.101.2 (192.168.101.2)
      Origin IGP, localpref 100, valid, internal`);
		expect(explain(parsed, defaultSettings('ios')).messages[0]).toMatchObject({ tone: 'bad', text: expect.stringContaining('no best path') });
	});

	// The route tables of RFC 3345, whose point is that the choice changes with the paths seen. The
	// RFC compares MED within each neighboring AS first, then the IGP metric.
	it('chooses the path marked in each table of RFC 3345', () => {
		const table = (...rows: [asPath: string, med: number | null, igp: number][]) => {
			const paths = rows.map(
				([asPath, med, igpMetric], i): BgpPath => ({
					id: String(i),
					asPath,
					origin: 'igp',
					med,
					localPref: 100,
					weight: 0,
					kind: asPath.startsWith('(') ? 'confed-ebgp' : 'ibgp',
					igpMetric,
					routerId: BigInt(i + 1),
					originatorId: null,
					clusterListLength: 0,
					peer: { family: 4, value: BigInt(i + 1) },
					received: null,
					routerBest: false,
				}),
			);
			const { best } = decide(paths, { ...defaultSettings('ios'), deterministicMed: true });
			return best === null ? null : rows[Number(best)].slice(0, 2).join(' med ');
		};
		// Section 2.1, route reflection.
		expect(table(['6 100', 0, 12], ['6 100', 1, 5])).toBe('6 100 med 0');
		expect(table(['6 100', 0, 13], ['6 100', 1, 4], ['10 100', 10, 5])).toBe('10 100 med 10');
		expect(table(['6 100', 0, 12], ['10 100', 10, 6])).toBe('10 100 med 10');
		expect(table(['6 100', 1, 4], ['10 100', 10, 5])).toBe('6 100 med 1');
		// Section 2.2, confederations.
		expect(table(['10 100', 10, 3], ['(65001) 6 100', 0, 7], ['6 100', 1, 2])).toBe('10 100 med 10');
		expect(table(['10 100', 10, 3], ['6 100', 1, 2])).toBe('6 100 med 1');
		// Section 3.1, steps 1, 3, 4 and 5.
		expect(table(['200 400', 1, 2], ['300 400', null, 3])).toBe('200 400 med 1');
		expect(table(['(65501) 200 400', 0, 52], ['(65502) 200 400', 1, 42])).toBe('(65501) 200 400 med 0');
		expect(table(['(65500 65501) 200 400', 0, 92], ['200 400', 1, 2], ['300 400', null, 3])).toBe('300 400 med ');
		expect(table(['(65501) 200 400', 0, 52], ['(65502) 300 400', null, 43])).toBe('(65502) 300 400 med ');
	});
});

describe('access lists', () => {
	const acl = (config: string, platform: 'ios' | 'nxos') => parseConfig(config, platform).lists.find((l) => l.kind === 'acl') as Acl;
	const answer = (list: Acl, protocol: number, src: string, sport: number, dst: string, dport: number) =>
		list.entries[testPacket(list, { family: list.family, protocol, src: ip(src), dst: ip(dst), sport, dport }).decided].action;

	it('reads IOS service groups that leave out eq, and both ways to name an IPv6 group', () => {
		const v4 = acl('object-group service SG\n tcp smtp\n tcp source range 3000 4000 telnet\n udp domain\n tcp source 2000 ftp\nip access-list extended A\n permit object-group SG any any', 'ios');
		expect(v4.entries[0].problem).toBeUndefined();
		expect(answer(v4, 6, '192.0.2.1', 50000, '198.51.100.1', 25)).toBe('permit');
		expect(answer(v4, 6, '192.0.2.1', 3500, '198.51.100.1', 23)).toBe('permit');
		expect(answer(v4, 6, '192.0.2.1', 50000, '198.51.100.1', 23)).toBe('deny');
		expect(answer(v4, 6, '192.0.2.1', 2000, '198.51.100.1', 21)).toBe('permit');
		expect(answer(v4, 17, '192.0.2.1', 5, '198.51.100.1', 53)).toBe('permit');
		const v6 = acl('object-group network v6-network N\n 2001:db8:1::/48\nobject-group service v6-service S\n tcp telnet\nipv6 access-list A\n permit object-group S object-group N any', 'ios');
		expect(v6.entries[0].problem).toBeUndefined();
		expect(answer(v6, 6, '2001:db8:1::5', 5, '2001:db8:2::5', 23)).toBe('permit');
		expect(answer(v6, 6, '2001:db8:3::5', 5, '2001:db8:2::5', 23)).toBe('deny');
	});

	it('blocks only BGP between the peers of an exchange (RFC 8327, appendix A.1)', () => {
		const list = acl('ip access-list acl-ipv4-permit-all-except-bgp\n  10 deny tcp 192.0.2.0/24 eq bgp 192.0.2.0/24\n  20 deny tcp 192.0.2.0/24 192.0.2.0/24 eq bgp\n  30 permit ip any any', 'nxos');
		expect(answer(list, 6, '192.0.2.1', 179, '192.0.2.2', 5000)).toBe('deny');
		expect(answer(list, 6, '192.0.2.1', 5000, '192.0.2.2', 179)).toBe('deny');
		expect(answer(list, 6, '192.0.2.1', 5000, '192.0.2.2', 443)).toBe('permit');
		expect(answer(list, 6, '198.51.100.1', 5000, '192.0.2.2', 179)).toBe('permit');
	});

	it('gives sequence numbers as "IP Access List Entry Sequence Numbering" does', () => {
		const list = acl('ip access-list standard tryon\n 2 permit 10.4.0.0 0.0.255.255\n 5 permit 10.0.0.44\n 10 permit 10.0.0.1\n 20 permit 10.0.0.2\n 15 permit 10.5.5.5\n permit 10.0.0.35', 'ios');
		expect(list.entries.filter((e) => !e.implicit).map((e) => e.seq)).toEqual([2, 5, 10, 15, 20, 30]);
	});
});

describe('remediation', () => {
	const fix = (run: string, want: string, platform: 'ios' | 'nxos' = 'ios') => remediate(run, want, platform).text;

	it('edits an IOS ACL in place as "Configure IP Access Lists" (23602) does', () => {
		const run = 'ip access-list extended test\n permit ip host 10.2.2.2 host 10.3.3.3\n permit icmp any any\n permit udp host 10.6.6.6 10.10.10.0 0.0.0.255 eq domain';
		const want = 'ip access-list extended test\n permit ip host 10.2.2.2 host 10.3.3.3\n permit udp host 10.6.6.6 10.10.10.0 0.0.0.255 eq domain\n permit gre host 10.4.4.4 host 10.8.8.8';
		expect(fix(run, want)).toBe('ip access-list extended test\n no permit icmp any any\n permit gre host 10.4.4.4 host 10.8.8.8');
		// The running side shows numbers, the intended one has none.
		const numbered = run.split('\n').map((l, i) => (i ? ` ${i * 10}${l}` : l)).join('\n');
		expect(fix(numbered, run)).toBe('');
		expect(fix(numbered, want)).toBe('ip access-list extended test\n no 20\n permit gre host 10.4.4.4 host 10.8.8.8');
	});

	it('edits a prefix-list without sequence numbers as the IOS XE guide does, and keeps its order', () => {
		const run = 'ip prefix-list abc deny 0.0.0.0/0 le 7\nip prefix-list abc deny 0.0.0.0/0 ge 25\nip prefix-list abc permit 192.168.0.0/15';
		expect(fix(run, run.replace('192.168.0.0/15', '10.0.0.0/8'))).toBe('no ip prefix-list abc permit 192.168.0.0/15\nip prefix-list abc permit 10.0.0.0/8');
		// The same list with the numbers the router gives it.
		const numbered = run.split('\n').map((l, i) => l.replace('abc', `abc seq ${(i + 1) * 5}`)).join('\n');
		expect(fix(numbered, run)).toBe('');
		// An entry in the middle, or another order, cannot be added at the end.
		const [a, b] = ['ip prefix-list P permit 10.0.0.0/8', 'ip prefix-list P deny 0.0.0.0/0 le 32'];
		const r = remediate(`${a}\n${b}`, `ip prefix-list P description edge\n${a}\nip prefix-list P permit 172.16.0.0/12\n${b}`, 'ios');
		expect(r.text).toContain(`no ip prefix-list P\nip prefix-list P description edge\n${a}\nip prefix-list P permit 172.16.0.0/12\n${b}`);
		expect(r.warnings[0]).toMatch(/removed and created again/);
		expect(fix(`${a}\n${b}`, `${b}\n${a}`)).toBe(`no ip prefix-list P\n${b}\n${a}`);
	});

	it('moves an ACL entry the way each platform takes it', () => {
		const list = (...entries: string[]) => `ip access-list ${entries.join('\n ')}`;
		// NX-OS guide: add the second copy, then remove the first, "without disrupting traffic".
		expect(fix(list('A', '10 permit udp any any', '20 permit tcp any any'), list('A', '5 permit tcp any any', '10 permit udp any any'), 'nxos')).toBe('ip access-list A\n  5 permit tcp any any\n  no 20');
		// IOS XE guide: an entry the list already has is not added again, whatever its number.
		expect(fix(list('extended A', '10 permit udp any any', '20 permit tcp any any'), list('extended A', '10 permit tcp any any', '20 permit udp any any'))).toBe(
			'ip access-list extended A\n no 10\n no 20\n 10 permit tcp any any\n 20 permit udp any any',
		);
		const entry = (seq: number, prefix: string) => `ip prefix-list P seq ${seq} permit ${prefix}`;
		expect(fix(`${entry(5, '10.0.0.0/8')}\n${entry(10, '172.16.0.0/12')}`, `${entry(10, '172.16.0.0/12')}\n${entry(15, '10.0.0.0/8')}`)).toBe(`no ${entry(5, '10.0.0.0/8')}\n${entry(15, '10.0.0.0/8')}`);
	});

	it('takes a trunk’s allowed VLANs over several lines as one list', () => {
		const port = (...vlans: string[]) => ['interface GigabitEthernet1/0/1', ...vlans.map((v) => ` switchport trunk allowed vlan ${v}`), ' switchport mode trunk'].join('\n');
		expect(fix(port('1-10', 'add 20,30'), port('1-10', 'add 20,30'))).toBe('');
		expect(fix(port('1-10', 'add 20,30'), port('1-10,20,30'))).toBe('');
		expect(fix(port('1-10', 'add 20,30'), port('1-12', 'add 20,30'))).toBe('interface GigabitEthernet1/0/1\n switchport trunk allowed vlan add 11-12');
		expect(fix(port('1-10', 'add 20,30'), port())).toBe('interface GigabitEthernet1/0/1\n no switchport trunk allowed vlan');
		expect(fix(port('except 1000-4094'), port('1-999'))).toBe('');
		// Only what differs is sent, unless one side is every VLAN or none.
		expect(fix(port('10,20'), port('10,20,30,40'), 'nxos')).toBe('interface GigabitEthernet1/0/1\n  switchport trunk allowed vlan add 30,40');
		expect(fix(port('10,20,40'), port('10,30'))).toBe('interface GigabitEthernet1/0/1\n switchport trunk allowed vlan add 30\n switchport trunk allowed vlan remove 20,40');
		expect(fix(port('all'), port('10,20'))).toBe('interface GigabitEthernet1/0/1\n switchport trunk allowed vlan 10,20');
		expect(fix(port('none'), port('10,20'))).toBe('interface GigabitEthernet1/0/1\n switchport trunk allowed vlan 10,20');
		expect(fix(port('10,20'), port('none'))).toBe('interface GigabitEthernet1/0/1\n switchport trunk allowed vlan none');
		expect(fix(port(), port('10,20'))).toBe('interface GigabitEthernet1/0/1\n switchport trunk allowed vlan 10,20');
		// The other lines that hold a list of VLANs work the same way.
		const head = 'interface GigabitEthernet1/0/1\n';
		const listed = (command: string, was: string, now: string) => fix(`${head} ${command} ${was}`, `${head} ${command} ${now}`);
		for (const command of ['switchport trunk pruning vlan', 'switchport private-vlan trunk allowed vlan', 'switchport private-vlan mapping 20', 'switchport private-vlan mapping trunk 20', 'private-vlan mapping'])
			expect(listed(command, '501,502', '502,503')).toBe(`${head} ${command} add 503\n ${command} remove 501`);
		expect(fix('vlan 20\n private-vlan association 501,502', 'vlan 20\n private-vlan association 501-503')).toBe('vlan 20\n private-vlan association add 503');
		expect(listed('switchport trunk pruning vlan', 'except 10', '2-1001')).toBe(`${head} switchport trunk pruning vlan 2-1001`);
		// One VLAN only: the new value is set over the old one, with no "no" first.
		for (const command of ['switchport access vlan', 'switchport voice vlan', 'switchport trunk native vlan']) expect(listed(command, '10', '20')).toBe(`${head} ${command} 20`);
		const many = Array.from({ length: 60 }, (_, i) => 2 * i + 1);
		const lines = fix(port(), port(many.slice(0, 50).join(','), `add ${many.slice(50).join(',')}`)).split('\n').slice(1);
		expect(lines).toEqual([` switchport trunk allowed vlan ${many.slice(0, 40).join(',')}`, ` switchport trunk allowed vlan add ${many.slice(40).join(',')}`]);
	});
});
