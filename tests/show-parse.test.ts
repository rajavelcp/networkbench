import { describe, expect, it } from 'vitest';
import { type ShowTable, ageSeconds, readShow, sameCommand, textLines } from '../src/lib/show/parse';

// A table as "name: label value, ..." lines.
const lines = (table: ShowTable) => [...table.items.values()].map((item) => `${item.name}: ${item.fields.map(([label, value]) => `${label} ${value}`).join(', ')}`);
const only = (text: string) => {
	const { tables } = readShow(text);
	expect(tables).toHaveLength(1);
	return tables[0];
};
const unread = (text: string) => {
	const { read } = readShow(text);
	return textLines(text).filter((_, i) => !read.has(i + 1));
};

const IOS_CODES = `Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP
       + - replicated route, % - next hop override, p - overrides from PfR
`;

describe('IOS show ip route', () => {
	it('reads each form of a route line, without its age', () => {
		const table = only(`${IOS_CODES}
Gateway of last resort is 192.0.2.5 to network 0.0.0.0

S*    0.0.0.0/0 [1/0] via 192.0.2.5
      10.0.0.0/8 is variably subnetted, 6 subnets, 3 masks
C        10.3.3.0/24 is directly connected, GigabitEthernet1/0/23
D        10.4.0.0/16 is a summary, 2d03h, Null0
O IA     10.5.0.0/16 [110/20] via 10.3.3.9, 2d03h, Vlan20
                     [110/20] via 10.3.3.8, 1w2d, Vlan10
B        10.6.0.0/16 [200/0] via 10.0.0.2 (A), 00:04:47
O E2     10.7.0.0/16
           [110/20] via 10.3.3.9, 2d03h, Vlan20
S   %    10.8.0.0/16 [1/0] via 10.3.3.7
      172.16.0.0/24 is subnetted, 1 subnets
S        172.16.1.0 [1/0] via 192.0.2.5`);
		expect(table).toMatchObject({ kind: 'route4', scope: '', format: 'ios' });
		expect(lines(table)).toEqual([
			'0.0.0.0/0: Source S*, Distance/metric 1/0, Next hop 192.0.2.5',
			'10.3.3.0/24: Source C, Next hop connected, GigabitEthernet1/0/23',
			'10.4.0.0/16: Source D, Next hop summary, Null0',
			'10.5.0.0/16: Source O IA, Distance/metric 110/20, Next hop 10.3.3.8, Vlan10; 10.3.3.9, Vlan20',
			'10.6.0.0/16: Source B, Distance/metric 200/0, Next hop 10.0.0.2 (A)',
			'10.7.0.0/16: Source O E2, Distance/metric 110/20, Next hop 10.3.3.9, Vlan20',
			'10.8.0.0/16: Source S %, Distance/metric 1/0, Next hop 10.3.3.7',
			'172.16.1.0/24: Source S, Distance/metric 1/0, Next hop 192.0.2.5',
		]);
	});

	it('leaves the default gateway and any line it cannot read for the text comparison', () => {
		const text = `${IOS_CODES}
Gateway of last resort is not set

R        10.1.0.0/16 is possibly down, routing via 10.2.2.2, Vlan10
C        10.3.3.0/24 is directly connected, Vlan10`;
		expect(unread(text)).toEqual(['Gateway of last resort is not set', 'R        10.1.0.0/16 is possibly down, routing via 10.2.2.2, Vlan10']);
	});

	it('keeps VRFs apart, and goes back to the global table', () => {
		const { tables } = readShow(`Routing Table: BLUE
${IOS_CODES}
C        10.1.0.0/24 is directly connected, Vlan10
${IOS_CODES}
C        10.2.0.0/24 is directly connected, Vlan20`);
		expect(tables.map((table) => [table.scope, [...table.items.keys()]])).toEqual([
			['VRF BLUE', ['10.1.0.0/24']],
			['', ['10.2.0.0/24']],
		]);
	});

	it('reads route lines cut from their table, such as a filtered output', () => {
		expect(lines(only('O        10.1.0.0/24 [110/2] via 10.0.0.1, 00:00:12, Vlan10'))).toEqual(['10.1.0.0/24: Source O, Distance/metric 110/2, Next hop 10.0.0.1, Vlan10']);
	});

	it('reads IPv6 routes, one address however it is written', () => {
		const table = only(`IPv6 Routing Table - default - 3 entries
Codes: C - Connected, L - Local, S - Static, U - Per-user Static route
       O - OSPF Intra, OI - OSPF Inter, OE1 - OSPF ext 1, OE2 - OSPF ext 2
C   2001:DB8:1::/64 [0/0]
     via GigabitEthernet0/0, directly connected
OE2 2001:DB8:0005::/48 [110/20]
     via FE80::2, GigabitEthernet0/0
     via FE80::1, GigabitEthernet0/0
S   ::/0 [1/0]
     via 2001:DB8:1::9`);
		expect(table.kind).toBe('route6');
		expect(lines(table)).toEqual([
			'2001:db8:1::/64: Source C, Distance/metric 0/0, Next hop GigabitEthernet0/0, directly connected',
			'2001:db8:5::/48: Source OE2, Distance/metric 110/20, Next hop FE80::1, GigabitEthernet0/0; FE80::2, GigabitEthernet0/0',
			'::/0: Source S, Distance/metric 1/0, Next hop 2001:DB8:1::9',
		]);
	});
});

describe('NX-OS show ip route', () => {
	it('reads the prefix and its next hops', () => {
		const text = `IP Route Table for VRF "tenant-a"
'*' denotes best ucast next-hop
'**' denotes best mcast next-hop
'[x/y]' denotes [preference/metric]
'%<string>' in via output denotes VRF <string>

172.16.120.55/32, ubest/mbest: 1/0
    *via 172.16.0.5%default, [200/2], 00:16:01, bgp-65000, internal, tag 65000
10.1.0.0/24, ubest/mbest: 1/0, attached
    *via 10.1.0.1, Vlan10, [0/0], 5w2d, direct
10.2.0.0/16, ubest/mbest: 2/0
    *via 10.1.0.3, Vlan10, [110/41], 1d02h, ospf-1, intra
    *via 10.1.0.2, Vlan10, [110/41], 1d02h, ospf-1, intra`;
		const table = only(text);
		expect(table).toMatchObject({ kind: 'route4', scope: 'VRF tenant-a', format: 'nxos' });
		expect(lines(table)).toEqual([
			'172.16.120.55/32: Source bgp-65000, internal, tag 65000, Distance/metric 200/2, Next hop 172.16.0.5%default',
			'10.1.0.0/24: Source direct, Distance/metric 0/0, Next hop 10.1.0.1, Vlan10',
			'10.2.0.0/16: Source ospf-1, intra, Distance/metric 110/41, Next hop 10.1.0.2, Vlan10; 10.1.0.3, Vlan10',
		]);
		expect(unread(text)).toEqual([]);
	});
});

const BGP_HEAD = 'Neighbor        V           AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd';

describe('BGP summary', () => {
	it('tells a state from a number of prefixes, and joins rows broken after a long address', () => {
		const text = `R1#show ip bgp summary
BGP router identifier 10.0.0.1, local AS number 65001
BGP table version is 23, main routing table version 23
5 network entries using 1240 bytes of memory

${BGP_HEAD}
10.0.0.2        4        65002     100     101        5    0    0 8w0d          120
10.0.0.3        4        65003       0       0        1    0    0 never    Idle (Admin)
*192.168.3.2    4 64502       2       2        0    0    0 00:00:37        0
* Dynamically created based on a listen range command
2001:DB8:100:200::2
                4        65004     100     101        5    0    0 1d02h           7`;
		const table = only(text);
		expect(table).toMatchObject({ kind: 'bgp', scope: 'IPv4 Unicast', device: 'R1' });
		expect(lines(table)).toEqual([
			'10.0.0.2: State Established, AS 65002, Prefixes received 120',
			'10.0.0.3: State Idle (Admin), AS 65003',
			'192.168.3.2: State Established, AS 64502, Prefixes received 0',
			'2001:db8:100:200::2: State Established, AS 65004, Prefixes received 7',
		]);
		expect(unread(text)).toEqual(['BGP router identifier 10.0.0.1, local AS number 65001', '* Dynamically created based on a listen range command']);
	});

	it('takes the address family and VRF from NX-OS, IOS or the command', () => {
		const row = '10.0.0.2        4 65002     100     101        5    0    0 8w0d     120';
		expect(only(`BGP summary information for VRF tenant-a, address family IPv4 Unicast\n${BGP_HEAD}\n${row}`)).toMatchObject({ scope: 'IPv4 Unicast, VRF tenant-a', format: 'nxos' });
		expect(only(`BGP summary information for VRF default, address family L2VPN EVPN\n${BGP_HEAD}\n${row}`)).toMatchObject({ scope: 'L2VPN EVPN', format: 'nxos' });
		expect(only(`For address family: VPNv4 Unicast\n${BGP_HEAD}\n${row}`).scope).toBe('VPNv4 Unicast');
		expect(only(`R1#sh bgp vpnv4 unicast all summary\n${BGP_HEAD}\n${row}`).scope).toBe('VPNv4 Unicast');
		expect(only(`${BGP_HEAD}\n${row}`).scope).toBeNull();
	});
});

describe('OSPF neighbors', () => {
	it('reads IOS and point-to-point states', () => {
		const table = only(`Neighbor ID     Pri   State           Dead Time   Address         Interface
192.168.45.1      1   FULL/DR         00:00:36    10.0.0.1        Ethernet0
10.255.0.3        0   EXSTART/  -     00:00:33    10.0.13.3       GigabitEthernet0/1`);
		expect(lines(table)).toEqual(['192.168.45.1 on Ethernet0: State FULL/DR, Priority 1, Address 10.0.0.1', '10.255.0.3 on GigabitEthernet0/1: State EXSTART, Priority 0, Address 10.0.13.3']);
		expect([...table.items.values()].map((item) => [item.up, item.uptime])).toEqual([
			[true, undefined],
			[false, undefined],
		]);
	});

	it('reads NX-OS with its process, and a process without neighbors', () => {
		const { tables } = readShow(` OSPF Process ID UNDERLAY VRF default
 Total number of neighbors: 1
 Neighbor ID     Pri State            Up Time  Address         Interface
 10.1.1.53         1 FULL/ -          06:18:32 10.1.1.53       Eth1/41
 OSPF Process ID 2 VRF blue
 Total number of neighbors: 0`);
		expect(tables.map((table) => [table.scope, lines(table)])).toEqual([
			['process UNDERLAY', ['10.1.1.53 on Eth1/41: State FULL, Priority 1, Address 10.1.1.53']],
			['process 2, VRF blue', []],
		]);
		expect([...tables[0].items.values()][0].uptime).toEqual({ seconds: 22_712, text: '06:18:32' });
	});

	it('reads OSPFv3', () => {
		const table = only(`Neighbor ID     Pri   State           Dead Time   Interface ID    Interface
10.0.0.2          1   FULL/BDR        00:00:31    7               GigabitEthernet0/0`);
		expect(table.kind).toBe('ospf3');
		expect(lines(table)).toEqual(['10.0.0.2 on GigabitEthernet0/0: State FULL/BDR, Priority 1']);
	});
});

describe('interfaces', () => {
	it('reads show interfaces status, with a status word in the name', () => {
		const table = only(`Port      Name               Status       Vlan       Duplex  Speed Type
Gi1/0/1                      connected    1          a-full a-1000 10/100/1000BaseTX
Gi1/0/2   not connected 2    notconnect   20           auto   auto 10/100/1000BaseTX
Gi1/0/3   Printer            err-disabled 30           auto   auto
Te1/1/1   To core            connected    trunk        full    10G SFP-10GBase-SR`);
		expect(lines(table)).toEqual([
			'Gi1/0/1: Status connected, VLAN 1, Duplex a-full, Speed a-1000, Name , Type 10/100/1000BaseTX',
			'Gi1/0/2: Status notconnect, VLAN 20, Duplex auto, Speed auto, Name not connected 2, Type 10/100/1000BaseTX',
			'Gi1/0/3: Status err-disabled, VLAN 30, Duplex auto, Speed auto, Name Printer, Type ',
			'Te1/1/1: Status connected, VLAN trunk, Duplex full, Speed 10G, Name To core, Type SFP-10GBase-SR',
		]);
	});

	it('keeps a name apart from the status when the columns have moved', () => {
		const table = only('Port      Name               Status       Vlan       Duplex  Speed Type\nGi1/0/1        core uplink a    connected    1          a-full a-1000 10/100/1000BaseTX');
		expect(lines(table)).toEqual(['Gi1/0/1: Status connected, VLAN 1, Duplex a-full, Speed a-1000, Name core uplink a, Type 10/100/1000BaseTX']);
	});

	it('reads it when the spacing is lost', () => {
		expect(lines(only('Port Name Status Vlan Duplex Speed Type\nGi1/0/1 Desk 4 connected 10 a-full a-1000 10/100/1000BaseTX'))).toEqual([
			'Gi1/0/1: Status connected, VLAN 10, Duplex a-full, Speed a-1000, Name Desk 4, Type 10/100/1000BaseTX',
		]);
	});

	it('reads show ip interface brief on both', () => {
		expect(
			lines(
				only(`Interface              IP-Address      OK? Method Status                Protocol
Vlan10                 10.0.0.1        YES NVRAM  up                    up
GigabitEthernet0/1     unassigned      YES unset  administratively down down`),
			),
		).toEqual(['Vlan10: Status up, Protocol up, Address 10.0.0.1', 'GigabitEthernet0/1: Status administratively down, Protocol down, Address unassigned']);
		const nx = only(`IP Interface Status for VRF "default"(1)
Interface            IP Address      Interface Status
Vlan10               10.0.0.1        protocol-up/link-up/admin-up`);
		expect(nx).toMatchObject({ kind: 'ip', scope: '', format: 'nxos' });
		expect(lines(nx)).toEqual(['Vlan10: Status protocol-up/link-up/admin-up, Address 10.0.0.1']);
	});

	it('reads show ipv6 interface brief', () => {
		expect(
			lines(
				only(`GigabitEthernet0/0     [up/up]
    FE80::1
    2001:DB8::1
GigabitEthernet0/1     [administratively down/down]
    unassigned`),
			),
		).toEqual(['GigabitEthernet0/0: Status up, Protocol up, Address 2001:db8::1, fe80::1', 'GigabitEthernet0/1: Status administratively down, Protocol down, Address unassigned']);
	});

	it('reads each table of NX-OS show interface brief', () => {
		const text = `--------------------------------------------------------------------------------
Port   VRF          Status IP Address                              Speed    MTU
--------------------------------------------------------------------------------
mgmt0  --           up     192.0.2.10                              1000     1500
--------------------------------------------------------------------------------
Ethernet      VLAN   Type Mode   Status  Reason                   Speed     Port
Interface                                                                   Ch #
--------------------------------------------------------------------------------
Eth2/1        --     eth  routed down    Administratively down      auto(D) --
Eth2/7        1      eth  access up      none                       1000(D) 10
--------------------------------------------------------------------------------
Port-channel VLAN    Type Mode   Status  Reason                    Speed   Protocol
Interface
--------------------------------------------------------------------------------
Po10         1       eth  trunk  up      none                       a-10G(D)  lacp
-------------------------------------------------------------------------------
Interface Secondary VLAN(Type)                    Status Reason
-------------------------------------------------------------------------------
Vlan1     --                                      down   Administratively down
--------------------------------------------------------------------------------
Interface     Status     Description
--------------------------------------------------------------------------------
Lo0           up         Router ID`;
		expect(lines(only(text))).toEqual([
			'mgmt0: Status up, Speed 1000, VRF --, Address 192.0.2.10, MTU 1500',
			'Eth2/1: Status down, Reason Administratively down, VLAN --, Mode routed, Speed auto(D), Port channel --',
			'Eth2/7: Status up, Reason none, VLAN 1, Mode access, Speed 1000(D), Port channel 10',
			'Po10: Status up, Reason none, VLAN 1, Mode trunk, Speed a-10G(D), Protocol lacp',
			'Vlan1: Status down, Reason Administratively down, VLAN --',
			'Lo0: Status up, Description Router ID',
		]);
		expect(unread(text).filter((line) => !/^-+$/.test(line))).toEqual([]);
	});

	it('reads show interfaces description', () => {
		expect(lines(only('Interface                      Status         Protocol Description\nGi0/0                          up             up       To core 1\nGi0/1                          admin down     down'))).toEqual([
			'Gi0/0: Status up, Protocol up, Description To core 1',
			'Gi0/1: Status admin down, Protocol down, Description ',
		]);
	});
});

describe('the text around the tables', () => {
	it('uses the last output of a command that was run twice', () => {
		const head = 'Interface              IP-Address      OK? Method Status                Protocol\n';
		const table = only(`R1#sh ip int br\n${head}Vlan10 10.0.0.1 YES NVRAM up up\nVlan20 10.0.1.1 YES NVRAM up up\nR1#show ip interface brief\n${head}Vlan10 10.0.0.1 YES NVRAM down down\nR1#`);
		expect(table.rerun).toBe(true);
		expect(lines(table)).toEqual(['Vlan10: Status down, Protocol down, Address 10.0.0.1']);
	});

	it('adds up two different commands on one table', () => {
		const table = only('R1#show ip route ospf\nO        10.1.0.0/24 [110/2] via 10.0.0.1, 1d, Vlan1\nR1#show ip route bgp\nB        10.2.0.0/24 [20/0] via 10.0.0.1, 1d');
		expect([...table.items.keys()]).toEqual(['10.1.0.0/24', '10.2.0.0/24']);
	});

	it('reads through the pager and Windows line ends', () => {
		const text = 'O        10.1.0.0/24 [110/2] via 10.0.0.1, 1d, Vlan1\r\n --More-- \b\b\b\b\b\b\b\b\b\b        \b\b\b\b\b\b\b\bO        10.2.0.0/24 [110/2] via 10.0.0.1, 1d, Vlan1\r\n';
		expect([...only(text).items.keys()]).toEqual(['10.1.0.0/24', '10.2.0.0/24']);
	});

	it('knows the short form of a command', () => {
		expect(sameCommand('sh ip ro', 'show ip route')).toBe(true);
		expect(sameCommand('show ip route', 'show ip route ospf')).toBe(false);
		expect(sameCommand('show ip route vrf A', 'show ip route vrf B')).toBe(false);
		expect(sameCommand('show ip route vrf A', 'show ip route vrf AB')).toBe(false);
		expect(sameCommand('show ip route', 'show ipv6 route')).toBe(false);
		expect(sameCommand('sh ip ro | i 10.1', 'show ip route | include 10.1')).toBe(true);
		expect(sameCommand('show ip route | i 10.1', 'show ip route | i 10.10')).toBe(false);
	});

	it('reads ages', () => {
		expect(['00:01:05', '1d02h', '2w0d', 'never'].map(ageSeconds)).toEqual([65, 93_600, 1_209_600, null]);
	});
});
