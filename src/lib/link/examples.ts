// The examples of the link config checker. Made-up devices and documentation addresses; the tests
// pin every finding.
//
// Simple: a trunk between two Catalyst switches whose native and allowed VLANs differ.
// Complex: a port-channel between a Catalyst core and a Nexus leaf, with OSPF over a VLAN and BGP
// between loopbacks.

export interface LinkSample {
	id: string;
	a: string;
	b: string;
}

const ACCESS = `hostname ACCESS1
!
spanning-tree mode rapid-pvst
!
vlan 10,20,30,99
!
interface GigabitEthernet1/0/1
 description Desk ports
 switchport access vlan 10
 switchport mode access
!
interface GigabitEthernet1/0/48
 description Uplink to DIST1 Gi1/0/1
 switchport trunk native vlan 99
 switchport trunk allowed vlan 10,20,30,99
 switchport mode trunk
!
interface Vlan99
 ip address 192.0.2.10 255.255.255.0
`;

const DISTRIBUTION = `hostname DIST1
!
spanning-tree mode rapid-pvst
!
vlan 10,20,40,99
!
interface GigabitEthernet1/0/1
 description Downlink to ACCESS1 Gi1/0/48
 switchport trunk allowed vlan 10,20,40,99
 switchport mode trunk
!
interface Vlan99
 ip address 192.0.2.1 255.255.255.0
`;

const CORE = `hostname CORE1
!
system mtu 9198
spanning-tree mode rapid-pvst
!
vlan 100,200,300
!
interface Loopback0
 ip address 198.51.100.1 255.255.255.255
 ip ospf 1 area 0
!
interface Port-channel10
 description LEAF1 port-channel10
 switchport trunk allowed vlan 100,200,300
 switchport mode trunk
!
interface TwentyFiveGigE1/0/1
 description LEAF1 Ethernet1/49
 switchport trunk allowed vlan 100,200,300
 switchport mode trunk
 channel-group 10 mode active
!
interface TwentyFiveGigE1/0/2
 description LEAF1 Ethernet1/50
 switchport trunk allowed vlan 100,200,300
 switchport mode trunk
 channel-group 10 mode active
!
interface Vlan100
 ip address 192.0.2.1 255.255.255.252
 ip ospf authentication message-digest
 ip ospf message-digest-key 1 md5 EXAMPLE-KEY
 ip ospf network point-to-point
 ip ospf 1 area 0
 ipv6 address 2001:DB8:0:100::1/64
!
router ospf 1
 router-id 198.51.100.1
!
router bgp 65001
 bgp log-neighbor-changes
 neighbor 198.51.100.2 remote-as 65001
 !
 address-family ipv4
  neighbor 198.51.100.2 activate
 exit-address-family
 !
 address-family l2vpn evpn
  neighbor 198.51.100.2 activate
 exit-address-family
`;

const LEAF = `hostname LEAF1
feature ospf
feature bgp
feature interface-vlan
feature lacp

vlan 1,100,200

interface Vlan100
  no shutdown
  mtu 9216
  ip address 192.0.2.2/30
  ipv6 address 2001:db8:0:100::2/64
  ip ospf authentication message-digest
  ip ospf message-digest-key 1 md5 EXAMPLE-KEY
  ip ospf network point-to-point
  ip router ospf UNDERLAY area 0.0.0.0

interface port-channel10
  description CORE1 Port-channel10
  switchport
  switchport mode trunk
  switchport trunk allowed vlan 100,200
  spanning-tree port type network
  mtu 9216

interface Ethernet1/49
  description CORE1 TwentyFiveGigE1/0/1
  switchport
  switchport mode trunk
  switchport trunk allowed vlan 100,200
  mtu 9216
  channel-group 10 mode active
  no shutdown

interface Ethernet1/50
  description CORE1 TwentyFiveGigE1/0/2
  switchport
  switchport mode trunk
  switchport trunk allowed vlan 100,200
  mtu 9216
  channel-group 10 mode active
  no shutdown

interface loopback0
  ip address 198.51.100.2/32
  ip router ospf UNDERLAY area 0.0.0.0

router ospf UNDERLAY
  router-id 198.51.100.2

router bgp 65001
  neighbor 198.51.100.1
    remote-as 65001
    update-source loopback0
    address-family ipv4 unicast
`;

export const LINK_SAMPLES: LinkSample[] = [
	{ id: 'simple', a: ACCESS, b: DISTRIBUTION },
	{ id: 'complex', a: CORE, b: LEAF },
];
