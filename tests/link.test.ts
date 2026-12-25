import { describe, expect, it } from 'vitest';
import type { Section } from '../src/lib/link/result';
import { LINK_SAMPLES } from '../src/lib/link/examples';
import { type LinkRequest, type LinkResult, handle } from '../src/lib/link/report';
import { masked, sameSecret } from '../src/lib/link/secret';
import { NO_MISMATCH, count, problems, problemsText } from '../src/lib/link/words';
import { otherVendor } from '../src/lib/vendor';

type Compared = Extract<LinkResult, { kind: 'compared' }>;

function run(a: string, b: string, more: Partial<LinkRequest> = {}): Compared {
	const result = handle({ a, b, platformA: 'auto', platformB: 'auto', portA: '', portB: '', ...more });
	if (result.kind !== 'compared') throw new Error(JSON.stringify(result));
	return result;
}
// Each end as IOS-XE ("ios") or NX-OS ("nx"), with the lines of one port.
const ios = (lines: string, rest = '') => `hostname R1\nservice timestamps log datetime\ninterface GigabitEthernet1/0/1\n${indent(lines)}\n${rest}`;
const ios2 = (lines: string, rest = '') => ios(lines, rest).replace('hostname R1', 'hostname R2');
const nx = (lines: string, rest = '') => `hostname N1\nfeature lacp\ninterface Ethernet1/1\n no shutdown\n${indent(lines)}\n${rest}`;
const indent = (lines: string) =>
	lines
		.split('\n')
		.filter(Boolean)
		.map((l) => ` ${l}`)
		.join('\n');

const sectionsOf = (r: Compared): Section[] => r.comparison!.sections;
const row = (r: Compared, setting: string, section = '') => sectionsOf(r).filter((s) => s.title.includes(section)).flatMap((s) => s.rows).find((x) => x.setting === setting);
const results = (r: Compared) => problems(sectionsOf(r)).map((p) => `${p.row.result}: ${p.section}, ${p.row.setting}`);
const said = (r: Compared, setting: string, section = '') => row(r, setting, section)?.result;

const TRUNK = 'switchport mode trunk';

describe('the examples', () => {
	const [simple, complex] = LINK_SAMPLES.map((s) => run(s.a, s.b));

	it('finds the ports and platforms by itself', () => {
		expect([simple.a.port, simple.b.port, simple.found]).toEqual(['gigabitethernet1/0/48', 'gigabitethernet1/0/1', 'their descriptions name each other']);
		expect([complex.a.port, complex.b.port]).toEqual(['port-channel10', 'port-channel10']);
		expect([complex.a.platform, complex.b.platform]).toEqual(['ios', 'nxos']);
		for (const s of LINK_SAMPLES) expect([otherVendor(s.a), otherVendor(s.b)]).toEqual([null, null]);
	});

	it('pins every finding', () => {
		expect(results(simple)).toEqual(['fault: VLANs, Native VLAN', 'warning: VLANs, Allowed VLANs']);
		expect(results(complex)).toEqual([
			'fault: Spanning tree, Port type',
			'fault: OSPF, Vlan100, IP MTU',
			'warning: VLANs, Allowed VLANs',
			'warning: MTU, Port MTU',
			'warning: Vlan100, VLAN 100, IPv6 MTU',
			'warning: BGP session 198.51.100.1 to 198.51.100.2, Source address',
			'warning: BGP session 198.51.100.1 to 198.51.100.2, Address family l2vpn evpn',
		]);
	});

	it('copies the findings as text, without a key', () => {
		const text = problemsText(sectionsOf(complex), complex.a.name, complex.b.name);
		expect(text).toContain('Mismatch: OSPF, Vlan100, IP MTU\n  CORE1: 9198 (line 3)\n  LEAF1: 9216 (line 11)');
		expect(JSON.stringify(complex)).not.toContain('EXAMPLE-KEY');
	});
});

describe('choosing the ports', () => {
	it('goes by a shared subnet, also on subinterfaces', () => {
		const a = 'hostname R1\ninterface Gi0/0/0\n ip address 192.0.2.1 255.255.255.252\ninterface Gi0/0/1\n ip address 198.51.100.1 255.255.255.0';
		expect(run(a, 'hostname R2\ninterface Gi0/0/2\n ip address 192.0.2.2 255.255.255.252\ninterface Gi0/0/3\n no ip address')).toMatchObject({ found: 'they share a subnet', a: { port: 'gigabitethernet0/0/0' }, b: { port: 'gigabitethernet0/0/2' } });
		const sub = (n: number) => `interface Gi0/0/0\n no ip address\ninterface Gi0/0/0.10\n encapsulation dot1Q 10\n ipv6 address 2001:db8::${n}/64\ninterface Gi0/0/1\n shutdown`;
		expect(run(sub(1), sub(2))).toMatchObject({ a: { port: 'gigabitethernet0/0/0' }, b: { port: 'gigabitethernet0/0/0' } });
	});

	it('offers none when nothing tells, and takes the visitor’s choice', () => {
		const two = 'interface Gi1/0/1\n switchport mode trunk\ninterface Gi1/0/2\n switchport mode access';
		const open = run(two, two);
		expect(open.comparison).toBeNull();
		expect(open.a.ports.map((p) => p.label)).toEqual(['Gi1/0/1', 'Gi1/0/2']);
		expect(said(run(two, two, { portA: 'gigabitethernet1/0/1', portB: 'gigabitethernet1/0/2' }), 'Mode')).toBe('fault');
		// One chosen, the other not: nothing is filled in behind the visitor's back.
		expect(run(two, two, { portA: 'gigabitethernet1/0/1' }).comparison).toBeNull();
	});

	it('tells two devices of one name apart, and refuses another vendor', () => {
		expect(run(ios(TRUNK), ios(TRUNK))).toMatchObject({ a: { name: 'R1 (end A)' }, b: { name: 'R1 (end B)' } });
		expect(handle({ a: ios(TRUNK), b: 'set system host-name r1', platformA: 'auto', platformB: 'auto', portA: '', portB: '' })).toMatchObject({ kind: 'refused', message: expect.stringMatching(/^End B looks like Juniper Junos/) });
	});
});

describe('port settings', () => {
	it('sees a shutdown, a speed and a duplex mismatch', () => {
		expect(said(run(ios(TRUNK), ios2(`${TRUNK}\nshutdown`)), 'State')).toBe('fault');
		expect(said(run(ios('no switchport\nspeed 100\nduplex full'), ios2('no switchport\nspeed 1000\nduplex half')), 'Speed')).toBe('fault');
		const auto = run(ios('no switchport\nduplex full'), ios2('no switchport'));
		expect([said(auto, 'Duplex'), said(auto, 'Speed')]).toEqual(['warning', undefined]);
		expect(said(run(ios('no switchport\nspeed auto'), nx('no switchport\nspeed auto')), 'Speed')).toBe('same');
	});
});

describe('port-channel modes', () => {
	// Whether each pair forms a channel, from Cisco's EtherChannel and port-channel guides.
	const MODES = ['on', 'active', 'passive', 'desirable', 'auto'];
	const FORMS = new Set(['on on', 'active active', 'active passive', 'passive active', 'desirable desirable', 'desirable auto', 'auto desirable']);
	it.each(MODES.flatMap((x) => MODES.map((y) => [x, y])))('%s with %s', (x, y) => {
		expect(said(run(ios(`${TRUNK}\nchannel-group 1 mode ${x}`), ios2(`${TRUNK}\nchannel-group 2 mode ${y}`)), 'Channel mode')).toBe(FORMS.has(`${x} ${y}`) ? 'same' : 'fault');
	});

	it('reads “on” from a Nexus without a mode, and a bundle at one end only', () => {
		expect(said(run(ios(`${TRUNK}\nchannel-group 1 mode on`), nx(`switchport\n${TRUNK}\nchannel-group 1`)), 'Channel mode')).toBe('same');
		expect(said(run(ios(`${TRUNK}\nchannel-group 1 mode active`), nx(`switchport\n${TRUNK}`)), 'Channel mode')).toBe('fault');
	});

	it('counts members, except on a vPC, and reads the VLANs from the port-channel', () => {
		const po = (n: number, extra = '') => `hostname X${n}\nfeature lacp\ninterface port-channel5\n switchport\n switchport mode trunk\n switchport trunk allowed vlan ${n}0\n${extra}${Array.from({ length: n }, (_, k) => `interface Ethernet1/${k + 1}\n switchport\n channel-group 5 mode active\n`).join('')}`;
		const plain = run(po(1), po(2), { portA: 'port-channel5', portB: 'port-channel5' });
		expect([said(plain, 'Members'), said(plain, 'Allowed VLANs')]).toEqual(['warning', 'fault']);
		expect(said(run(po(1, ' vpc 5\n'), po(2), { portA: 'port-channel5', portB: 'port-channel5' }), 'Members')).toBe('same');
		// A member chosen on its own uses its port-channel's lines as well.
		expect(row(run(po(1), po(2), { portA: 'ethernet1/1', portB: 'ethernet1/2' }), 'Allowed VLANs')?.a.text).toBe('10');
	});

	it('points at a member set unlike its port-channel', () => {
		const a = `hostname A\ninterface Port-channel1\n switchport mode trunk\ninterface Gi1/0/1\n switchport mode access\n channel-group 1 mode active`;
		expect(row(run(a, ios2(`${TRUNK}\nchannel-group 1 mode active`), { portA: 'gi1/0/1', portB: 'gi1/0/1' }), 'Member of Port-channel1')).toMatchObject({ result: 'warning', a: { line: 5 }, b: { text: '' } });
	});
});

describe('trunk modes', () => {
	// What each end becomes, from the DTP table of the Catalyst 9300 VLAN guide.
	const access = 'switchport mode access';
	const auto = 'switchport mode dynamic auto';
	const desirable = 'switchport mode dynamic desirable';
	const quiet = `${TRUNK}\nswitchport nonegotiate`;
	it.each([
		[TRUNK, TRUNK, 'same'],
		[TRUNK, access, 'fault'],
		[TRUNK, auto, 'same'],
		[TRUNK, desirable, 'same'],
		[auto, desirable, 'same'],
		[auto, auto, 'same'],
		[desirable, access, 'same'],
		[quiet, auto, 'fault'],
		[quiet, desirable, 'fault'],
		[quiet, TRUNK, 'same'],
	])('%s with %s', (x, y, expected) => {
		expect(said(run(ios(x), ios2(y)), 'Mode')).toBe(expected);
	});

	it('knows a Nexus sends no DTP', () => {
		expect(row(run(ios(auto), nx(`switchport\n${TRUNK}`)), 'Mode')).toMatchObject({ result: 'fault', message: expect.stringContaining('NX-OS does not send') });
	});

	it('says when a Nexus port may switch or route', () => {
		expect(said(run(ios(TRUNK), nx('description x')), 'Mode')).toBe('unknown');
		expect(said(run(ios(TRUNK), nx('description x', 'system default switchport')), 'Mode')).toBe('fault');
	});

	it('does not compare a mode it does not read', () => {
		expect(said(run(ios(TRUNK), nx('switchport\nswitchport mode private-vlan host')), 'Mode')).toBe('unknown');
	});
});

describe('VLANs', () => {
	it('compares access and native VLANs, with 1 as the default', () => {
		expect(said(run(ios('switchport mode access\nswitchport access vlan 10'), nx('switchport\nswitchport access vlan 20')), 'Access VLAN')).toBe('fault');
		expect(said(run(ios(`${TRUNK}\nswitchport trunk native vlan 1`), nx(`switchport\n${TRUNK}`)), 'Native VLAN')).toBe('same');
		expect(said(run(ios(TRUNK, 'vlan dot1q tag native'), nx(`switchport\n${TRUNK}`)), 'Native VLAN tagged')).toBe('fault');
	});

	it('reads allowed VLANs over several lines, and every other form', () => {
		const pair = (x: string, y: string) => row(run(ios(`${TRUNK}\n${x}`), ios2(`${TRUNK}\n${y}`)), 'Allowed VLANs')!;
		expect(pair('switchport trunk allowed vlan 1-10\nswitchport trunk allowed vlan add 20,30', 'switchport trunk allowed vlan 1-10,20,30').result).toBe('same');
		expect(pair('', 'switchport trunk allowed vlan all').result).toBe('same');
		expect(pair('switchport trunk allowed vlan except 5-4094', 'switchport trunk allowed vlan 1-4').result).toBe('same');
		expect(pair('switchport trunk allowed vlan none', 'switchport trunk allowed vlan 5')).toMatchObject({ result: 'fault', a: { text: 'none' } });
		expect(pair('switchport trunk allowed vlan 1-5,9', 'switchport trunk allowed vlan 4-7').message).toContain('1-3,9 only on R1, and 6-7 only on R2');
	});

	it('names an allowed VLAN that one end does not create, only when it creates others', () => {
		const allowed = `${TRUNK}\nswitchport trunk allowed vlan 10,20`;
		expect(row(run(ios(allowed), nx(`switchport\n${allowed}`, 'vlan 1,10')), 'VLANs created')).toMatchObject({ result: 'warning', b: { text: 'no VLAN 20' } });
		expect(row(run(ios(allowed), nx(`switchport\n${allowed}`)), 'VLANs created')).toBeUndefined();
		expect(row(run(ios(TRUNK), nx(`switchport\n${TRUNK}`, 'vlan 1,10')), 'VLANs created')).toBeUndefined();
	});
});

describe('a router to a switch', () => {
	const router = (tag: string) => `hostname R1\nservice timestamps log datetime\ninterface Gi0/0/0\n no ip address\ninterface Gi0/0/0.10\n encapsulation dot1Q ${tag}\n ip address 192.0.2.1 255.255.255.0`;
	const SVI = 'interface Vlan10\n no shutdown\n ip address 192.0.2.2/24';
	const to = (tag: string, port: string) => run(router(tag), nx(`switchport\n${port}`, SVI));
	it('matches the tag of a subinterface with the trunk', () => {
		expect(said(to('10', `${TRUNK}\nswitchport trunk allowed vlan 10`), 'Tag 10')).toBe('same');
		expect(said(to('10', `${TRUNK}\nswitchport trunk allowed vlan 20`), 'Tag 10')).toBe('fault');
		expect(said(to('10', `${TRUNK}\nswitchport trunk native vlan 10`), 'Tag 10')).toBe('fault');
		expect(said(to('10 native', `${TRUNK}\nswitchport trunk native vlan 10`), 'Native VLAN')).toBe('same');
		expect(said(to('10', 'switchport access vlan 10'), 'Tag 10')).toBe('fault');
	});
	it('compares the subinterface with the VLAN interface behind the trunk', () => {
		expect(said(to('10', TRUNK), 'IPv4 address')).toBe('same');
		expect(said(run(ios('no switchport\nip address 192.0.2.1 255.255.255.0'), nx('switchport\nswitchport access vlan 10', SVI)), 'IPv4 address')).toBe('same');
	});
	it('needs a subinterface for a tag at both routed ends', () => {
		expect(said(run(router('10'), router('20').replaceAll('/0.10', '/0.20')), 'Tag 20')).toBe('fault');
	});
});

describe('spanning tree', () => {
	const net = `switchport\n${TRUNK}\nspanning-tree port type network`;
	it('wants Bridge Assurance at both ends', () => {
		expect(said(run(ios(TRUNK), nx(net)), 'Port type')).toBe('fault');
		expect(said(run(ios(`${TRUNK}\nspanning-tree portfast network`), nx(net)), 'Port type')).toBe('same');
		expect(said(run(ios(TRUNK), nx(net, 'no spanning-tree bridge assurance')), 'Port type')).toBe('same');
	});
	it('sees BPDU Guard and an edge port facing a switch', () => {
		const guarded = run(ios(`${TRUNK}\nspanning-tree portfast trunk\nspanning-tree bpduguard enable`), ios2(TRUNK));
		expect([said(guarded, 'BPDU Guard'), said(guarded, 'Port type')]).toEqual(['fault', 'warning']);
		// PortFast without "trunk" does nothing on a trunk.
		expect(said(run(ios(`${TRUNK}\nspanning-tree portfast`), ios2(TRUNK)), 'Port type')).toBe('same');
	});
});

describe('MTU and addresses', () => {
	const l3 = (mtu: string, address = '192.0.2.1 255.255.255.252') => `no switchport\n${mtu}\nip address ${address}`;
	it('takes the MTU from the port, then the system', () => {
		expect(row(run(ios(l3(''), 'system mtu 9216'), nx(l3('mtu 9216', '192.0.2.2/30'))), 'Port MTU')).toMatchObject({ result: 'same', a: { text: '9216' } });
		expect(said(run(ios(l3('')), nx(l3('mtu 9216', '192.0.2.2/30'))), 'Port MTU')).toBe('warning');
		expect(said(run(ios(l3('ip mtu 1400')), nx(l3('', '192.0.2.2/30'))), 'IPv4 MTU')).toBe('warning');
	});
	it.each([
		['192.0.2.2 255.255.255.252', 'same'],
		['192.0.2.1 255.255.255.252', 'fault'],
		['192.0.2.2 255.255.255.0', 'fault'],
		['192.0.2.6 255.255.255.252', 'fault'],
	])('compares 192.0.2.1/30 with %s', (address, expected) => {
		expect(said(run(ios(l3('')), ios2(l3('', address))), 'IPv4 address')).toBe(expected);
	});
	it('compares IPv6 prefixes and says when an end has only link-local', () => {
		const six = (a: string) => `no switchport\n${a}`;
		const pair = (x: string, y: string) => said(run(ios(six(x)), ios2(six(y))), 'IPv6 address');
		expect(pair('ipv6 address 2001:db8::1/64', 'ipv6 address 2001:DB8::2/64')).toBe('same');
		expect(pair('ipv6 address 2001:db8::1/64', 'ipv6 address 2001:db8:1::2/64')).toBe('fault');
		expect(pair('ipv6 enable', 'ipv6 address fe80::1 link-local')).toBe('same');
		expect(pair('ipv6 enable', 'ipv6 address 2001:db8::1/64')).toBe('warning');
		expect(pair('ipv6 enable', 'ip address 192.0.2.1 255.255.255.0')).toBe('warning');
	});
	it('does not take a missing “no shutdown” on a Nexus VLAN interface for up', () => {
		const svi = (n: number, up: string) => `interface Vlan10\n${up} ip address 192.0.2.${n}/24`;
		const both = (up: string) => run(ios(TRUNK, 'interface Vlan10\n ip address 192.0.2.1 255.255.255.0'), nx(`switchport\n${TRUNK}`, svi(2, up)));
		expect(said(both(''), 'State', 'Vlan10')).toBe('unknown');
		expect(said(both(' no shutdown\n'), 'State', 'Vlan10')).toBeUndefined();
	});
});

describe('OSPF', () => {
	const A = 'no switchport\nip address 192.0.2.1 255.255.255.252\nip ospf 1 area 0';
	const B = 'no switchport\nip address 192.0.2.2/30\nip router ospf 1 area 0.0.0.0';
	const pair = (a = '', b = '', restA = 'router ospf 1', restB = 'router ospf 1') => run(ios(`${A}\n${a}`, restA), nx(`${B}\n${b}`, restB));

	it('fits with defaults, and reads network lines', () => {
		expect(results(pair())).toEqual([]);
		const network = run(ios('no switchport\nip address 192.0.2.1 255.255.255.252', 'router ospf 1\n network 192.0.2.0 0.0.0.3 area 0'), nx(B));
		expect(said(network, 'Area')).toBe('same');
	});

	it.each([
		['Hello interval', 'ip ospf hello-interval 5', ''],
		['Dead interval', 'ip ospf dead-interval 60', ''],
		['Network type', 'ip ospf network point-to-point', ''],
		['Authentication', 'ip ospf authentication message-digest\nip ospf message-digest-key 1 md5 X', ''],
		['Authentication', 'ip ospf authentication message-digest\nip ospf message-digest-key 1 md5 X', 'ip ospf authentication message-digest\nip ospf message-digest-key 1 md5 Y'],
		['Authentication', 'ip ospf authentication message-digest\nip ospf message-digest-key 1 md5 X', 'ip ospf authentication message-digest\nip ospf message-digest-key 2 md5 X'],
		['Passive interface', '', 'ip ospf passive-interface'],
		['Priority', 'ip ospf priority 0', 'ip ospf priority 0'],
	])('%s: “%s” with “%s”', (setting, a, b) => {
		expect(said(pair(a, b), setting)).toBe('fault');
	});

	it('derives the dead interval from the Hello interval', () => {
		expect(said(pair('ip ospf hello-interval 5', 'ip ospf hello-interval 5\nip ospf dead-interval 20'), 'Dead interval')).toBe('same');
	});

	it('compares keys of type 7, and leaves other types open', () => {
		const md5 = (key: string) => `ip ospf authentication message-digest\nip ospf message-digest-key 1 md5 ${key}`;
		expect(said(pair(md5('7 0822455D0A16'), md5('7 094F471A1A0A')), 'Authentication')).toBe('same');
		expect(said(pair(md5('7 0822455D0A16'), md5('3 a1b2c3d4')), 'Authentication')).toBe('unknown');
	});

	it('blames the end with the smaller MTU, and takes mtu-ignore only there', () => {
		const at = (a: string, b: string) => row(pair(a, `mtu 9216\n${b}`), 'IP MTU')!;
		expect(at('', '')).toMatchObject({ result: 'fault', message: expect.stringMatching(/^R1 refuses/) });
		expect(at('', 'ip ospf mtu-ignore').result).toBe('fault');
		expect(at('ip ospf mtu-ignore', '').result).toBe('warning');
	});

	it('compares the area’s type and authentication, passive defaults and router IDs', () => {
		const area = (a: string, b: string, port = '') => pair(port, '', `router ospf 1\n${a}`, `router ospf 1\n${b}`);
		expect(said(area(' area 0 authentication message-digest', ' area 0.0.0.0 authentication message-digest'), 'Authentication')).toBe('unknown');
		expect(said(area(' passive-interface default', ''), 'Passive interface')).toBe('fault');
		expect(said(area(' passive-interface default\n no passive-interface GigabitEthernet1/0/1', ''), 'Passive interface')).toBeUndefined();
		expect(said(area(' router-id 192.0.2.9', '  router-id 192.0.2.9'), 'Router ID')).toBe('fault');
		const stub = run(ios(A.replace('area 0', 'area 5'), 'router ospf 1\n area 5 stub no-summary'), nx(B.replace('0.0.0.0', '0.0.0.5'), 'router ospf 1\n  area 5 nssa'));
		expect([said(stub, 'Area'), said(stub, 'Area type')]).toEqual(['same', 'fault']);
	});

	it('notes OSPF at one end only', () => {
		expect(said(run(ios(A), nx('no switchport\nip address 192.0.2.2/30')), 'OSPF')).toBe('warning');
	});

	it('compares OSPFv3', () => {
		const v3 = run(ios('no switchport\nipv6 enable\nospfv3 1 ipv6 area 0\nospfv3 hello-interval 5'), nx('no switchport\nipv6 address 2001:db8::1/64\nipv6 router ospfv3 1 area 0'));
		expect([said(v3, 'Area', 'OSPFv3'), said(v3, 'Hello interval', 'OSPFv3')]).toEqual(['same', 'fault']);
		expect(said(run(ios('no switchport\nipv6 enable\nipv6 ospf 1 area 0'), nx('no switchport\nipv6 address 2001:db8::1/64\nipv6 router ospfv3 1 area 1')), 'Area', 'OSPFv3')).toBe('fault');
	});

	it('keeps to the VRF of the interface', () => {
		const inVrf = (extra: string) => pair('', 'vrf member BLUE', '', `router ospf 1\n  passive-interface default\n  vrf BLUE\n${extra}`);
		expect(said(inVrf('    router-id 192.0.2.7'), 'Passive interface')).toBeUndefined();
		expect(said(inVrf('    passive-interface default'), 'Passive interface')).toBe('fault');
	});
});

describe('BGP', () => {
	const A = 'no switchport\nip address 192.0.2.1 255.255.255.252';
	const B = 'no switchport\nip address 192.0.2.2/30';
	const pair = (a: string, b: string, loops = '') => run(ios(A, `${loops && 'interface Loopback0\n ip address 198.51.100.1 255.255.255.255\n'}router bgp 65001\n${a}`), nx(B, `${loops && 'interface loopback0\n  ip address 198.51.100.2/32\n'}router bgp 65002\n${b}`));
	const NEAR = ' neighbor 192.0.2.2 remote-as 65002';
	const FAR = '  neighbor 192.0.2.1\n    remote-as 65001\n    address-family ipv4 unicast';

	it('fits for a plain eBGP session', () => {
		const r = pair(NEAR, FAR);
		expect(results(r)).toEqual([]);
		expect(sectionsOf(r).map((s) => s.title)).toContain('BGP session 192.0.2.1 to 192.0.2.2');
	});

	it.each([
		['AS number of N1', NEAR.replace('65002', '65003'), FAR],
		['AS number of R1', NEAR, FAR.replace('65001', '65009')],
		['Password', `${NEAR}\n neighbor 192.0.2.2 password SECRET`, FAR],
		['Password', `${NEAR}\n neighbor 192.0.2.2 password SECRET`, FAR.replace('    address', '    password OTHER\n    address')],
		['State', `${NEAR}\n neighbor 192.0.2.2 shutdown`, FAR],
		['TTL and hops', `${NEAR}\n neighbor 192.0.2.2 ttl-security hops 1`, FAR],
		['Neighbor', NEAR, ''],
		['Neighbor', '', FAR],
	])('%s', (setting, a, b) => {
		const r = pair(a, b);
		expect(said(r, setting, 'BGP')).toBe('fault');
		expect(JSON.stringify(r)).not.toMatch(/SECRET|OTHER/);
	});

	it('sees a neighbor line for the free address of a /30, and an address family at one end', () => {
		const wrong = run(ios('no switchport\nip address 192.0.2.1 255.255.255.248', 'router bgp 65001\n neighbor 192.0.2.3 remote-as 65002'), nx('no switchport\nip address 192.0.2.2/29'));
		expect(said(wrong, 'Neighbor')).toBeUndefined();
		expect(said(run(ios('no switchport\nip address 192.0.2.1 255.255.255.252', 'router bgp 65001\n neighbor 192.0.2.3 remote-as 65002'), nx(B)), 'Neighbor')).toBe('fault');
		expect(said(pair(NEAR, FAR.replace(/\n.*address-family.*/, '')), 'Address family ipv4')).toBe('warning');
	});

	it('reads peer groups, templates and AS numbers with a dot', () => {
		const group = ' neighbor EDGE peer-group\n neighbor EDGE remote-as 1.10\n neighbor 192.0.2.2 peer-group EDGE';
		const template = '  template peer CORE\n    remote-as 65001\n    address-family ipv4 unicast\n  neighbor 192.0.2.1\n    inherit peer CORE';
		const r = run(ios(A, `router bgp 65001\n${group}`), nx(B, `router bgp 65546\n${template}`));
		expect(results(r)).toEqual([]);
		// A template that was not pasted leaves what it may set open.
		expect(said(pair(NEAR, '  neighbor 192.0.2.1\n    inherit peer GONE'), 'AS number of R1')).toBe('unknown');
	});

	it('reads local-as and a confederation', () => {
		expect(results(pair(NEAR.replace('65002', '64512'), FAR.replace('    address', '    local-as 64512\n    address')))).toEqual([]);
		const conf = run(ios(A, 'router bgp 65001\n bgp confederation identifier 100\n neighbor 192.0.2.2 remote-as 65002'), nx(B, `router bgp 65002\n${FAR.replace('65001', '100')}`));
		expect(results(conf)).toEqual([]);
	});

	it('checks the source address and the hops of a session between loopbacks', () => {
		const a = (more: string) => ` neighbor 198.51.100.2 remote-as 65002\n${more}`;
		const b = (more: string) => `  neighbor 198.51.100.1\n    remote-as 65001\n${more}    address-family ipv4 unicast`;
		const srcA = ' neighbor 198.51.100.2 update-source Loopback0\n';
		const srcB = '    update-source loopback0\n';
		const hopA = ' neighbor 198.51.100.2 ebgp-multihop 2';
		const hopB = '    ebgp-multihop 2\n';
		expect(results(pair(a(srcA + hopA), b(srcB + hopB), 'yes'))).toEqual([]);
		expect(said(pair(a(srcA), b(srcB + hopB), 'yes'), 'TTL and hops')).toBe('fault');
		expect(said(pair(a(hopA), b(srcB + hopB), 'yes'), 'Source address')).toBe('warning');
		expect(said(pair(a(hopA), b(hopB), 'yes'), 'Source address')).toBe('unknown');
		expect(said(pair(a(`${hopA}\n neighbor 198.51.100.2 update-source GigabitEthernet1/0/1`), b('    update-source Ethernet1/1\n' + hopB), 'yes'), 'Source address')).toBe('fault');
	});

	it('compares a session over IPv6, and one answered by a listen range', () => {
		const six = run(
			ios('no switchport\nipv6 address 2001:DB8::1/64', 'router bgp 65001\n neighbor 2001:DB8::2 remote-as 65002\n address-family ipv6\n  neighbor 2001:DB8::2 activate'),
			nx('no switchport\nipv6 address 2001:db8::2/64', 'router bgp 65002\n  neighbor 2001:db8::1\n    remote-as 65001\n    address-family ipv6 unicast'),
		);
		expect(results(six)).toEqual([]);
		const listen = run(ios(A, 'router bgp 65001\n bgp listen range 192.0.2.0/30 peer-group LEAVES\n neighbor LEAVES peer-group\n neighbor LEAVES remote-as 65002'), nx(B, `router bgp 65002\n${FAR}`));
		expect(results(listen)).toEqual([]);
	});
});

describe('secrets', () => {
	it('compares and never shows them', () => {
		expect(sameSecret('7 0822455D0A16', 'cisco')).toBe(true);
		expect(sameSecret('0 cisco', 'Cisco')).toBe(false);
		expect(sameSecret('3 abcd', 'cisco')).toBeNull();
		expect(masked('ip ospf authentication-key 7 0822455D0A16')).toBe('ip ospf authentication-key 7 …');
	});
	it('masks them in the lines no row is about', () => {
		const r = run(ios(`${TRUNK}\nstorm-control broadcast level 5\nmka pre-shared-key key 7 ABCDEF`), ios2(TRUNK));
		expect(r.comparison!.unread.a.map((u) => u.text)).toEqual(['storm-control broadcast level 5', 'mka pre-shared-key …']);
	});
});

// Random links: the answer must not depend on which end is pasted first, and the VLANs that pass
// must be the ones both ends' lists hold.
describe('random links', () => {
	let seed = 7;
	const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
	const pick = <T>(items: T[]): T => items[next(items.length)];
	const maybe = (line: string) => (next(3) ? '' : `${line}\n`);
	const list = () => Array.from({ length: 1 + next(4) }, () => { const v = 1 + next(12); return next(2) ? `${v}` : `${v}-${v + next(6)}`; }).join(',');
	const port = (nxos: boolean, n: number) =>
		next(2)
			? `${nxos ? 'switchport\n' : ''}switchport mode ${pick(nxos ? ['trunk', 'access'] : ['trunk', 'access', 'dynamic auto', 'dynamic desirable'])}\n${maybe(`switchport trunk native vlan ${1 + next(3)}`)}${maybe(`switchport access vlan ${1 + next(3)}`)}${maybe(`switchport trunk allowed vlan ${list()}`)}${maybe('spanning-tree bpduguard enable')}${maybe('mtu 9000')}${maybe(`channel-group 1 mode ${pick(['on', 'active', 'passive'])}`)}`
			: `no switchport\nip address 192.0.2.${n}${nxos ? '/30' : ' 255.255.255.252'}\n${maybe(nxos ? 'ip router ospf 1 area 0' : 'ip ospf 1 area 0')}${maybe('ip ospf hello-interval 5')}${maybe('ip ospf network point-to-point')}${maybe('mtu 9000')}`;
	const bgp = (nxos: boolean, far: number, as: number) => (next(2) ? '' : nxos ? `router bgp ${as}\n  neighbor 192.0.2.${far}\n    remote-as ${65001 + next(2)}` : `router bgp ${as}\n neighbor 192.0.2.${far} remote-as ${65001 + next(2)}`);
	const make = (n: number) => { const nxos = !next(2); return (nxos ? nx : ios)(port(nxos, n), bgp(nxos, 3 - n, 65001 + next(2))).replace(/hostname \w+/, `hostname D${n}`); };

	it('are read the same from either end', () => {
		for (let i = 0; i < 1500; i++) {
			const [a, b] = [make(1), make(2)];
			const [there, back] = [run(a, b), run(b, a)];
			const key = (r: Compared, swap: boolean) => sectionsOf(r).flatMap((s) => s.rows).map((x) => [x.setting, x.result, swap ? x.b.text : x.a.text, swap ? x.a.text : x.b.text].join('; ')).sort();
			expect(key(back, true), `${a}\n---\n${b}`).toEqual(key(there, false));
		}
	});
	it('fit when both ends are the same', () => {
		expect(problemsText(sectionsOf(run(ios(TRUNK), ios2(TRUNK))), 'R1', 'R2')).toBe(`R1 to R2: ${NO_MISMATCH}`);
		expect(count(sectionsOf(run(ios(TRUNK), ios2(TRUNK))), 'same')).toBeGreaterThan(3);
	});
});
