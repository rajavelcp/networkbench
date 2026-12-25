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

// Found by a second search on the same day, which looked at what the first had not: unused VLAN
// interfaces, the state of a VLAN, members against their port-channel, broken pastes, and OSPF and
// BGP settings no row was about.
describe('second search', () => {
	const V4A = 'no switchport\nip address 192.0.2.1 255.255.255.252';
	const V4B = 'no switchport\nip address 192.0.2.2 255.255.255.252';
	const V6 = 'no switchport\nipv6 enable';

	it.each([
		['is paged', ` ${TRUNK}\n --More--         switchport trunk native vlan 9`, /line 5 .*terminal length 0/],
		['has a wrapped list', ` switchport trunk allowed vlan 10,20,\n30,40\n ${TRUNK}`, /cut in two/],
		['has a list wrapped inside a number', ` switchport trunk allowed vlan 10,2\n0\n ${TRUNK}`, /cut in two/],
		['has short commands', ` ${TRUNK}\n sw trunk native vlan 9`, /short form/],
		['has a wrapped description', ` description uplink to\ncore\n ${TRUNK}`, /without the spaces/],
		['has one interface under another', ` ${TRUNK}\n interface GigabitEthernet1/0/2\n  shutdown`, /without the spaces/],
	])('refuses a paste that %s', (_, lines, message) => {
		const a = `hostname A\nservice timestamps log datetime\ninterface GigabitEthernet1/0/1\n${lines}`;
		expect(handle({ a, b: ios2(TRUNK), platformA: 'auto', platformB: 'auto', portA: '', portB: '' })).toMatchObject({ kind: 'error', message: expect.stringMatching(message) });
	});
	it('takes the digits of a certificate for what they are', () => {
		expect(open(run(ios(TRUNK, 'crypto pki certificate chain X\n certificate 01\n  30820330 30820218\n  3082\n  \tquit'), ios2(TRUNK)))).toEqual([]);
	});
	it('does not offer a port for a description that names a device like it', () => {
		const two = (name: string, to: string) => `hostname ${name}\ninterface Gi1/0/1\n description to ${to}\n ${TRUNK}\ninterface Gi1/0/2\n ${TRUNK}`;
		expect(run(two('CORE1', 'ACC10'), two('ACC1', 'CORE12')).comparison).toBeNull();
		expect(run(two('CORE1', 'ACC1-Gi1/0/1'), two('ACC1', 'the-CORE1')).a.port).toBe('gigabitethernet1/0/1');
	});

	it('takes a VLAN interface without an address for unused', () => {
		const unused = 'interface Vlan1\n no ip address\n shutdown';
		expect(open(run(ios(TRUNK, unused), ios2(TRUNK, unused)))).toEqual([]);
		expect(open(run(ios(TRUNK, unused), ios2(TRUNK, 'interface Vlan1\n ip address 192.0.2.2 255.255.255.0')))).toEqual([]);
		const off = (n: number) => `interface Vlan10\n ip address 192.0.2.${n} 255.255.255.0\n shutdown`;
		expect(said(run(ios(TRUNK, off(1)), ios2(TRUNK, off(2))), 'State', 'Vlan10')).toBe('warning');
	});
	it('takes one anycast gateway address at both ends for meant', () => {
		const svi = (more: string) => `interface Vlan10\n no shutdown\n ip address 192.0.2.1/24\n${more}`;
		const any = ' fabric forwarding mode anycast-gateway';
		const pair = (a: string, b: string) => said(run(nx(NX_TRUNK, svi(a)), nx(NX_TRUNK, svi(b)).replace('N1', 'N2')), 'IPv4 address');
		expect([pair(any, any), pair(any, '')]).toEqual(['same', 'fault']);
	});
	it('sees a VLAN that is not there or is switched off, on an access port and towards a router too', () => {
		const access = 'switchport mode access\nswitchport access vlan 30';
		expect(said(run(ios(access, 'vlan 10,20'), ios2(access, 'vlan 30')), 'VLANs created')).toBe('warning');
		expect(said(run(ios(access, 'vlan 30\n shutdown'), ios2(access, 'vlan 30')), 'VLAN state')).toBe('warning');
		const trunk = `${TRUNK}\nswitchport trunk allowed vlan 30`;
		expect(row(run(ios(trunk, 'vlan 30\n state suspend'), ios2(trunk, 'vlan 30')), 'VLAN state')).toMatchObject({ result: 'warning', a: { line: 7 }, b: { text: '' } });
		expect(said(run(ios(V4A), ios2(access, 'vlan 10,20')), 'VLANs created')).toBe('warning');
		expect(open(run(ios(access, 'vlan 30'), ios2(access, 'vlan 30\n name USERS')))).toEqual([]);
	});
	it('does not ask for every VLAN of a wide range', () => {
		const wide = `${TRUNK}\nswitchport trunk allowed vlan 2-4094`;
		expect(open(run(ios(wide, 'vlan 10,20'), ios2(wide, 'vlan 10,20')))).toEqual([]);
		expect(row(run(ios(wide, 'vlan 10,20'), ios2(wide, 'vlan 10')), 'VLANs created')?.b.text).toBe('no VLAN 20');
	});
	it('says what it does not follow: VLAN mapping, service instances', () => {
		expect(said(run(nx(`${NX_TRUNK}\nswitchport vlan mapping 10 20`), ios(TRUNK)), 'VLAN mapping')).toBe('unknown');
		const r = run(ios('no ip address\nservice instance 10 ethernet\n encapsulation dot1q 10\n bridge-domain 10'), nx(NX_TRUNK));
		expect([said(r, 'Service instances'), row(r, 'Untagged VLAN')]).toEqual(['unknown', undefined]);
	});
	it('sees ISL at one end, and untagged packets only one end has an address for', () => {
		expect(said(run(ios(`switchport trunk encapsulation isl\n${TRUNK}`), ios2(`switchport trunk encapsulation dot1q\n${TRUNK}`)), 'Trunk tagging')).toBe('fault');
		expect(said(run(ios(`switchport trunk encapsulation isl\n${TRUNK}`), ios2(TRUNK)), 'Trunk tagging')).toBe('unknown');
		const sub = (n: number) => `interface GigabitEthernet1/0/1.10\n encapsulation dot1Q 10\n ip address 198.51.100.${n} 255.255.255.0`;
		expect(open(run(ios(V4A, sub(1)), ios2('no ip address', sub(2))))).toEqual(['warning: Untagged packets']);
	});

	it('compares a member with its port-channel, also where a line is missing', () => {
		const po = (whole: string, member: string, name = 'A') => `hostname ${name}\nfeature lacp\ninterface port-channel1\n switchport\n${indent(whole)}\ninterface Ethernet1/1\n no shutdown\n channel-group 1 mode active\n${indent(member)}`;
		const good = po(TRUNK, NX_TRUNK, 'B');
		const member = (whole: string, lines: string) => said(run(po(whole, lines), good, { portA: 'e1/1', portB: 'e1/1' }), 'Member of port-channel1');
		expect(member(TRUNK, NX_TRUNK)).toBeUndefined();
		expect(member(TRUNK, `${NX_TRUNK}\nswitchport trunk allowed vlan 5`)).toBe('warning');
		expect(member(TRUNK, 'switchport\nswitchport trunk allowed vlan 5')).toBe('warning');
		expect(member(TRUNK, 'no switchport')).toBe('warning');
		expect(member(`${TRUNK}\nmtu 9216`, NX_TRUNK)).toBe('warning');
		expect(member(TRUNK, '')).toBe('unknown');
	});
	it('counts the members against “min-links”', () => {
		const po = (least: string, name: string) => `hostname ${name}\ninterface Port-channel1\n ${TRUNK}\n${indent(least)}\ninterface GigabitEthernet1/0/1\n ${TRUNK}\n channel-group 1 mode active`;
		const whole = { portA: 'po1', portB: 'po1' };
		expect(said(run(po('port-channel min-links 2', 'A'), po('', 'B'), whole), 'Minimum links')).toBe('warning');
		expect(said(run(po('port-channel min-links 1', 'A'), po('', 'B'), whole), 'Minimum links')).toBe('same');
	});
	it('does not take the MTU of a Nexus switch port for 1500 when a network-qos policy sets one', () => {
		const jumbo = 'policy-map type network-qos JUMBO\n  class type network-qos class-default\n    mtu 9216\n';
		const apply = 'system qos\n  service-policy type network-qos JUMBO';
		expect(said(run(nx(NX_TRUNK, jumbo + apply), ios(TRUNK)), 'Port MTU')).toBe('unknown');
		expect(said(run(nx(NX_TRUNK, jumbo), ios(TRUNK)), 'Port MTU')).toBe('same');
		expect(said(run(nx(`${NX_TRUNK}\nmtu 9216`, jumbo + apply), ios(TRUNK)), 'Port MTU')).toBe('warning');
	});
	it('lets a later address replace an earlier one', () => {
		expect(open(run(ios(`no switchport\nip address 192.0.2.2 255.255.255.252\n${V4A}`), ios2(V4B)))).toEqual([]);
	});

	const OSPF = 'ip ospf 1 area 0';
	it.each([
		['Process', 'ip ospf shutdown', 'router ospf 1', 'fault'],
		['TTL security', 'ip ospf ttl-security hops 1', 'router ospf 1', 'fault'],
		['TTL security', '', 'router ospf 1\n ttl-security all-interfaces', 'fault'],
		['TTL security', 'ip ospf ttl-security disable', 'router ospf 1\n ttl-security all-interfaces', undefined],
		['Hello interval', 'ip ospf dead-interval minimal hello-multiplier 4', 'router ospf 1', 'fault'],
	])('OSPF, %s: “%s” with “%s”', (setting, port, router, expected) => {
		expect(said(run(ios(`${V4A}\n${OSPF}\n${port}`, router), ios2(`${V4B}\n${OSPF}\nip ospf dead-interval 1`, 'router ospf 1')), setting)).toBe(expected);
	});
	it('takes back an area type, and lets fast Hellos differ in number', () => {
		const at = (a: string, b: string, more = '') => run(ios(`${V4A}\nip ospf 1 area 5\n${more && `${more} 3`}`, `router ospf 1\n${a}`), ios2(`${V4B}\nip ospf 1 area 5\n${more && `${more} 5`}`, `router ospf 1\n${b}`));
		expect(said(at(' area 5 stub\n no area 5 stub', ' area 5 stub'), 'Area type')).toBe('fault');
		expect(open(at('', '', 'ip ospf dead-interval minimal hello-multiplier'))).toEqual([]);
	});
	it('compares OSPFv3 instances, and reads the area before the address family', () => {
		const pair = (a: string, b: string) => run(ios(`${V6}\n${a}`, 'router ospfv3 1'), ios2(`${V6}\n${b}`, 'router ospfv3 1'));
		expect(said(pair('ospfv3 1 ipv6 area 0 instance 5', 'ospfv3 1 ipv6 area 0'), 'Instance ID')).toBe('fault');
		expect(said(pair('ospfv3 1 area 1 ipv6', 'ospfv3 1 ipv6 area 0'), 'Area')).toBe('fault');
		expect(pair('ospfv3 1 area 0 ipv4', 'ospfv3 1 ipv6 area 0').comparison!.unread.a.map((u) => u.text)).toEqual(['ospfv3 1 area 0 ipv4']);
	});

	const bgp = (a: string, b: string, asB = '65002') => run(ios(V4A, `router bgp 65001\n${indent(a)}`), ios2(V4B, `router bgp ${asB}\n${indent(b)}`));
	const TO_B = 'neighbor 192.0.2.2 remote-as 65002';
	const TO_A = 'neighbor 192.0.2.1 remote-as 65001';
	it('sees one BGP router ID at both ends', () => {
		const id = 'bgp router-id 192.0.2.9';
		expect(said(bgp(`${id}\nneighbor 192.0.2.2 remote-as 65001`, `${id}\n${TO_A}`, '65001'), 'Router ID', 'BGP')).toBe('fault');
		expect(said(bgp(`${id}\n${TO_B}`, `${id}\n${TO_A}`), 'Router ID', 'BGP')).toBe('warning');
		expect(open(bgp(`${id}\n${TO_B}`, TO_A))).toEqual([]);
	});
	it('lets a later neighbor line replace or remove an earlier one', () => {
		expect(said(bgp(`${TO_B}\nneighbor 192.0.2.2 remote-as 65003`, TO_A), 'AS number of R2')).toBe('fault');
		expect(said(bgp(`${TO_B}\nno neighbor 192.0.2.2`, TO_A), 'Neighbor')).toBe('fault');
		const key = 'password SAME';
		expect(said(bgp(`${TO_B}\nneighbor 192.0.2.2 ${key}\nno neighbor 192.0.2.2 password`, `${TO_A}\nneighbor 192.0.2.1 ${key}`), 'Password')).toBe('fault');
	});
	it('says that no address family in common means no session', () => {
		const only = `${TO_B}\naddress-family ipv4\n no neighbor 192.0.2.2 activate\naddress-family vpnv4\n neighbor 192.0.2.2 activate`;
		expect(said(bgp(only, TO_A), 'Address family vpnv4')).toBe('fault');
	});
});

// Every setting above thrown together at random: swapping the ends must not change an answer.
describe('random links', () => {
	let seed = 11;
	const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
	const some = (items: string[]) => items.filter(() => !next(4)).join('\n');
	const L2 = [TRUNK, 'switchport mode access', 'switchport trunk native vlan 10', 'switchport trunk allowed vlan 10,20', 'no switchport trunk allowed vlan', 'channel-group 1 mode active', 'channel-group 1 mode passive', 'spanning-tree portfast trunk', 'spanning-tree bpduguard enable', 'source template T', 'speed nonegotiate', 'fec cl74', 'fec rs-fec', 'shutdown', 'switchport vlan mapping 10 20', 'switchport trunk encapsulation isl'];
	const L3 = ['ip address 192.0.2.5 255.255.255.0 secondary', 'ipv6 address FE80::1 link-local', 'ipv6 address autoconfig', 'ip address dhcp', 'ip ospf 1 area 0', 'ip ospf authentication message-digest', 'ip ospf message-digest-key 1 md5 X', 'ip ospf authentication-key Y', 'ip ospf mtu-ignore', 'mtu 9000', 'vrf forwarding V', 'ip ospf shutdown', 'ip ospf ttl-security', 'ip ospf dead-interval minimal hello-multiplier 3', 'service instance 1 ethernet'];
	const REST = ['vlan dot1q tag native', 'spanning-tree portfast default', 'system mtu 9000', 'system mtu jumbo 9100', 'router ospf 1\n passive-interface default', 'template T\n switchport mode trunk', 'interface Port-channel1\n switchport mode trunk', 'interface Vlan10\n ip address 198.51.100.1 255.255.255.0', 'interface Vlan1\n no ip address\n shutdown', 'vlan 10\n state suspend', 'vlan 20,30', 'policy-map type network-qos Q\n class type network-qos class-default\n  mtu 9216\nsystem qos\n service-policy type network-qos Q'];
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
