import { describe, expect, it } from 'vitest';
import { type Kind, audit, interfaceName, vlanList } from '../src/lib/config/references';
import { detectPlatform } from '../src/lib/platform';
import { parseTree, walk } from '../src/lib/config/tree';

const findings = (text: string, platform: 'ios' | 'nxos' | 'auto' = 'auto') => audit(text, platform).findings.map((f) => `${f.line} ${f.type} ${f.kind} ${f.name}`);
const uses = (text: string, kind: Kind, name: string) => audit(text).objects.find((o) => o.kind === kind && o.name === name)?.uses.map((u) => u.line);

describe('reading the configuration', () => {
	it('builds a tree from indentation, skipping comments and the prompt', () => {
		const tree = parseTree(`router1# show running-config
!
interface Vlan10
  description Users
  ip address 192.0.2.1/24
router bgp 65000
 neighbor 192.0.2.2
  remote-as 65001
  address-family ipv4 unicast
   route-map IN in
router1#`);
		expect(tree.map((n) => n.text)).toEqual(['interface Vlan10', 'router bgp 65000']);
		const lines = [...walk(tree)];
		const rm = lines.find((n) => n.text === 'route-map IN in')!;
		expect([rm.line, rm.parent?.text, rm.parent?.parent?.text]).toEqual([10, 'address-family ipv4 unicast', 'neighbor 192.0.2.2']);
	});

	it('normalizes interface names, VLAN lists and the platform', () => {
		expect(['Lo0', 'loopback0', 'Loopback 0'].map(interfaceName)).toEqual(['loopback0', 'loopback0', 'loopback0']);
		expect(['Po10', 'port-channel10', 'Gi1/0/1', 'Eth1/1', 'Ethernet1/1', 'Vlan100', 'mgmt0'].map(interfaceName)).toEqual([
			'port-channel10',
			'port-channel10',
			'gigabitethernet1/0/1',
			'ethernet1/1',
			'ethernet1/1',
			'vlan100',
			'mgmt0',
		]);
		expect(vlanList('1,10-12,30')).toEqual(['1', '10', '11', '12', '30']);
		expect(vlanList('all')).toBeNull();
		expect(detectPlatform('feature bgp\nvrf context red')).toBe('nxos');
		expect(detectPlatform('vrf definition red\n address-family ipv4')).toBe('ios');
	});
});

const IOS = `hostname edge1
vrf definition CUST
 address-family ipv4
ip access-list extended MGMT
 permit tcp 192.0.2.0 0.0.0.255 any eq 22
ip access-list standard SNMP
 permit 192.0.2.10
access-list 10 permit 198.51.100.0 0.0.0.255
ipv6 access-list MGMT6
 permit ipv6 2001:db8::/32 any
object-group network SERVERS
 host 192.0.2.20
ip access-list extended WEB
 permit tcp any object-group SERVERS eq 443
ip prefix-list CUSTOMERS seq 5 permit 198.51.100.0/24
ipv6 prefix-list CUSTOMERS6 seq 5 permit 2001:db8:100::/48
ip as-path access-list 1 permit ^65010_
ip community-list standard BLACKHOLE permit 65000:666
route-map FROM-CUST permit 10
 match ip address prefix-list CUSTOMERS
 match as-path 1
route-map FROM-CUST permit 20
 match community BLACKHOLE
route-map FROM-CUST6 permit 10
 match ipv6 address prefix-list CUSTOMERS6
route-map PBR permit 10
 match ip address WEB
 set ip next-hop 192.0.2.254
class-map match-any CM-WEB
 match access-group name WEB
policy-map PM-EDGE
 class CM-WEB
  police 1000000
 class class-default
key chain OSPF-KEYS
 key 1
track 1 ip sla 5 reachability
ip sla 5
 icmp-echo 192.0.2.254
ip sla schedule 5 life forever start-time now
interface Loopback0
 ip address 192.0.2.1 255.255.255.255
interface GigabitEthernet0/0/0
 vrf forwarding CUST
 ip access-group WEB in
 ipv6 traffic-filter MGMT6 in
 ip policy route-map PBR
 service-policy output PM-EDGE
 ip ospf authentication key-chain OSPF-KEYS
 standby 1 track 1 decrement 20
router bgp 65000
 neighbor CUSTOMER peer-group
 neighbor 198.51.100.1 peer-group CUSTOMER
 neighbor 198.51.100.1 update-source Loopback0
 address-family ipv4
  neighbor CUSTOMER route-map FROM-CUST in
 address-family ipv6
  neighbor 2001:db8::1 route-map FROM-CUST6 in
line vty 0 4
 access-class MGMT in
snmp-server community notpublic RO SNMP
ntp access-group peer 10
`;

describe('an IOS-XE configuration where everything links up', () => {
	it('has no findings', () => {
		expect(findings(IOS)).toEqual([]);
	});

	it('finds where each object is used', () => {
		expect(uses(IOS, 'acl4', 'WEB')).toEqual([27, 30, 45]);
		expect(uses(IOS, 'acl4', 'MGMT')).toEqual([60]);
		expect(uses(IOS, 'acl4', 'SNMP')).toEqual([61]);
		expect(uses(IOS, 'acl4', '10')).toEqual([62]);
		expect(uses(IOS, 'acl6', 'MGMT6')).toEqual([46]);
		expect(uses(IOS, 'object-group', 'SERVERS')).toEqual([14]);
		expect(uses(IOS, 'as-path', '1')).toEqual([21]);
		expect(uses(IOS, 'community-list', 'BLACKHOLE')).toEqual([23]);
		expect(uses(IOS, 'route-map', 'FROM-CUST')).toEqual([56]);
		expect(uses(IOS, 'route-map', 'FROM-CUST6')).toEqual([58]);
		expect(uses(IOS, 'route-map', 'PBR')).toEqual([47]);
		expect(uses(IOS, 'prefix6', 'CUSTOMERS6')).toEqual([25]);
		expect(uses(IOS, 'class-map', 'CM-WEB')).toEqual([32]);
		expect(uses(IOS, 'policy-map', 'PM-EDGE')).toEqual([48]);
		expect(uses(IOS, 'key-chain', 'OSPF-KEYS')).toEqual([49]);
		expect(uses(IOS, 'track', '1')).toEqual([50]);
		expect(uses(IOS, 'ip-sla', '5')).toEqual([37, 40]);
		expect(uses(IOS, 'vrf', 'CUST')).toEqual([44]);
		expect(uses(IOS, 'peer-group', 'CUSTOMER')).toEqual([53]);
		expect(uses(IOS, 'interface', 'loopback0')).toEqual([54]);
	});
});

describe('findings', () => {
	it('reports objects that are referred to but not defined', () => {
		expect(
			findings(`interface Gi1
 ip access-group NOPE in
 service-policy input NO-POLICY
route-map RM permit 10
 match ip address prefix-list NO-LIST
router bgp 65000
 neighbor 192.0.2.1 route-map MISSING-RM out
 neighbor 192.0.2.1 update-source Loopback9`),
		).toEqual(['2 missing acl4 NOPE', '3 missing policy-map NO-POLICY', '4 unused route-map RM', '5 missing prefix4 NO-LIST', '7 missing route-map MISSING-RM', '8 missing interface Loopback9']);
	});

	it('reads the names after the process, the number or the map on a line that also defines one', () => {
		expect(
			findings(`router ospf 10 vrf NO-VRF
 network 192.0.2.0 0.0.0.255 area 0
track 1 interface Loopback77 line-protocol
event manager applet A
 event track 1 state down
crypto keyring KR vrf NO-FVRF
crypto map CM local-address Loopback78`),
		).toEqual(expect.arrayContaining(['1 missing vrf NO-VRF', '3 missing interface Loopback77', '6 missing vrf NO-FVRF', '7 missing interface Loopback78']));
		expect(findings('vrf definition RED\nrouter ospf 10 vrf RED\n network 192.0.2.0 0.0.0.255 area 0')).toEqual([]);
	});

	it('tells a name that differs only in case', () => {
		const a = audit('ip access-list extended MGMT-ACL\n permit ip any any\ninterface Gi1\n ip access-group Mgmt-ACL in');
		expect(a.findings.map((f) => [f.type, f.name])).toEqual([['case', 'Mgmt-ACL']]);
		expect(a.findings[0].message).toBe('IPv4 ACL Mgmt-ACL is not defined, but MGMT-ACL is (line 1). Names are case-sensitive.');
	});

	it('tells a name that exists as another kind of list', () => {
		const a = audit('ip prefix-list CUSTOMERS permit 198.51.100.0/24\nroute-map RM permit 10\n match ip address CUSTOMERS\ninterface Gi1\n ip access-group V6ONLY in\nipv6 access-list V6ONLY\n permit ipv6 any any');
		// RM is unused; CUSTOMERS and V6ONLY count as used by the lines that name them.
		expect(a.findings.map((f) => `${f.type} ${f.name}`)).toEqual(['unused RM', 'wrong-kind CUSTOMERS', 'wrong-kind V6ONLY']);
		expect(a.findings[1].message).toBe('This line needs an IPv4 ACL, but CUSTOMERS is an IPv4 prefix-list (line 1).');
	});

	it('reports what nothing uses, but not interfaces, VLANs or built-in VRFs', () => {
		expect(
			findings(
				`feature bgp
vrf context management
vrf context SPARE
vlan 10,20
ip access-list OLD
  10 permit ip any any
interface Ethernet1/1
interface loopback5
route-map UNUSED permit 10`,
				'nxos',
			),
		).toEqual(['3 unused vrf SPARE', '5 unused acl4 OLD', '9 unused route-map UNUSED']);
	});

	it('treats a VLAN missing from a trunk as a warning, and channel-group as creating its port-channel', () => {
		const a = audit(`feature lacp
vlan 10
interface Ethernet1/1
  switchport trunk allowed vlan 10,20
  channel-group 5 mode active`);
		expect(a.findings.map((f) => `${f.level} ${f.type} ${f.kind} ${f.name}`)).toEqual(['warning missing vlan 20']);
	});

	it('does not mistake look-alike lines for references', () => {
		expect(findings('vdc sw1 id 1\n  limit-resource vrf minimum 2 maximum 4096\nfeature bgp')).toEqual([]);
	});
});

const NXOS = `feature bgp
feature nv overlay
vlan 10
  vn-segment 30010
vlan 20
  vn-segment 30020
vlan 3000
  vn-segment 50000
vrf context TENANT
  vni 50000
interface Vlan3000
  vrf member TENANT
interface nve1
  source-interface loopback1
  member vni 30010
  member vni 30020
  member vni 50000 associate-vrf
interface loopback1
  ip address 192.0.2.11/32
evpn
  vni 30010 l2
  vni 30020 l2
`;

describe('VXLAN EVPN on NX-OS', () => {
	it('accepts a consistent fabric', () => {
		expect(findings(NXOS)).toEqual([]);
		expect(uses(NXOS, 'vni', '50000')).toEqual([10, 17]);
	});

	it('finds VNIs that do not line up', () => {
		const broken = NXOS.replace('  member vni 30020\n', '')
			.replace('member vni 50000 associate-vrf', 'member vni 50000')
			.replace('  vni 30020 l2\n', '  vni 30020 l2\n  vni 30099 l2\n')
			.replace('vlan 20\n  vn-segment 30020', 'vlan 20\n  vn-segment 30020\nvlan 21\n  vn-segment 30020');
		expect(audit(broken).findings.map((f) => `${f.level} ${f.name} ${f.message.split(/[,.;]/)[0]}`)).toEqual([
			'warning 30020 VLAN 20 maps to VNI 30020',
			'bad 30020 VNI 30020 is mapped to VLANs 20 and 21',
			'bad 50000 VNI 50000 is a VRF\'s L3 VNI',
			'bad 30099 No VLAN is mapped to VNI 30099 with vn-segment',
		]);
	});

	it('lists every VLAN mapped to one VNI', () => {
		const three = NXOS.replace('vlan 20\n  vn-segment 30020', 'vlan 20\n  vn-segment 30020\nvlan 21\n  vn-segment 30020\nvlan 22\n  vn-segment 30020');
		expect(audit(three).findings.filter((f) => f.level === 'bad').map((f) => f.message)).toEqual([
			'VNI 30020 is mapped to VLANs 20, 21 and 22; a VNI maps to one VLAN.',
		]);
	});

	it('needs a VLAN and an SVI for the L3 VNI', () => {
		const noVlan = NXOS.replace('vlan 3000\n  vn-segment 50000\n', '').replace('interface Vlan3000\n  vrf member TENANT\n', '');
		expect(audit(noVlan).findings.map((f) => f.message)).toEqual([
			"The VRF's L3 VNI 50000 needs a VLAN mapped to it with vn-segment.",
			'No VLAN is mapped to VNI 50000 with vn-segment.',
		]);
		const noSvi = NXOS.replace('interface Vlan3000\n  vrf member TENANT\n', '');
		expect(audit(noSvi).findings.map((f) => f.message)).toEqual(['VLAN 3000 carries the L3 VNI 50000, but there is no interface Vlan3000.']);
	});
});

// Random configurations built from objects and the lines that use them. Some references are then
// broken on purpose (the definition removed, the name's case changed, or the name moved to another
// kind of list); the findings must name exactly those, and nothing else.
describe('random cross-check', () => {
	let seed = 31;
	const rand = (n: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return seed % n;
	};
	type Pair = { kind: Kind; def: (n: string) => string; use: (n: string) => string };
	const PAIRS: Pair[] = [
		{ kind: 'acl4', def: (n) => `ip access-list extended ${n}\n permit ip any any`, use: (n) => `interface Gi${rand(9)}/0/${rand(48)}\n ip access-group ${n} in` },
		{ kind: 'acl6', def: (n) => `ipv6 access-list ${n}\n permit ipv6 any any`, use: (n) => `interface Gi${rand(9)}/1/${rand(48)}\n ipv6 traffic-filter ${n} in` },
		{ kind: 'prefix4', def: (n) => `ip prefix-list ${n} seq 5 permit 10.0.0.0/8`, use: (n) => `route-map RM-${n} permit 10\n match ip address prefix-list ${n}` },
		{ kind: 'route-map', def: (n) => `route-map ${n} permit 10`, use: (n) => `router bgp 65000\n neighbor 192.0.2.${rand(200) + 1} route-map ${n} in` },
		{ kind: 'policy-map', def: (n) => `policy-map ${n}\n class class-default`, use: (n) => `interface Gi${rand(9)}/2/${rand(48)}\n service-policy output ${n}` },
		{ kind: 'class-map', def: (n) => `class-map match-any ${n}\n match dscp ef`, use: (n) => `policy-map PM-${n}\n class ${n}` },
		{ kind: 'community-list', def: (n) => `ip community-list standard ${n} permit 65000:1`, use: (n) => `route-map RC-${n} permit 10\n match community ${n}` },
	];

	it('finds exactly the references that were broken', () => {
		for (let round = 0; round < 200; round++) {
			const blocks: string[] = [];
			const expected = new Set<string>();
			const supporting = new Set<string>();
			for (let i = 0; i < 2 + rand(6); i++) {
				const pair = PAIRS[rand(PAIRS.length)];
				const name = `OBJ${round}X${i}`;
				const mode = rand(5);
				// 0: missing, 1: case, 2: wrong kind (only for ACLs and prefix-lists), else intact.
				if (mode === 0) expected.add(`missing ${name}`);
				else if (mode === 1) {
					blocks.push(pair.def(name));
					expected.add(`case ${name.toLowerCase()}`);
				} else if (mode === 2 && pair.kind === 'acl4') {
					blocks.push(PAIRS[2].def(name));
					expected.add(`wrong-kind ${name}`);
				} else blocks.push(pair.def(name));
				const used = mode === 1 ? name.toLowerCase() : name;
				blocks.push(pair.use(used));
				// The lines that use an object may define others (RM-, PM-, RC-); those are unused.
				const helper = /^(route-map|policy-map) (RM-|PM-|RC-)\S+/.exec(pair.use(used));
				if (helper) supporting.add(helper[0].split(' ')[1]);
				if (mode === 2 && pair.kind !== 'acl4') blocks.pop(), blocks.pop(), blocks.push(pair.def(name), pair.use(name));
			}
			const result = audit(blocks.join('\n'), 'ios');
			const got = new Set(result.findings.filter((f) => f.type !== 'unused').map((f) => `${f.type} ${f.name}`));
			expect([...got].sort()).toEqual([...expected].sort());
			// Every unused finding is a helper or the prefix-list a wrong-kind case left unused.
			for (const f of result.findings.filter((x) => x.type === 'unused')) {
				expect(supporting.has(f.name) || expected.has(`wrong-kind ${f.name}`)).toBe(true);
			}
		}
	});
});

describe('the samples', () => {
	it('show the findings their comments describe', async () => {
		const { COMPLEX_AUDIT, SIMPLE_AUDIT } = await import('../src/lib/config/examples');
		const { handle } = await import('../src/lib/config/report');
		const run = (text: string) => {
			const r = handle({ text, platform: 'auto' });
			if (r.kind !== 'audited') throw new Error(r.message);
			return [r.audit.platform, r.audit.findings.map((f) => `${f.line} ${f.level} ${f.type} ${f.name}`)];
		};
		expect(run(SIMPLE_AUDIT)).toEqual([
			'ios',
			['12 note unused OLD-VENDOR', '22 bad wrong-kind DEFAULT-ONLY', '42 bad case Guest-In', '51 bad missing Loopback1', '52 bad missing SNMP-ACL'],
		]);
		expect(run(COMPLEX_AUDIT)).toEqual([
			'nxos',
			[
				'18 warning vxlan 30030',
				'18 warning vxlan 30030',
				'21 bad vxlan 30020',
				'33 note unused RM-NO-HOSTS-V6',
				'51 bad case Tenant',
				'67 bad vxlan 50000',
				'72 warning missing 50',
				'98 bad missing SPINE',
				'119 bad vxlan 30099',
			],
		]);
	});
});
