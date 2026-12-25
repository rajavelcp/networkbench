// Hard cases for the link config checker, found by searching it for wrong answers (2026-12-25): first
// the ones where it said two ends fit and they do not, or filled in what the paste does not say,
// then the ones where it named a mismatch that is not one.
import { describe, expect, it } from 'vitest';
import { type LinkRequest, type LinkResult, handle } from '../src/lib/link/report';
import type { Row } from '../src/lib/link/result';

type Compared = Extract<LinkResult, { kind: 'compared' }>;

function run(a: string, b: string, more: Partial<LinkRequest> = {}): Compared {
	const result = handle({ a, b, platformA: 'auto', platformB: 'auto', portA: '', portB: '', ...more });
	if (result.kind !== 'compared') throw new Error(JSON.stringify(result));
	return result;
}
const indent = (lines: string) => lines.split('\n').filter(Boolean).map((l) => ` ${l}`).join('\n');
const ios = (lines: string, rest = '', name = 'R1') => `hostname ${name}\nservice timestamps log datetime\ninterface GigabitEthernet1/0/1\n${indent(lines)}\n${rest}`;
const ios2 = (lines: string, rest = '') => ios(lines, rest, 'R2');
const nxRaw = (lines: string, rest = '') => `hostname N1\nfeature lacp\ninterface Ethernet1/1\n${indent(lines)}\n${rest}`;
const nx = (lines: string, rest = '') => nxRaw(`${lines}\nno shutdown`, rest);
const rows = (r: Compared, section = ''): Row[] => r.comparison!.sections.filter((s) => s.title.includes(section)).flatMap((s) => s.rows);
const row = (r: Compared, setting: string, section = '') => rows(r, section).find((x) => x.setting === setting);
const said = (r: Compared, setting: string, section = '') => row(r, setting, section)?.result;
const open = (r: Compared) => rows(r).filter((x) => x.result !== 'same').map((x) => `${x.result}: ${x.setting}`);

const TRUNK = 'switchport mode trunk';
const NX_TRUNK = `switchport\n${TRUNK}`;

describe('reading a paste', () => {
	it('refuses a paste that lost its indentation, instead of showing defaults', () => {
		const flat = 'hostname R1\ninterface Gi1/0/1\nswitchport mode trunk\nswitchport trunk native vlan 99';
		const answer = (a: string) => handle({ a, b: ios2(TRUNK), platformA: 'ios', platformB: 'auto', portA: '', portB: '' });
		expect(answer(flat)).toMatchObject({ kind: 'error', message: expect.stringMatching(/^End A .*line 3/) });
		expect(answer('interface Gi1/0/1\nSW1(config-if)#switchport mode trunk')).toMatchObject({ kind: 'error' });
		// A paste that starts in the middle of an interface is fine.
		expect(answer(`switchport mode access\n${ios(TRUNK)}`)).toMatchObject({ kind: 'compared' });
	});
	it('reads interface ranges', () => {
		const two = (range: string) => `hostname A\n${range}\n switchport mode trunk\n switchport trunk native vlan 9\ninterface Gi1/0/2\n description x`;
		for (const range of ['interface range Gi1/0/1 - 3', 'interface range Gi1/0/1-2, Gi1/0/7', 'interface range GigabitEthernet1/0/1 , GigabitEthernet1/0/2'])
			expect(row(run(two(range), ios2(TRUNK), { portA: 'gi1/0/2', portB: 'gi1/0/1' }), 'Native VLAN'), range).toMatchObject({ result: 'fault', a: { text: '9' } });
		const nexus = 'hostname N\nfeature lacp\ninterface Ethernet1/1-2\n  switchport\n  switchport access vlan 7';
		expect(row(run(nexus, ios2('switchport mode access'), { portA: 'e1/2', portB: 'gi1/0/1' }), 'Access VLAN')).toMatchObject({ result: 'fault', a: { text: '7' } });
	});
	it('lets a later “no” take a setting back', () => {
		expect(row(run(ios(`${TRUNK}\nswitchport trunk allowed vlan 10\nno switchport trunk allowed vlan`), ios2(`${TRUNK}\nswitchport trunk allowed vlan 10`)), 'Allowed VLANs')).toMatchObject({ result: 'warning', a: { text: 'all (default)' } });
		expect(said(run(ios('no switchport\nip address 192.0.2.1 255.255.255.0\nno ip address'), ios2('no switchport\nip address 192.0.2.2 255.255.255.0')), 'IPv4 address')).toBe('warning');
	});
	it('reads interface templates and port profiles, and says when one is missing', () => {
		const from = (more: string) => run(ios('source template UP', `template UP\n switchport mode trunk\n switchport trunk native vlan 9\n${more}`), ios2(TRUNK));
		expect(row(from(''), 'Native VLAN')).toMatchObject({ result: 'fault', a: { text: '9' } });
		expect(said(run(ios('source template UP\nswitchport mode trunk'), ios2(TRUNK)), 'Template')).toBe('unknown');
		// The template may set what no line does, so a default is not judged.
		const gone = run(nx(`${NX_TRUNK}\ninherit port-profile UP`), ios2(`${TRUNK}\nchannel-group 1 mode active`));
		expect(['Mode', 'Native VLAN', 'Channel mode', 'Port MTU'].map((s) => said(gone, s))).toEqual(['same', 'unknown', 'unknown', 'unknown']);
		const profile = `port-profile type ethernet UP\n  switchport\n  switchport mode trunk\n  mtu 9216\n  no shutdown\n  state enabled\n`;
		expect(row(run(nxRaw('inherit port-profile UP', profile), ios2(TRUNK)), 'Port MTU')?.a.text).toBe('9216');
	});
	it('does not offer the management ports as the link', () => {
		const mgmt = (n: number) => `hostname N${n}\nfeature lacp\ninterface mgmt0\n  vrf member management\n  ip address 192.0.2.${n}/24\ninterface Ethernet1/1\n  switchport\ninterface Ethernet1/2\n  switchport`;
		expect(run(mgmt(1), mgmt(2)).comparison).toBeNull();
	});
});

describe('port', () => {
	it('does not take a Nexus port without “no shutdown” for up', () => {
		expect(said(run(ios(TRUNK), nxRaw(NX_TRUNK)), 'State')).toBe('unknown');
		expect(said(run(ios(TRUNK), nxRaw(NX_TRUNK, 'no system default switchport shutdown')), 'State')).toBe('same');
		expect(said(run(ios(TRUNK), nx(NX_TRUNK)), 'State')).toBe('same');
	});
	it('sees negotiation switched off at one end', () => {
		expect(said(run(ios(`${TRUNK}\nspeed nonegotiate`), ios2(TRUNK)), 'Negotiation')).toBe('warning');
		expect(said(run(ios('no switchport\nno negotiation auto'), ios2('no switchport\nnegotiation auto')), 'Negotiation')).toBe('warning');
		expect(said(run(ios(`${TRUNK}\nspeed nonegotiate`), nx(`${NX_TRUNK}\nno negotiate auto`)), 'Negotiation')).toBe('same');
	});
	it.each([['cl74', 'fc-fec', 'same'], ['cl91', 'rs-fec', 'unknown'], ['cl74', 'rs-fec', 'fault'], ['off', 'rs-fec', 'fault'], ['auto', 'rs-fec', 'unknown']])('FEC %s on a Catalyst with %s on a Nexus', (x, y, expected) => {
		expect(said(run(ios(`${TRUNK}\nfec ${x}`), nx(`${NX_TRUNK}\nfec ${y}`)), 'FEC')).toBe(expected);
	});
});

describe('port-channel', () => {
	const po = (name: string, members: string[]) => `hostname ${name}\ninterface Port-channel1\n switchport mode trunk\n${members.map((m, n) => `interface GigabitEthernet1/0/${n + 1}\n switchport mode trunk\n${indent(m)}`).join('\n')}`;
	const whole = { portA: 'po1', portB: 'po1' };
	it('looks at the mode of every member', () => {
		const r = run(po('A', ['channel-group 1 mode active', 'channel-group 1 mode passive']), po('B', ['channel-group 1 mode passive', 'channel-group 1 mode passive']), whole);
		expect(said(r, 'Channel mode')).toBe('warning');
	});
	it('does not call the bundle down for one member that is shut down', () => {
		const up = 'channel-group 1 mode active';
		expect(said(run(po('A', [up, `${up}\nshutdown`]), po('B', [up, up]), whole), 'State')).toBe('warning');
		expect(said(run(po('A', [`${up}\nshutdown`, `${up}\nshutdown`]), po('B', [up, up]), whole), 'State')).toBe('fault');
	});
	it('says when the port-channel interface was not pasted', () => {
		const routed = 'no switchport\nno ip address\nchannel-group 5 mode active';
		expect(said(run(ios(routed), ios2(routed)), 'Port-channel interface')).toBe('unknown');
	});
});

describe('VLANs', () => {
	const sub = (tag: string) => `hostname R1\nservice timestamps log datetime\ninterface Gi0/0/0\n no ip address\ninterface Gi0/0/0.10\n encapsulation dot1Q ${tag}\n ip address 192.0.2.1 255.255.255.0`;
	const plain = ios('no switchport\nip address 192.0.2.1 255.255.255.0');
	it('needs the native VLAN allowed for a router’s untagged packets', () => {
		expect(said(run(plain, nx(`${NX_TRUNK}\nswitchport trunk allowed vlan 10`)), 'Untagged VLAN')).toBe('fault');
		expect(said(run(plain, nx(NX_TRUNK, 'vlan dot1q tag native')), 'Untagged VLAN')).toBe('fault');
		expect(said(run(plain, nx(NX_TRUNK)), 'Untagged VLAN')).toBe('same');
		expect(said(run(sub('10 native'), nx(`${NX_TRUNK}\nswitchport trunk native vlan 10\nswitchport trunk allowed vlan 20`)), 'Native VLAN')).toBe('fault');
	});
	it('compares the VLAN interface of a tagged native VLAN', () => {
		const r = run(sub('10'), nx(`${NX_TRUNK}\nswitchport trunk native vlan 10`, 'vlan dot1q tag native\ninterface Vlan10\n no shutdown\n ip address 192.0.9.2/24'));
		expect([said(r, 'Tag 10'), said(r, 'IPv4 address')]).toEqual(['same', 'fault']);
	});
	it('reads “exclude control” on the native tag', () => {
		expect(said(run(ios(TRUNK), nx(NX_TRUNK, 'vlan dot1q tag native exclude control')), 'Native VLAN tagged')).toBe('fault');
	});
	it('does not call two different native VLANs that are both tagged a leak', () => {
		const tag = 'vlan dot1q tag native';
		expect(said(run(ios(`${TRUNK}\nswitchport trunk native vlan 5`, tag), ios2(TRUNK, tag)), 'Native VLAN')).toBe('warning');
	});
	it('keeps a global edge default to access ports', () => {
		const all = 'spanning-tree portfast default';
		expect(row(run(ios(TRUNK, all), ios2(TRUNK, all)), 'Port type')).toMatchObject({ result: 'same', a: { text: 'normal (default)' } });
		expect(said(run(ios('switchport mode access', all), ios2('switchport mode access')), 'Port type')).toBe('warning');
	});
	it('says that double tags are not compared', () => {
		expect(said(run(sub('10 second-dot1q 20'), sub('10 second-dot1q 30').replace('R1', 'R2')), 'Double tags')).toBe('unknown');
	});
});

describe('MTU and addresses', () => {
	const l3 = (lines: string) => `no switchport\n${lines}`;
	it('reads “system mtu jumbo” and “system mtu routing” of older Catalysts', () => {
		const old = (rest: string) => run(ios(TRUNK, rest), nx(`${NX_TRUNK}\nmtu 9000`));
		expect(row(old('system mtu jumbo 9000'), 'Port MTU')).toMatchObject({ result: 'same', a: { text: '9000' } });
		const routed = run(ios(l3('ip address 192.0.2.1 255.255.255.0'), 'system mtu routing 1400\nsystem mtu jumbo 9000'), ios2(l3('ip address 192.0.2.2 255.255.255.0')));
		expect(row(routed, 'IPv4 MTU')).toMatchObject({ result: 'warning', a: { text: '1400' } });
	});
	it('says when the MTU of a Nexus subinterface is not known', () => {
		const nexus = nx('no switchport\nmtu 9216', 'interface Ethernet1/1.10\n encapsulation dot1q 10\n ip address 192.0.2.2/24\n no shutdown');
		const router = ios('no switchport', 'interface GigabitEthernet1/0/1.10\n encapsulation dot1Q 10\n ip address 192.0.2.1 255.255.255.0');
		expect(said(run(router, nexus), 'IPv4 MTU')).toBe('unknown');
	});
	it('sees one link-local address at both ends', () => {
		const ll = 'ipv6 address FE80::1 link-local';
		expect(said(run(ios(l3(ll)), ios2(l3(ll))), 'IPv6 address')).toBe('fault');
		expect(said(run(ios(l3(ll)), nx(l3('ipv6 link-local fe80::1'))), 'IPv6 address')).toBe('fault');
		expect(said(run(ios(l3(ll)), nx(l3('ipv6 link-local fe80::2'))), 'IPv6 address')).toBe('same');
	});
	it('does not guess an address the configuration does not hold', () => {
		const v4 = 'ip address 192.0.2.1 255.255.255.0';
		expect(said(run(ios(l3(v4)), ios2(l3('ip unnumbered Loopback7'))), 'IPv4 address')).toBe('unknown');
		expect(said(run(ios(l3('ipv6 address 2001:db8::1/64')), ios2(l3('ipv6 address autoconfig'))), 'IPv6 address')).toBe('unknown');
		expect(said(run(ios(l3('ipv6 address 2001:db8::1/64')), ios2(l3('ipv6 address ISP ::1:0:0:0:1/64'))), 'IPv6 address')).toBe('unknown');
	});
	it('looks at secondary addresses', () => {
		const two = 'ip address 192.0.2.1 255.255.255.0\nip address 198.51.100.1 255.255.255.0 secondary';
		expect(said(run(ios(l3(two)), ios2(l3('ip address 198.51.100.2 255.255.255.0'))), 'IPv4 address')).toBe('warning');
		expect(said(run(ios(l3(two)), ios2(l3('ip address 192.0.2.2 255.255.255.0\nip address 198.51.100.1 255.255.255.0 secondary'))), 'IPv4 address')).toBe('fault');
	});
});

describe('OSPF', () => {
	const A = 'no switchport\nip address 192.0.2.1 255.255.255.252\nip ospf 1 area 0';
	const B = 'no switchport\nip address 192.0.2.2/30\nip router ospf 1 area 0';
	const pair = (a = '', b = '', restA = 'router ospf 1', restB = 'router ospf 1') => run(ios(`${A}\n${a}`, restA), nx(`${B}\n${b}`, restB));
	const md5 = (id: number, key: string) => `ip ospf message-digest-key ${id} md5 ${key}`;
	const ON = 'ip ospf authentication message-digest';
	it('compares only the keys the authentication type uses', () => {
		expect(said(pair(`${ON}\nip ospf authentication-key OLD\n${md5(1, 'X')}`, `${ON}\nip ospf authentication-key OLD\n${md5(2, 'X')}`), 'Authentication')).toBe('fault');
		expect(said(pair(`ip ospf authentication\nip ospf authentication-key K\n${md5(1, 'X')}`, `ip ospf authentication\nip ospf authentication-key K\n${md5(1, 'Y')}`), 'Authentication')).toBe('same');
	});
	it('does not show defaults for a process that was not pasted', () => {
		const r = pair('', '', '', 'router ospf 1\n  passive-interface default');
		expect(said(r, 'Process')).toBe('unknown');
		expect(row(pair('', '', ''), 'Area type')).toBeUndefined();
		// The area may set what the interface does not.
		expect(said(pair('', `${ON}\n${md5(1, 'X')}`, ''), 'Authentication')).toBe('unknown');
		expect(said(pair(), 'Process')).toBeUndefined();
	});
	it('sees a process that is shut down', () => {
		expect(said(pair('', '', 'router ospf 1\n shutdown'), 'Process')).toBe('fault');
	});
	it('lists the OSPFv3 lines it does not compare', () => {
		const r = run(ios('no switchport\nipv6 enable\nospfv3 1 ipv6 area 0\nospfv3 1 ipv6 bfd'), ios2('no switchport\nipv6 enable'));
		expect(r.comparison!.unread.a.map((u) => u.text)).toEqual(['ospfv3 1 ipv6 bfd']);
	});
});

describe('BGP', () => {
	const A = 'no switchport\nip address 192.0.2.1 255.255.255.252';
	const B = 'no switchport\nip address 192.0.2.2/30';
	const NEAR = ' neighbor 192.0.2.2 remote-as 65002';
	const FAR = '  neighbor 192.0.2.1\n    remote-as 65001\n    address-family ipv4 unicast';
	const pair = (a: string, b: string) => run(ios(A, `router bgp 65001\n${a}`), nx(B, `router bgp 65002\n${b}`));
	it('sees every form of a shut down neighbor', () => {
		for (const how of ['shutdown graceful 600 community 5', 'shutdown message maintenance']) expect(said(pair(`${NEAR}\n neighbor 192.0.2.2 ${how}`, FAR), 'State', 'BGP'), how).toBe('fault');
		expect(said(pair(NEAR, `  shutdown\n${FAR}`), 'State', 'BGP')).toBe('fault');
	});
	it('wants an address family on a Nexus, also when both ends have none', () => {
		const side = (n: number) => `hostname N${n}\nfeature bgp\ninterface Ethernet1/1\n  no switchport\n  no shutdown\n  ip address 192.0.2.${n}/30\nrouter bgp 6500${n}\n  neighbor 192.0.2.${3 - n}\n    remote-as 6500${3 - n}`;
		expect(said(run(side(1), side(2)), 'Address family')).toBe('fault');
	});
	it('sees a neighbor in another VRF than its address', () => {
		const r = run(ios(A, 'router bgp 65001\n neighbor 192.0.2.2 remote-as 65001'), nx(`vrf member BLUE\n${B}`, 'router bgp 65001\n  neighbor 192.0.2.1\n    remote-as 65001\n    address-family ipv4 unicast'));
		expect(said(r, 'VRF', 'BGP')).toBe('fault');
		const good = run(ios(A, 'router bgp 65001\n neighbor 192.0.2.2 remote-as 65001'), nx(`vrf member BLUE\n${B}`, 'router bgp 65001\n  vrf BLUE\n    neighbor 192.0.2.1\n      remote-as 65001\n      address-family ipv4 unicast'));
		expect(open(good)).toEqual([]);
	});
	it('sees two ends that both wait, and TCP-AO', () => {
		const wait = 'transport connection-mode passive';
		expect(said(pair(`${NEAR}\n neighbor 192.0.2.2 ${wait}`, FAR.replace('    address', `    ${wait}\n    address`)), 'Connection mode')).toBe('fault');
		expect(said(pair(`${NEAR}\n neighbor 192.0.2.2 ao KEYS`, FAR), 'TCP-AO')).toBe('fault');
	});
	it('follows a peer-session template inside another', () => {
		const nested = ' template peer-session BASE\n  remote-as 65002\n exit-peer-session\n template peer-session EDGE\n  inherit peer-session BASE\n exit-peer-session\n neighbor 192.0.2.2 inherit peer-session EDGE';
		expect(open(pair(nested, FAR))).toEqual([]);
	});
	it('reads alternate AS numbers, and leaves a route-map open', () => {
		const listen = (as: string) => pair(` bgp listen range 192.0.2.0/30 peer-group G\n neighbor G peer-group\n neighbor G remote-as ${as}`, FAR);
		expect(said(listen('65009 alternate-as 65002 65003'), 'AS number of N1')).toBe('same');
		expect(said(pair(NEAR, FAR.replace('192.0.2.1', '192.0.2.0/30').replace('remote-as 65001', 'remote-as route-map PEERS')), 'AS number of R1')).toBe('unknown');
	});
	it('says that a neighbor named by its interface is not compared', () => {
		const r = run(ios(A, `router bgp 65001`), nx(B, 'router bgp 65002\n  neighbor Ethernet1/1\n    remote-as 65001'));
		expect(said(r, 'Neighbor')).toBe('unknown');
		expect(r.comparison!.absent).not.toContain('a BGP neighbor line for the other end');
	});
	it('names the reason when the update-source interface was not pasted', () => {
		const r = pair(`${NEAR}\n neighbor 192.0.2.2 update-source Loopback9`, FAR);
		expect(row(r, 'Source address', 'BGP')?.message).toContain('Loopback9');
	});
});

// Every setting above thrown together at random: swapping the ends must not change an answer.
describe('random links', () => {
	let seed = 11;
	const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
	const some = (items: string[]) => items.filter(() => !next(4)).join('\n');
	const L2 = [TRUNK, 'switchport mode access', 'switchport trunk native vlan 10', 'switchport trunk allowed vlan 10,20', 'no switchport trunk allowed vlan', 'channel-group 1 mode active', 'channel-group 1 mode passive', 'spanning-tree portfast trunk', 'spanning-tree bpduguard enable', 'source template T', 'speed nonegotiate', 'fec cl74', 'fec rs-fec', 'shutdown'];
	const L3 = ['ip address 192.0.2.5 255.255.255.0 secondary', 'ipv6 address FE80::1 link-local', 'ipv6 address autoconfig', 'ip address dhcp', 'ip ospf 1 area 0', 'ip ospf authentication message-digest', 'ip ospf message-digest-key 1 md5 X', 'ip ospf authentication-key Y', 'ip ospf mtu-ignore', 'mtu 9000', 'vrf forwarding V'];
	const REST = ['vlan dot1q tag native', 'spanning-tree portfast default', 'system mtu 9000', 'system mtu jumbo 9100', 'router ospf 1\n passive-interface default', 'template T\n switchport mode trunk', 'interface Port-channel1\n switchport mode trunk', 'interface Vlan10\n ip address 198.51.100.1 255.255.255.0'];
	const make = (n: number) => {
		const lines = next(2) ? some(L2) : `no switchport\nip address 192.0.2.${n} 255.255.255.0\n${some(L3)}`;
		const bgp = next(2) ? '' : `router bgp 65001\n neighbor 192.0.2.${3 - n} remote-as ${65001 + next(2)}\n${indent(some([`neighbor 192.0.2.${3 - n} shutdown message x`, `neighbor 192.0.2.${3 - n} transport connection-mode passive`, `neighbor 192.0.2.${3 - n} ttl-security hops 1`]))}`;
		return `${next(2) ? ios(lines, '', `D${n}`) : nxRaw(lines).replace('N1', `D${n}`)}${some(REST)}\n${bgp}`;
	};
	it('are read the same from either end', () => {
		for (let i = 0; i < 1500; i++) {
			const [a, b] = [make(1), make(2)];
			const key = (r: Compared, swap: boolean) => rows(r).map((x) => [x.setting, x.result, swap ? x.b.text : x.a.text, swap ? x.a.text : x.b.text, x.message.replace(/[.,()“”]/g, '').split(' ').sort().join(' ')].join('; ')).sort();
			const at = (x: string) => (x.includes('Ethernet1/1\n') ? 'ethernet1/1' : 'gi1/0/1');
			const [pa, pb] = [at(a), at(b)];
			expect(key(run(b, a, { portA: pb, portB: pa }), true), `${a}\n---\n${b}`).toEqual(key(run(a, b, { portA: pa, portB: pb }), false));
		}
	});
});
