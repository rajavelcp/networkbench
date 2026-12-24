import { describe, expect, it } from 'vitest';
import { testPacket, testRoute } from '../src/lib/acl/analyze';
import { type Acl, type PrefixList, parseConfig } from '../src/lib/acl/cisco';
import { type BgpPath, decide, defaultSettings } from '../src/lib/bestpath/decide';
import { parseBgpOutput, withArrival } from '../src/lib/bestpath/parse';
import { explain } from '../src/lib/bestpath/view';
import { audit } from '../src/lib/config/references';
import { remediate } from '../src/lib/config/remediate';
import { parseAddress } from '../src/lib/ip';
import { parseDatabase } from '../src/lib/ospf/parse';
import { type RouterLink, type RouterLsa, idText } from '../src/lib/ospf/spf';
import { type Lsdb, routingTable } from '../src/lib/ospf/table';
import { parsePolicy } from '../src/lib/policy/cisco';
import { type RouteInput, evaluate, makeRoute } from '../src/lib/policy/evaluate';
import { analyzeQos } from '../src/lib/qos/analyze';
import { checkPolicies } from '../src/lib/qos/checks';
import { parseQos } from '../src/lib/qos/cisco';
import { type QosPacket, classify } from '../src/lib/qos/classify';
import { p2p as p2pLink, router as ospfRouter, stub as stubLink, wire } from './fixtures/ospf-random';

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

describe('OSPF Version 2 (RFC 2328), the sample AS of figures 2 and 6', () => {
	// The figures' names as addresses: router RTn is 10.0.0.n and network Nn is 10.1nn.0.0/24. The
	// host H1 and the two ends of the RT6 to RT10 link are host routes.
	const HOSTS: Record<string, string> = { H1: '10.99.0.1/32', Ia: '10.50.0.1/32', Ib: '10.50.0.2/32', 'N9-N11,H1': '10.64.0.0/10' };
	const address = (name: string) => HOSTS[name] ?? `10.${100 + Number(name.slice(1))}.0.0/24`;
	const rt = (n: number) => ip(`10.0.0.${n}`);
	const net = (name: string) => {
		const [network, length] = address(name).split('/');
		return { network: ip(network), length: Number(length) };
	};
	const drOf = (name: string) => net(name).network + 254n;
	const to = (n: number, metric: number): RouterLink => ({ kind: 'p2p', neighbor: rt(n), address: BigInt(n), metric });
	const lan = (name: string, metric: number): RouterLink => ({ kind: 'transit', dr: drOf(name), address: 0n, metric });
	const only = (name: string, metric: number): RouterLink => ({ kind: 'stub', ...net(name), metric });
	const virtual = (n: number, metric: number): RouterLink => ({ kind: 'virtual', neighbor: rt(n), address: 0n, metric });
	const lsa = (n: number, links: RouterLink[], over: Partial<RouterLsa> = {}): RouterLsa => ({ id: rt(n), links, ...over });
	const network = (name: string, ...routers: number[]) => ({ id: drOf(name), dr: rt(routers[0]), length: 24, attached: routers.map(rt) });
	const summary = (name: string, by: number, metric: number) => ({ id: net(name).network, length: net(name).length, adv: rt(by), metric });
	const external = (name: string, by: number, metric: number) => ({ ...net(name), adv: rt(by), type: 1 as const, metric, forward: 0n, tag: 0n });
	const externals = [external('N12', 5, 8), external('N13', 5, 8), external('N14', 5, 8), external('N12', 7, 2), external('N15', 7, 9)];
	// "N12: E1 16 RT5, from RT5,RT7", with the area for a route inside the AS.
	const names = [...Object.keys(HOSTS), ...Array.from({ length: 15 }, (_, i) => `N${i + 1}`)];
	const rtName = (id: bigint) => `RT${id - rt(0)}`;
	const table = (lsdb: Lsdb, root: number) => {
		const t = routingTable(lsdb, rt(root));
		const lines = t.routes.map((r) => {
			const name = names.find((x) => address(x) === `${idText(r.network)}/${r.length}`);
			const hops = r.nextHops.map((h) => (h.router === null ? '*' : rtName(h.router))).join();
			return `${name} ${r.type}${r.area === null ? '' : ` ${r.area}`}: ${r.cost} ${hops}${r.via.length ? ` from ${r.via.map(rtName).join()}` : ''}`;
		});
		return { t, lines: lines.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })) };
	};
	const area1 = (rt3: RouterLink[], rt4: RouterLink[], abr = false) => ({
		routers: [lsa(1, [only('N1', 3), lan('N3', 1)]), lsa(2, [only('N2', 3), lan('N3', 1)]), lsa(3, [lan('N3', 1), only('N4', 2), ...rt3], { abr }), lsa(4, [lan('N3', 1), ...rt4], { abr })],
		networks: [network('N3', 1, 2, 3, 4)],
	});
	const rt5 = lsa(5, [to(4, 8), to(6, 7), to(7, 6)], { asbr: true });
	const rt6 = lsa(6, [to(3, 6), to(5, 6), to(10, 7), only('Ib', 7)]);

	it('gives RT6 the routing table of table 12, without areas', () => {
		const one = area1([to(6, 8)], [to(5, 8)]);
		const db = {
			routers: [
				...one.routers, rt5, rt6,
				lsa(7, [to(5, 6), lan('N6', 1)], { asbr: true }),
				lsa(8, [lan('N6', 1), only('N7', 4)]),
				lsa(9, [lan('N9', 1), only('N11', 3)]),
				lsa(10, [to(6, 5), only('Ia', 5), lan('N6', 1), lan('N8', 3)]),
				lsa(11, [lan('N8', 2), lan('N9', 1)]),
				lsa(12, [lan('N9', 1), only('N10', 2), only('H1', 10)]),
			],
			networks: [...one.networks, network('N6', 7, 8, 10), network('N8', 10, 11), network('N9', 9, 11, 12)],
		};
		const { t, lines } = table({ areas: [{ id: 0n, db }], externals }, 6);
		expect(lines).toEqual([
			'H1 intra 0: 21 RT10', 'Ia intra 0: 12 RT10', 'Ib intra 0: 7 *',
			'N1 intra 0: 10 RT3', 'N2 intra 0: 10 RT3', 'N3 intra 0: 7 RT3', 'N4 intra 0: 8 RT3',
			'N6 intra 0: 8 RT10', 'N7 intra 0: 12 RT10', 'N8 intra 0: 10 RT10', 'N9 intra 0: 11 RT10', 'N10 intra 0: 13 RT10', 'N11 intra 0: 14 RT10',
			'N12 E1: 10 RT10 from RT7', 'N13 E1: 14 RT5 from RT5', 'N14 E1: 14 RT5 from RT5', 'N15 E1: 17 RT10 from RT7',
		]);
		expect(t.limits).toEqual([]);
	});

	it('gives RT4 the routing table of table 13, with areas, but for the network behind the virtual link', () => {
		const backbone = {
			routers: [
				lsa(3, [to(6, 8)], { abr: true }), lsa(4, [to(5, 8)], { abr: true }), rt5, rt6,
				lsa(7, [to(5, 6)], { abr: true, asbr: true }),
				lsa(10, [to(6, 5), only('Ia', 5), virtual(11, 3)], { abr: true }),
				lsa(11, [virtual(10, 2)], { abr: true }),
			],
			networks: [],
			summaries: [
				...[3, 4].flatMap((by) => [summary('N1', by, 4), summary('N2', by, 4), summary('N3', by, 1), summary('N4', by, by - 1)]),
				summary('N6', 7, 1), summary('N7', 7, 5), summary('N8', 7, 4), summary('N6', 10, 1), summary('N7', 10, 5), summary('N8', 10, 3),
				summary('N6', 11, 3), summary('N7', 11, 7), summary('N8', 11, 2), summary('N9-N11,H1', 11, 11),
			],
		};
		const { t, lines } = table({ areas: [{ id: 0n, db: backbone }, { id: 1n, db: area1([], [], true) }], externals }, 4);
		expect(lines).toEqual([
			'Ia intra 0: 27 RT5', 'Ib intra 0: 22 RT5',
			'N1 intra 1: 4 RT1', 'N2 intra 1: 4 RT2', 'N3 intra 1: 1 *', 'N4 intra 1: 3 RT3',
			'N6 inter 0: 15 RT5 from RT7', 'N7 inter 0: 19 RT5 from RT7', 'N8 inter 0: 18 RT5 from RT7',
			'N12 E1: 16 RT5 from RT5,RT7', 'N13 E1: 16 RT5 from RT5', 'N14 E1: 16 RT5 from RT5', 'N15 E1: 23 RT5 from RT7',
		]);
		// Table 13 has N9-N11,H1 at 36 through RT11. Virtual links are not modelled, and it says so.
		expect(t.limits.join()).toContain('router 10.0.0.10 has a virtual link to 10.0.0.11');
		expect(t.unused.find((u) => u.prefix === address('N9-N11,H1'))?.reason).toMatch(/10\.0\.0\.11 is not reached/);
	});
});

describe('OSPF forwarding addresses (Cisco documents 25493 and 213533)', () => {
	const link = (what: string, id: string, data: string, metric: number) =>
		`    Link connected to: ${what}\n     (Link ID) Neighboring Router ID: ${id}\n     (Link Data) Router Interface address: ${data}\n       TOS 0 Metrics: ${metric}\n`;
	const p2p = (id: string, data: string, metric: number) => link('another Router (point-to-point)', id, data, metric);
	const transit = (dr: string, data: string, metric: number) => link('a Transit Network', dr, data, metric);
	const stub = (network: string, metric: number) => link('a Stub Network', network, '255.255.255.0', metric);
	const router = (id: string, ...links: string[]) =>
		`  LS age: 10\n  LS Type: Router Links\n  Link State ID: ${id}\n  Advertising Router: ${id}\n  AS Boundary Router\n   Number of Links: ${links.length}\n\n${links.join('\n')}\n`;
	const network = (dr: string, by: string, ...attached: string[]) =>
		`  LS age: 10\n  LS Type: Network Links\n  Link State ID: ${dr} (address of Designated Router)\n  Advertising Router: ${by}\n  Network Mask: /24\n${attached.map((a) => `        Attached Router: ${a}\n`).join('')}`;
	const external = (prefix: string, by: string, forward: string) => `  Routing Bit Set on this LSA
  LS age: 270
  Options: (No TOS-capability, DC)
  LS Type: AS External Link
  Link State ID: ${prefix.split('/')[0]} (External Network Number )
  Advertising Router: ${by}
  LS Seq Number: 80000033
  Checksum: 0x5138
  Length: 36
  Network Mask: /${prefix.split('/')[1]}
        Metric Type: 2 (Larger than any link state path)
        TOS: 0
        Metric: 20
        Forward Address: ${forward}
        External Route Tag: 0
`;
	const read = (root: string, routers: string[], networks: string[], externals: string[]) => {
		const text = `R5# show ip ospf database\n\n            OSPF Router with ID (${root}) (Process ID 7)\n\n                Router Link States (Area 0)\n\n${routers.join('\n')}\n                Net Link States (Area 0)\n\n${networks.join('\n')}\n                Type-5 AS External Link States\n\n${externals.join('\n')}\nR5#`;
		const parsed = parseDatabase(text);
		expect([parsed.notes, parsed.limits, parsed.problems]).toEqual([[], [], []]);
		return (prefix: string) => {
			const r = routingTable({ areas: parsed.areas, externals: parsed.externals }, ip(root)).routes.find((x) => `${idText(x.network)}/${x.length}` === prefix)!;
			return `${r.type} ${r.cost}${r.distance === null ? '' : ` forward ${r.distance}`} via ${r.nextHops.map((h) => idText(h.address!)).sort().join()}`;
		};
	};

	it('compares the distance to a forwarding address with the distance to the other ASBR', () => {
		// 203.0.113.0/24 stands for the document's external network.
		const at = (inOspf: boolean) =>
			read(
				'172.16.6.5',
				[
					router('172.16.6.5', p2p('172.16.3.3', '172.16.2.5', 64), stub('172.16.2.0', 64), transit('172.16.6.6', '172.16.6.5', 10)),
					router('172.16.7.6', transit('172.16.6.6', '172.16.6.6', 10), p2p('172.16.7.4', '172.16.7.6', 64), stub('172.16.7.0', 64)),
					router('172.16.7.4', p2p('172.16.7.6', '172.16.7.4', 64), stub('172.16.7.0', 64)),
					router('172.16.3.3', p2p('172.16.6.5', '172.16.2.3', 64), stub('172.16.2.0', 64), ...(inOspf ? [stub('172.16.3.0', 15)] : [])),
				],
				[network('172.16.6.6', '172.16.7.6', '172.16.6.5', '172.16.7.6')],
				[external('203.0.113.0/24', '172.16.3.3', inOspf ? '172.16.3.8' : '0.0.0.0'), external('203.0.113.0/24', '172.16.7.4', '0.0.0.0')],
			);
		const before = at(false);
		expect(before('172.16.7.0/24')).toBe('intra 74 via 172.16.6.6');
		expect(before('203.0.113.0/24')).toBe('E2 20 forward 64 via 172.16.2.3');
		const after = at(true);
		expect(after('172.16.3.0/24')).toBe('intra 79 via 172.16.2.3');
		expect(after('203.0.113.0/24')).toBe('E2 20 forward 74 via 172.16.6.6');
	});

	it('goes to the forwarding address itself, past the ASBR', () => {
		// R1 on the shared segment with R2 (the ASBR) and R3 (the forwarding address, not in OSPF); the
		// transit router behind R1; R4 between R1 and R2.
		const at = (root: string, forward: string) =>
			read(
				root,
				[
					router('1.1.1.1', stub('192.168.1.0', 1), transit('192.168.14.4', '192.168.14.1', 1), transit('192.168.70.1', '192.168.70.1', 1)),
					router('2.2.2.2', transit('192.168.24.2', '192.168.24.2', 1)),
					router('4.4.4.4', transit('192.168.14.4', '192.168.14.4', 1), transit('192.168.24.2', '192.168.24.4', 1)),
					router('6.6.6.6', transit('192.168.70.1', '192.168.70.6', 1)),
				],
				[network('192.168.14.4', '4.4.4.4', '1.1.1.1', '4.4.4.4'), network('192.168.24.2', '2.2.2.2', '2.2.2.2', '4.4.4.4'), network('192.168.70.1', '1.1.1.1', '1.1.1.1', '6.6.6.6')],
				[external('172.16.3.3/32', '2.2.2.2', forward)],
			)('172.16.3.3/32');
		expect(at('6.6.6.6', '192.168.1.3')).toBe('E2 20 forward 2 via 192.168.70.1');
		expect(at('1.1.1.1', '192.168.1.3')).toBe('E2 20 forward 1 via 192.168.1.3');
		// Without it, by way of the ASBR: R1, R4, R2.
		expect(at('6.6.6.6', '0.0.0.0')).toBe('E2 20 forward 3 via 192.168.70.1');
		expect(at('1.1.1.1', '0.0.0.0')).toBe('E2 20 forward 2 via 192.168.14.4');
	});
});

describe('OSPF areas (Cisco documents 47866, 212607 and 200727)', () => {
	const hop = (t: ReturnType<typeof routingTable>, prefix: string) => {
		const r = t.routes.find((x) => `${idText(x.network)}/${x.length}` === prefix);
		return r && `${r.type} ${r.cost} via ${r.nextHops.map((h) => idText(h.address!)).join()}`;
	};
	const summary = (prefix: string, by: string, metric: number) => ({ id: ip(prefix.split('/')[0]), length: Number(prefix.split('/')[1]), adv: ip(by), metric });

	it('takes the cheaper of two area border routers, one of them at the far end of a virtual link', () => {
		const point = (b: string, address: string, metric: number) => [p2pLink(b, address, metric), stubLink(`${address.replace(/\d+\.\d+$/, '0.0')}/16`, metric)];
		const routers = [
			ospfRouter('10.1.1.1', point('10.2.2.2', '10.5.0.1', 64), { abr: true }),
			ospfRouter('10.2.2.2', [...point('10.3.3.3', '10.6.0.2', 1), ...point('10.1.1.1', '10.5.0.2', 64)]),
			ospfRouter('10.3.3.3', point('10.2.2.2', '10.6.0.3', 1), { abr: true }),
		];
		const summaries = [summary('10.4.0.0/16', '10.1.1.1', 10), summary('10.4.0.0/16', '10.3.3.3', 75), summary('10.12.0.0/16', '10.1.1.1', 75), summary('10.12.0.0/16', '10.3.3.3', 10)];
		const t = routingTable({ areas: [{ id: 1n, db: { routers, networks: [], summaries } }], externals: [] }, ip('10.2.2.2'));
		expect(hop(t, '10.12.0.0/16')).toBe('inter 11 via 10.6.0.3');
		expect(hop(t, '10.4.0.0/16')).toBe('inter 74 via 10.5.0.1');
		expect(t.routes.find((r) => r.network === ip('10.12.0.0'))!.offers.map((o) => o.cost)).toEqual([11, 139]);
	});

	it('keeps an intra-area route of cost 102 over an inter-area one of cost 4', () => {
		const [r1, r4, r6] = ['1.1.1.1', '4.4.4.4', '6.6.6.6'].map((id) => ospfRouter(id, [], { abr: id !== '6.6.6.6' }));
		wire(r1, r4, '192.168.14.0', 100);
		wire(r4, r6, '192.168.46.0', 1);
		r6.links.push(stubLink('192.0.2.100/32', 1));
		const [a1, a3, a4] = ['1.1.1.1', '3.3.3.3', '4.4.4.4'].map((id) => ospfRouter(id, [], { abr: true }));
		wire(a1, a3, '192.168.13.0', 1);
		wire(a3, a4, '192.168.34.0', 1);
		const area = (routers: RouterLsa[], from: string) => ({ routers, networks: [], summaries: [summary('192.0.2.100/32', from, 2)] });
		const lsdb = { areas: [{ id: 0n, db: { routers: [r1, r4, r6], networks: [] } }, { id: 1n, db: area([a1, a3, a4], '4.4.4.4') }], externals: [] };
		expect(hop(routingTable(lsdb, ip('1.1.1.1')), '192.0.2.100/32')).toBe('intra 102 via 192.168.14.2');
	});

	it('takes the network from the mask when the Link State ID has host bits', () => {
		// 192.168.1.0/25 beside 192.168.1.0/24 is advertised with the ID 192.168.1.127.
		const [a, b] = [ospfRouter('1.1.1.1', []), ospfRouter('2.2.2.2', [], { asbr: true, abr: true })];
		wire(a, b, '10.0.0.0', 1);
		const ext = (id: string, length: number) => ({ network: ip(id), length, adv: ip('2.2.2.2'), type: 2 as const, metric: 20, forward: 0n, tag: 0n });
		const db = { routers: [a, b], networks: [], summaries: [summary('10.20.0.0/16', '2.2.2.2', 1), summary('10.20.127.255/17', '2.2.2.2', 1)] };
		const t = routingTable({ areas: [{ id: 0n, db }], externals: [ext('192.168.1.0', 24), ext('192.168.1.127', 25)] }, ip('1.1.1.1'));
		expect(t.routes.map((r) => `${idText(r.network)}/${r.length}`)).toEqual(['10.0.0.0/30', '10.20.0.0/16', '10.20.0.0/17', '192.168.1.0/24', '192.168.1.0/25']);
	});
});

describe('QoS policies (Cisco IOS XE 17 MQC, scheduling and policing guides, Nexus 9000 guide)', () => {
	const read = (text: string, platform: 'ios' | 'nxos' = 'ios') => {
		const config = parseQos(text, platform);
		return { config, analysis: analyzeQos(config), checks: checkPolicies(config, platform === 'ios' ? 'router' : null) };
	};
	const packet = (over: Partial<QosPacket>): QosPacket => ({ family: 4, protocol: 6, src: ip('10.1.1.1'), dst: ip('10.2.2.2'), ...over }) as QosPacket;
	const classOf = (config: ReturnType<typeof parseQos>, policy: string, p: Partial<QosPacket>) => {
		const r = classify(config, policy, packet(p));
		return [r.policy.classes[r.decided].name, r.maybe.map((i) => r.policy.classes[i].name)];
	};
	const VIDEO = `class-map broadcast-video
 match dscp cs5
class-map multimedia-streaming
 match dscp af31 af32 af33
class-map multimedia-conferencing
 match dscp af41 af42 af43
class-map realtime-interactive
 match dscp cs4
class-map match-any all-video
 match class broadcast-video
 match class multimedia-streaming
 match class multimedia-conferencing
 match class realtime-interactive
class-map match-any interactive-video
 match class multimedia-conferencing
 match class realtime-interactive
`;

	it('nests classes with “match class”, and the first class a packet matches takes it', () => {
		const { config, analysis } = read(`${VIDEO}policy-map A\n class interactive-video\n class all-video\npolicy-map B\n class all-video\n class interactive-video`);
		expect(classOf(config, 'A', { dscp: 34 })).toEqual(['interactive-video', []]);
		expect(classOf(config, 'A', { dscp: 26 })).toEqual(['all-video', []]);
		expect(classOf(config, 'A', { dscp: 46 })).toEqual(['class-default', []]);
		expect(classOf(config, 'B', { dscp: 34 })).toEqual(['all-video', []]);
		expect(analysis.policies.get('B')!.map((f) => f.status)).toEqual(['ok', 'covered', 'ok']);
		expect([analysis.lines, analysis.notes, analysis.problems]).toEqual([[], [], []]);
	});

	it('calls no line needless because another one cannot be read', () => {
		const { analysis } = read(`class-map match-any voice
 match dscp ef
 match protocol skype
class-map match-any cisco2
 match protocol ip
 match qos-group 4
 match access-group 101
class-map match-all cisco1
 match qos-group 4
 match access-group 101
class-map match-any class2
 match protocol ip
 match qos-group 3
 match access-group 2
class-map match-all class1
 match class-map class2
 match destination-address mac 00.00.00.00.00.00
class-map match-any twice
 match protocol skype
 match protocol skype
access-list 101 permit tcp any any
access-list 2 permit any`);
		expect(analysis.lines.map((l) => l.classMap)).toEqual(['twice', 'twice']);
	});

	it('reads a policer’s burst without a keyword, so a policed priority queue is not called unpoliced', () => {
		const { config, checks } = read(`policy-map min-service-rate-example
 class priority-class
  priority
  police cir 1m 1250
 class video
  bandwidth 1000
 class mission-critical
  bandwidth 2000
policy-map policy1
 class class4
  police 8100 1500 2504 conform-action transmit exceed-action set-qos-transmit 4`);
		expect(checks.checks).toEqual([]);
		expect(checks.unread).toEqual([]);
		expect(config.policyMaps.get('policy1')!.classes[0].actions[0].action).toEqual({ kind: 'police', cir: { unit: 'bps', value: 8100 }, conform: 'transmit', exceed: 'set-qos-transmit 4' });
		// The guide's "create-error-example", which IOS rejects.
		const error = read('policy-map create-error-example\n class unconstrained-priority\n  priority\n class bandwidth-guarantee\n  bandwidth percent 50').checks.checks;
		expect(error.map((c) => c.message).join()).toMatch(/unconstrained priority queues/);
		// A police line in a form that is not read is a policer all the same.
		const accounted = read('policy-map P\n class V\n  priority\n  police cir 5000000 account user-defined 24\n class W\n  bandwidth 1000').checks;
		expect([accounted.checks.length, accounted.unread.length]).toEqual([0, 1]);
	});

	it('takes 100 percent of bandwidth where no priority percent is given, as the Ethernet guide’s example does', () => {
		const policy = (first: string, second: string) => read(`policy-map child-llq\n class precedence-1\n  set cos 5\n  ${first}\n class precedence-2\n  ${second}`).checks.checks.map((c) => c.message);
		expect(policy('bandwidth percent 20', 'bandwidth percent 80')).toEqual([]);
		expect(policy('priority percent 20', 'bandwidth percent 80')[0]).toMatch(/come to 100 percent.*“cannot exceed 99 percent”/);
		expect(policy('bandwidth percent 30', 'bandwidth percent 80')).toEqual(['Its bandwidth percent comes to 110 percent, more than the whole link.']);
	});

	it('reads the Catalyst 9300 guide’s nested class, peak rate and queue buffers, and “out” on an interface', () => {
		const { config, checks } = read(`class-map child
 match ip precedence 2
class-map parent
 match class child
policy-map bps-policer
 class class-default
  police rate 100000 peak-rate 1000000
policy-map Q
 class parent
  bandwidth percent 10
  queue-buffers ratio 20
  exit
interface GigabitEthernet1/0/1
 service-policy out Q`);
		expect(checks.unread).toEqual([]);
		expect(config.attachments).toMatchObject([{ direction: 'output', policy: 'Q' }]);
		expect(classOf(config, 'Q', { dscp: 16 })).toEqual(['parent', []]);
		expect(config.policyMaps.get('bps-policer')!.classes[0].actions[0].action).toMatchObject({ cir: { value: 100000 }, pir: { value: 1000000 } });
	});

	it('reads “match access-list” as the Nexus guide writes it', () => {
		const { config, analysis } = read('ip access-list acl-01\n 10 permit ip 10.1.1.0/24 10.2.2.0/24 dscp 33\nclass-map type qos match-any c\n match access-list acl-01\npolicy-map type qos P\n class type qos c', 'nxos');
		expect([analysis.notes, analysis.problems]).toEqual([[], []]);
		expect(classOf(config, 'P', { dscp: 33 })).toEqual(['c', []]);
		expect(classOf(config, 'P', { dscp: 34 })).toEqual(['class-default', []]);
	});
});

describe('the config reference audit on the lines Cisco’s guides show', () => {
	// What the audit says is missing, with every definition the lines need left out or put in.
	const missing = (text: string, platform: 'ios' | 'nxos' = 'ios') =>
		audit(text, platform).findings.flatMap((f) => (f.type === 'missing' || f.type === 'vxlan' ? [`${f.level} ${f.kind} ${f.name}`] : []));

	it('reads interface names of one word or two, with the words after them', () => {
		expect(missing('interface Serial0/1.20 point-to-point\n ip address 10.0.0.1 255.255.255.252\ninterface Virtual-Template1 type tunnel\n ip unnumbered Serial 0/1.20\ntrack 1 interface serial 0/1.20 line-protocol\nip route 10.9.0.0 255.255.0.0 Null0\nroute-map M permit 10\n match interface serial 0/1.20\n set interface Null0')).toEqual([]);
		expect(missing('interface Ethernet2/1\n no shutdown\nroute-map M permit 10\n match interface ethernet 2/2', 'nxos')).toEqual(['bad interface ethernet2/2']);
	});

	it('takes nothing from descriptions and remarks', () => {
		expect(missing('interface Loopback0\n description uses route-map OLD and vrf OLD\nip access-list extended A\n remark see prefix-list OLD\nrouter bgp 65000\n neighbor 10.0.0.2 remote-as 65001\n neighbor 10.0.0.2 description from route-map OLD\nvlan 10\n name vrf OLD')).toEqual([]);
	});

	it('reads the options after a name, and the words that are no name', () => {
		const ios = `ip community-list 2 permit 100
route-map RM permit 10
 match community 2 exact
class-map match-any C
 match any
class-map match-any NESTED
 match class C
policy-map P
 class C fragment F
  police cir 1000000
ip vrf RED
 rd 1:1
ip sla 1
track 1 ip sla 1
route-map PBR permit 10
 match track 1
 set ip vrf RED next-hop verify-availability 10.1.1.1 1 track 1
router bgp 65000
 bgp route-map priority
 neighbor G peer-group
 bgp listen range 10.0.0.0/8 peer-group G
 template peer-session S
  remote-as 65001
 neighbor 10.0.0.2 inherit peer-session S
 redistribute vrf global
router eigrp 1
 distribute-list prefix X gateway Y in
ip prefix-list X permit 10.0.0.0/8
ip prefix-list Y permit 10.0.0.0/8
table-map TM
 default copy
interface Tunnel0
 ip nhrp map group G1 service-policy output P
 tunnel protection ipsec policy ipv4 VPN
ip access-list extended VPN
 permit ip any any
aaa authentication login console local
line con 0
 login authentication console`;
		expect(missing(ios)).toEqual([]);
		// The same lines name what is missing when the definitions are gone.
		const bare = (line: string) => missing(line);
		expect(bare('route-map PBR permit 10\n set ip vrf RED next-hop verify-availability 10.1.1.1 1 track 1').sort()).toEqual(['bad track 1', 'bad vrf RED']);
		expect(bare('router bgp 65000\n neighbor 10.0.0.2 inherit peer-session S')).toEqual(['bad peer-session S']);
		expect(bare('class-map match-any NESTED\n match class C')).toEqual(['bad class-map C']);
		expect(bare('interface Tunnel0\n tunnel protection ipsec policy ipv4 VPN')).toEqual(['bad acl4 VPN']);
		const nx = `route-map LEAK permit 10
vrf context RED
 address-family ipv4 unicast
  import vrf default map LEAK
  export vrf default 100 map LEAK allow-vpn
  import vrf advertise-vpn
router ospf 1
 area 1 filter-list route-map LEAK in
aaa authentication login console local
line console
 login authentication console`;
		expect(missing(nx, 'nxos')).toEqual([]);
		expect(missing(nx.replace('route-map LEAK permit 10\n', ''), 'nxos')).toEqual(['bad route-map LEAK', 'bad route-map LEAK', 'bad route-map LEAK']);
	});

	it('takes a range of VNIs on nve1 as each of them', () => {
		const fabric = (member: string, vlan = 'vlan 10\n vn-segment 2001001\nvlan 11\n vn-segment 2001002') => `feature nv overlay\n${vlan}\ninterface loopback1\n ip address 10.0.0.1/32\ninterface nve1\n source-interface loopback1\n ${member}`;
		expect(missing(fabric('member vni 2001001-2001100'), 'nxos')).toEqual([]);
		expect(missing(fabric('member vni 2001001,2001002'), 'nxos')).toEqual([]);
		// VLAN 11's VNI is outside this range.
		expect(missing(fabric('member vni 2001001,2001050-2001060'), 'nxos')).toEqual(['warning vni 2001002']);
		expect(missing(fabric('member vni 3001-3010', ''), 'nxos')).toEqual(['warning vni 3001-3010']);
	});

	it('asks for no VLAN on an L3 VNI that ends in l3', () => {
		const vrf = (l3: string) => `feature nv overlay\nvrf context TENANT\n vni 50001${l3}\ninterface loopback1\n ip address 10.0.0.1/32\ninterface nve1\n source-interface loopback1\n member vni 50001 associate-vrf`;
		expect(missing(vrf(' l3'), 'nxos')).toEqual([]);
		expect(missing(vrf(''), 'nxos')).toEqual(['bad vni 50001', 'bad vni 50001']);
	});
});
