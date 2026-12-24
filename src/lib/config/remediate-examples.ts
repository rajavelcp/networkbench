// Sample configurations for the config remediation page: a running and an intended one each. Every
// name and address is made up. The tests pin the commands for both, so when a sample or the engine
// changes, update the comments here and the tests together.

export interface RemediationSample {
	id: string;
	running: string;
	intended: string;
}

// A branch router, IOS-XE. The change: a new uplink description and MTU, a DHCP relay moved to a
// new server, a prefix-list renamed under its route-map, an ACL entry appended, the guest port
// brought up, the old loopback removed, and uRPF taken off the uplink: a line no rule covers,
// so its command is marked to check.
const SIMPLE_RUNNING = `Building configuration...

Current configuration : 2210 bytes
!
version 17.9
hostname branch1
!
ip prefix-list LAN-OLD seq 5 permit 10.20.0.0/16 le 24
!
route-map TO-WAN permit 10
 match ip address prefix-list LAN-OLD
!
ip access-list extended GUEST-IN
 deny ip any 10.0.0.0 0.255.255.255
 permit udp any any eq domain
!
interface Loopback9
 description old test loopback
 ip address 10.20.255.9 255.255.255.255
interface GigabitEthernet0/0/0
 description WAN
 ip address 192.0.2.2 255.255.255.252
 ip verify unicast source reachable-via rx
interface GigabitEthernet0/0/1.30
 description Guest
 encapsulation dot1Q 30
 ip address 10.30.0.1 255.255.255.0
 ip helper-address 10.20.1.10
 ip access-group GUEST-IN in
 shutdown
!
router bgp 65020
 neighbor 192.0.2.1 remote-as 65000
 neighbor 192.0.2.1 route-map TO-WAN out
!
end`;

const SIMPLE_INTENDED = `hostname branch1
!
ip prefix-list LAN seq 5 permit 10.20.0.0/16 le 24
!
route-map TO-WAN permit 10
 match ip address prefix-list LAN
!
ip access-list extended GUEST-IN
 deny ip any 10.0.0.0 0.255.255.255
 permit udp any any eq domain
 permit tcp any any eq 443
!
interface GigabitEthernet0/0/0
 description WAN uplink, circuit ABC-123
 ip address 192.0.2.2 255.255.255.252
 mtu 1500
interface GigabitEthernet0/0/1.30
 description Guest
 encapsulation dot1Q 30
 ip address 10.30.0.1 255.255.255.0
 ip helper-address 10.20.1.20
 ip access-group GUEST-IN in
 no shutdown
!
router bgp 65020
 neighbor 192.0.2.1 remote-as 65000
 neighbor 192.0.2.1 route-map TO-WAN out
`;

// A VXLAN EVPN leaf, NX-OS. The change: a new segment (VLAN, VNI, SVI, nve member and evpn entry),
// the trunk to the firewall carrying it, an ACL entry changed by sequence number, an SVI moved to
// another VRF, and an unused route-map removed.
const COMPLEX_RUNNING = `!Command: show running-config
!Time: Sat Nov 14 10:00:00 2026

version 10.4(5) Bios:version 01.11
hostname leaf1
feature bgp
feature interface-vlan
feature vn-segment-vlan-based
feature nv overlay
nv overlay evpn

ip access-list MGMT-ONLY
  10 permit ip 192.0.2.0/24 any
  20 permit ip 198.51.100.0/24 any
  30 deny ip any any
vlan 1,10,20,3000
vlan 10
  name USERS
  vn-segment 30010
vlan 20
  name SERVERS
  vn-segment 30020
vlan 3000
  name L3VNI-TENANT
  vn-segment 50000

route-map RM-OLD-EXPORT permit 10
  match tag 999
vrf context TENANT
  vni 50000
  rd auto
vrf context LAB

interface Vlan10
  no shutdown
  vrf member TENANT
  ip address 10.10.0.1/24
  fabric forwarding mode anycast-gateway
interface Vlan20
  no shutdown
  vrf member LAB
  ip address 10.20.0.1/24
  fabric forwarding mode anycast-gateway
interface nve1
  no shutdown
  host-reachability protocol bgp
  source-interface loopback1
  member vni 30010
    mcast-group 239.1.1.10
  member vni 30020
    mcast-group 239.1.1.20
  member vni 50000 associate-vrf
interface Ethernet1/49
  description to firewall
  switchport
  switchport mode trunk
  switchport trunk allowed vlan 10,20
evpn
  vni 30010 l2
    rd auto
    route-target import auto
    route-target export auto
  vni 30020 l2
    rd auto
    route-target import auto
    route-target export auto
`;

const COMPLEX_INTENDED = `hostname leaf1
feature bgp
feature interface-vlan
feature vn-segment-vlan-based
feature nv overlay
nv overlay evpn

ip access-list MGMT-ONLY
  10 permit ip 192.0.2.0/24 any
  20 permit ip 203.0.113.0/24 any
  30 deny ip any any
vlan 1,10,20,30,3000
vlan 10
  name USERS
  vn-segment 30010
vlan 20
  name SERVERS
  vn-segment 30020
vlan 30
  name STORAGE
  vn-segment 30030
vlan 3000
  name L3VNI-TENANT
  vn-segment 50000

vrf context TENANT
  vni 50000
  rd auto
vrf context LAB

interface Vlan10
  no shutdown
  vrf member TENANT
  ip address 10.10.0.1/24
  fabric forwarding mode anycast-gateway
interface Vlan20
  no shutdown
  vrf member TENANT
  ip address 10.20.0.1/24
  fabric forwarding mode anycast-gateway
interface Vlan30
  no shutdown
  vrf member TENANT
  ip address 10.30.0.1/24
  fabric forwarding mode anycast-gateway
interface nve1
  no shutdown
  host-reachability protocol bgp
  source-interface loopback1
  member vni 30010
    mcast-group 239.1.1.10
  member vni 30020
    mcast-group 239.1.1.20
  member vni 30030
    mcast-group 239.1.1.30
  member vni 50000 associate-vrf
interface Ethernet1/49
  description to firewall
  switchport
  switchport mode trunk
  switchport trunk allowed vlan 10,20,30
evpn
  vni 30010 l2
    rd auto
    route-target import auto
    route-target export auto
  vni 30020 l2
    rd auto
    route-target import auto
    route-target export auto
  vni 30030 l2
    rd auto
    route-target import auto
    route-target export auto
`;

export const REMEDIATION_SAMPLES: RemediationSample[] = [
	{ id: 'simple', running: SIMPLE_RUNNING, intended: SIMPLE_INTENDED },
	{ id: 'complex', running: COMPLEX_RUNNING, intended: COMPLEX_INTENDED },
];
