// Sample configurations for the config reference audit. Every name and address is made up. The
// tests pin each sample's findings, so when a sample or the engine changes, update the comments
// here and the tests together.

export interface AuditSample {
	id: string;
	config: string;
}

// A branch router, IOS-XE: one finding of each common kind.
//   missing:    SNMP-ACL (snmp-server community), Loopback1 (ip ssh source-interface)
//   case:       Guest-In, defined as GUEST-IN
//   wrong kind: match ip address DEFAULT-ONLY, which is a prefix-list
//   unused:     OLD-VENDOR
export const SIMPLE_AUDIT = `! Branch router, IOS-XE
hostname branch1
!
vrf definition GUEST
 address-family ipv4
!
ip access-list standard MGMT-HOSTS
 permit 192.0.2.0 0.0.0.255
ip access-list extended GUEST-IN
 deny ip any 10.0.0.0 0.255.255.255
 permit ip any any
ip access-list extended OLD-VENDOR
 permit tcp host 198.51.100.7 any eq 22
!
ip prefix-list LAN seq 5 permit 10.20.0.0/16 le 24
ip prefix-list DEFAULT-ONLY seq 5 permit 0.0.0.0/0
!
route-map TO-WAN permit 10
 match ip address prefix-list LAN
route-map TO-WAN deny 20
route-map FROM-WAN permit 10
 match ip address DEFAULT-ONLY
!
class-map match-any VOICE
 match dscp ef
policy-map WAN-OUT
 class VOICE
  priority percent 30
 class class-default
  fair-queue
!
interface Loopback0
 ip address 10.20.255.1 255.255.255.255
interface GigabitEthernet0/0/0
 description WAN
 ip address 192.0.2.2 255.255.255.252
 service-policy output WAN-OUT
interface GigabitEthernet0/0/1.30
 encapsulation dot1Q 30
 vrf forwarding GUEST
 ip address 10.30.0.1 255.255.255.0
 ip access-group Guest-In in
!
router bgp 65020
 neighbor 192.0.2.1 remote-as 65000
 neighbor 192.0.2.1 update-source Loopback0
 address-family ipv4
  neighbor 192.0.2.1 route-map TO-WAN out
  neighbor 192.0.2.1 route-map FROM-WAN in
!
ip ssh source-interface Loopback1
snmp-server community notpublic RO SNMP-ACL
line vty 0 4
 access-class MGMT-HOSTS in
`;

// A VXLAN EVPN leaf, NX-OS, where each tricky line shows one finding.
//   VLAN 40 maps to VNI 30020, which VLAN 20 already uses
//   VLAN 30's VNI 30030 is neither an nve member nor in evpn
//   nve lists the L3 VNI 50000 without associate-vrf
//   evpn lists VNI 30099, which no VLAN maps to
//   interface Vlan20 is in VRF Tenant, defined as TENANT
//   the trunk allows VLAN 50, which is not created
//   neighbor 192.0.2.1 inherits template SPINE, defined as SPINES
//   route-map RM-NO-HOSTS-V6 is unused
export const COMPLEX_AUDIT = `! VXLAN EVPN leaf, NX-OS
feature bgp
feature ospf
feature interface-vlan
feature vn-segment-vlan-based
feature nv overlay
nv overlay evpn
!
vlan 1,10,20,30,40,3000
vlan 10
  name USERS
  vn-segment 30010
vlan 20
  name SERVERS
  vn-segment 30020
vlan 30
  name STORAGE
  vn-segment 30030
vlan 40
  name LAB
  vn-segment 30020
vlan 3000
  name L3VNI-TENANT
  vn-segment 50000
!
ip prefix-list HOSTS seq 5 permit 0.0.0.0/0 eq 32
ipv6 prefix-list HOSTS6 seq 5 permit ::/0 eq 128
route-map RM-REDIST-SUBNETS permit 10
  match tag 12345
route-map RM-NO-HOSTS deny 10
  match ip address prefix-list HOSTS
route-map RM-NO-HOSTS permit 20
route-map RM-NO-HOSTS-V6 deny 10
  match ipv6 address prefix-list HOSTS6
route-map RM-NO-HOSTS-V6 permit 20
!
vrf context TENANT
  vni 50000
  rd auto
  address-family ipv4 unicast
    route-target both auto evpn
vrf context management
!
interface Vlan10
  no shutdown
  vrf member TENANT
  ip address 10.10.0.1/24 tag 12345
  fabric forwarding mode anycast-gateway
interface Vlan20
  no shutdown
  vrf member Tenant
  ip address 10.20.0.1/24 tag 12345
  fabric forwarding mode anycast-gateway
interface Vlan3000
  no shutdown
  vrf member TENANT
  ip forward
!
interface nve1
  no shutdown
  host-reachability protocol bgp
  source-interface loopback1
  member vni 30010
    mcast-group 239.1.1.10
  member vni 30020
    mcast-group 239.1.1.20
  member vni 50000
!
interface Ethernet1/1
  switchport
  switchport mode trunk
  switchport trunk allowed vlan 10,20,30,50
  channel-group 10 mode active
interface port-channel10
  switchport
  switchport mode trunk
  switchport trunk allowed vlan 10,20,30
interface loopback0
  ip address 192.0.2.11/32
  ip router ospf UNDERLAY area 0.0.0.0
interface loopback1
  ip address 192.0.2.111/32
  ip router ospf UNDERLAY area 0.0.0.0
interface mgmt0
  vrf member management
  ip address 198.51.100.11/24
!
router ospf UNDERLAY
  router-id 192.0.2.11
router bgp 65100
  router-id 192.0.2.11
  template peer SPINES
    remote-as 65100
    update-source loopback0
    address-family l2vpn evpn
      send-community extended
  neighbor 192.0.2.1
    inherit peer SPINE
  neighbor 192.0.2.2
    inherit peer SPINES
  vrf TENANT
    address-family ipv4 unicast
      advertise l2vpn evpn
      redistribute direct route-map RM-REDIST-SUBNETS
    neighbor 10.20.0.10
      remote-as 65200
      address-family ipv4 unicast
        route-map RM-NO-HOSTS out
!
evpn
  vni 30010 l2
    rd auto
    route-target import auto
    route-target export auto
  vni 30020 l2
    rd auto
    route-target import auto
    route-target export auto
  vni 30099 l2
    rd auto
!
logging server 198.51.100.50 use-vrf management
`;

export const AUDIT_SAMPLES: AuditSample[] = [
	{ id: 'simple', config: SIMPLE_AUDIT },
	{ id: 'complex', config: COMPLEX_AUDIT },
];
