// Show output in every form the compare tool reads, for the test that changes each word in turn. The
// addresses and names are made up.
import { SHOW_BEFORE } from '../src/lib/show/examples';

export const SAMPLES: Record<string, string> = {
	example: SHOW_BEFORE,
	ipv6Routes: `R1#show ipv6 route vrf BLUE
IPv6 Routing Table - BLUE - 6 entries
Codes: C - Connected, L - Local, S - Static, U - Per-user Static route
       B - BGP, R - RIP, H - NHRP, ND - ND Default, NDp - ND Prefix
       O - OSPF Intra, OI - OSPF Inter, OE1 - OSPF ext 1, OE2 - OSPF ext 2
S   ::/0 [1/0]
     via 2001:DB8:1::9
C   2001:DB8:1::/64 [0/0]
     via GigabitEthernet0/0, directly connected
L   2001:DB8:1::1/128 [0/0]
     via GigabitEthernet0/0, receive
B   2001:DB8:3::/48 [20/0], tag 64512
     via FE80::9, GigabitEthernet0/0
OE2 2001:DB8:5::/48 [110/20]
     via FE80::2, GigabitEthernet0/0
     via FE80::1, GigabitEthernet0/0
L   FF00::/8 [0/0]
     via Null0, receive
R1#`,
	ospfv3: `R1#show ospfv3 neighbor

          OSPFv3 1 address-family ipv4 vrf RED (router-id 10.0.0.1)

Neighbor ID     Pri   State           Dead Time   Interface ID    Interface
10.0.0.2          1   FULL/BDR        00:00:31    7               GigabitEthernet0/0

          OSPFv3 1 address-family ipv6 (router-id 10.0.0.1)

Neighbor ID     Pri   State           Dead Time   Interface ID    Interface
10.0.0.2          1   FULL/  -        00:00:31    7               GigabitEthernet0/0`,
	ipv6Ospf: `R1#show ipv6 ospf neighbor

            OSPFv3 Router with ID (10.0.0.1) (Process ID 1)

Neighbor ID     Pri   State           Dead Time   Interface ID    Interface
10.0.0.2          1   FULL/BDR        00:00:31    7               GigabitEthernet0/0`,
	iosInterfaces: `R1#show ip interface brief
Interface              IP-Address      OK? Method Status                Protocol
GigabitEthernet0/0/0   192.0.2.2       YES NVRAM  up                    up
GigabitEthernet0/0/1   unassigned      YES unset  administratively down down
TwentyFiveGigE1/0/1.1000 10.1.1.1      YES manual deleted               down
R1#show ipv6 interface brief
GigabitEthernet0/0     [up/up]
    FE80::1
    2001:DB8::1
GigabitEthernet0/1     [administratively down/down]
    unassigned
R1#show interfaces description
Interface                      Status         Protocol Description
Gi0/0                          up             up       To core 1
Gi0/1                          admin down     down     spare
R1#show interfaces status

Port         Name               Status       Vlan       Duplex  Speed Type
Gi1/0/1                         connected    1          a-full a-1000 10/100/1000BaseTX
Gi1/0/2      not connected 2    notconnect   20           auto   auto 10/100/1000BaseTX
Te1/1/1      To core            connected    trunk        full    10G SFP-10GBase-SR
Te1/1/2                         notconnect   1            auto   auto Not Present
Po1                             connected    routed     a-full  a-10G N/A`,
	nxos: `sw1# show ip route vrf all
IP Route Table for VRF "default"
'*' denotes best ucast next-hop
'**' denotes best mcast next-hop
'[x/y]' denotes [preference/metric]
'%<string>' in via output denotes VRF <string>

10.1.0.0/24, ubest/mbest: 1/0, attached
    *via 10.1.0.1, Vlan10, [0/0], 5w2d, direct
10.2.0.0/16, ubest/mbest: 2/0
    *via 10.1.0.3, Vlan10, [110/41], 1d02h, ospf-1, intra
    *via 10.1.0.2, Vlan10, [110/41], 1d02h, ospf-1, intra
IP Route Table for VRF "tenant"
'*' denotes best ucast next-hop

10.3.0.1/32, ubest/mbest: 1/0
    *via 10.9.9.9%default, [200/0], 3d04h, bgp-65000, internal, tag 65001, segid: 50001 tunnelid: 0xa090909 encap: VXLAN
sw1# show ospfv3 neighbors
 OSPFv3 Process ID 1 VRF default
 Total number of neighbors: 1
 Neighbor ID     Pri State            Up Time  Interface ID    Interface
 10.0.0.2          1 FULL/ -          00:01:02 5               Eth1/1
   Neighbor address fe80::1
sw1# show interface status

--------------------------------------------------------------------------------
Port          Name               Status    Vlan      Duplex  Speed   Type
--------------------------------------------------------------------------------
mgmt0         --                 connected routed    full    1000    --
Eth1/1        To spine 1         connected trunk     full    10G     10Gbase-SR
Eth1/2        --                 xcvrAbsen 1         auto    auto    --
Eth1/3        full rack          linkFlapE 1         auto    auto    10Gbase-SR
Po10          vpc peer           connected trunk     full    40G     --
sw1# show ip bgp summary vrf all
BGP summary information for VRF default, address family IPv4 Unicast
BGP router identifier 10.0.0.1, local AS number 65000
BGP table version is 23, IPv4 Unicast config peers 2, capable peers 1
5 network entries and 6 paths using 1000 bytes of memory
BGP attribute entries [3/432], BGP AS path entries [0/0]
BGP community entries [0/0], BGP clusterlist entries [0/0]

Neighbor        V    AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd
10.0.0.2        4 65002     100     101        5    0    0 8w0d     120
10.0.0.3        4 65003.1   100     101        5    0    0 00:01:00 Shut (Admin)
sw1# show ip interface brief vrf all
IP Interface Status for VRF "default"(1)
Interface            IP Address      Interface Status
Vlan10               10.0.0.1        protocol-up/link-up/admin-up
IP Interface Status for VRF "management"(2)
Interface            IP Address      Interface Status
mgmt0                192.0.2.1       protocol-up/link-up/admin-up
sw1#`,
	nxosBrief: `sw1# show interface brief

--------------------------------------------------------------------------------
Port   VRF          Status IP Address                              Speed    MTU
--------------------------------------------------------------------------------
mgmt0  --           up     10.1.1.203                              1000     1500

--------------------------------------------------------------------------------
Ethernet      VLAN    Type Mode   Status  Reason                   Speed     Port
Interface                                                                    Ch #
--------------------------------------------------------------------------------
Eth1/1        1       eth  trunk  up      none                       1000(D) 111
Eth1/18       1003    eth  access down    Link not connected         auto(D) --

--------------------------------------------------------------------------------
Port-channel VLAN    Type Mode   Status  Reason                    Speed   Protocol
Interface
--------------------------------------------------------------------------------
Po99         1       eth  trunk  down    No operational members      auto(I)  lacp

--------------------------------------------------------------------------------
Interface     Status     Description
--------------------------------------------------------------------------------
Lo0           up         --

-------------------------------------------------------------------------------
Interface Secondary VLAN(Type)                    Status Reason
-------------------------------------------------------------------------------
Vlan1     --                                      down   Administratively down
Vlan2     --                                      up     --`,
	iosSwitch: `sw1#show etherchannel summary
Flags:  D - down        P - bundled in port-channel
        I - stand-alone s - suspended
        H - Hot-standby (LACP only)
        R - Layer3      S - Layer2
        U - in use      f - failed to allocate aggregator

        M - not in use, minimum links not met
        u - unsuitable for bundling
        w - waiting to be aggregated
        d - default port

        A - formed by Auto LAG


Number of channel-groups in use: 3
Number of aggregators:           3

Group  Port-channel  Protocol    Ports
------+-------------+-----------+-----------------------------------------------
1      Po1(SU)         LACP        Gi1/0/1(P)      Gi1/0/2(P)      Gi1/0/3(D)
                                   Gi1/0/4(s)
2      Po2(RD)         PAgP        Te1/1/1(I)
11     Po11(SD)         -
sw1#show cdp neighbors
Capability Codes: R - Router, T - Trans Bridge, B - Source Route Bridge
                  S - Switch, H - Host, I - IGMP, r - Repeater, P - Phone,
                  D - Remote, C - CVTA, M - Two-port Mac Relay

Device ID        Local Intrfce     Holdtme    Capability  Platform  Port ID
core1            Gig 1/0/1         122             R S I  WS-C3850- Gig 1/0/24
access7.lan.example.net
                 Ten 1/1/1         179              S I   C9300-48P Ten 1/1/8
SEP0011223344AA  Gig 1/0/9         155              H P M IP Phone  Port 1
core1            Gig 1/0/2         131             R S I  WS-C3850- Gig 2/0/24

Total cdp entries displayed : 4
sw1#show lldp neighbors
Capability codes:
    (R) Router, (B) Bridge, (T) Telephone, (C) DOCSIS Cable Device
    (W) WLAN Access Point, (P) Repeater, (S) Station, (O) Other

Device ID           Local Intf     Hold-time  Capability      Port ID
core1               Gi1/0/1        120        B,R             Gi1/0/24
building-4-access-07Gi1/0/2        120        B               Gi2/0/24
door camera 2       Gi1/0/7        3601                       0011.2233.44bb

Total entries displayed: 3`,
	iosGateway: `R1#show standby brief
                     P indicates configured to preempt.
                     |
Interface   Grp  Pri P State   Active          Standby         Virtual IP
Vl10        10   110 P Active  local           10.0.10.3       10.0.10.1
Vl20        20   100   Standby 10.0.20.3       local           10.0.20.1
Vl30        30   100   Init    unknown         unknown         10.0.30.1
GigabitEthernet0/0/1.100
            100  105 P Active  local           FE80::3         FE80::5:73FF:FEA0:1
R1#show vrrp brief
Interface          Grp Pri Time  Own Pre State   Master addr     Group addr
Vl40               40  110 3570       Y  Master  10.0.40.2       10.0.40.1
Vl50               50  255 3003   Y   Y  Master  10.0.50.1       10.0.50.1
Vl60               60  100 3609          Backup  10.0.60.3       10.0.60.1`,
	vrrpv3: `R1#show vrrp brief
  Interface          Grp  A-F Pri  Time Own Pre State   Master addr/Group addr
  Et1/0              1 IPv4 150     0  N   Y  MASTER  10.0.0.1(local) 10.0.0.10
  Et1/0              1 IPv6 100     0  N   Y  INIT    AF-UNDEFINED no address
  Et1/0              6 IPv6 150     0  N   Y  BACKUP  FE80::1 FE80::100`,
	nxosSwitch: `leaf1# show port-channel summary
Flags:  D - Down        P - Up in port-channel (members)
        I - Individual  H - Hot-standby (LACP only)
        s - Suspended   r - Module-removed
        b - BFD Session Wait
        S - Switched    R - Routed
        U - Up (port-channel)
        p - Up in delay-lacp mode (member)
        M - Not in use. Min-links not met
--------------------------------------------------------------------------------
Group Port-       Type     Protocol  Member Ports
      Channel
--------------------------------------------------------------------------------
10    Po10(SU)    Eth      LACP      Eth1/47(P)   Eth1/48(P)
20    Po20(SD)    Eth      LACP      Eth1/20(D)
12    Po12(RD)    Eth      NONE      --
leaf1# show vpc brief
Legend:
                (*) - local vPC is down, forwarding via vPC peer-link

vPC domain id                     : 100
Peer status                       : peer adjacency formed ok
vPC keep-alive status             : peer is alive
Configuration consistency status  : success
Per-vlan consistency status       : success
Type-2 consistency status         : success
vPC role                          : secondary, operational primary
Number of vPCs configured         : 3
Peer Gateway                      : Enabled
Dual-active excluded VLANs        : -
Graceful Consistency Check        : Enabled
Auto-recovery status              : Enabled, timer is off.(timeout = 240s)
Delay-restore status              : Timer is off.(timeout = 30s)
Delay-restore SVI status          : Timer is off.(timeout = 10s)
Operational Layer3 Peer-router    : Disabled

vPC Peer-link status
---------------------------------------------------------------------
id    Port   Status Active vlans
--    ----   ------ -------------------------------------------------
1     Po10   up     1-2,10,20,30-40,50,60,70,80,90,100,110,120,130,
                    140,150

vPC status
----------------------------------------------------------------------------
Id    Port          Status Consistency Reason                Active vlans
--    ------------  ------ ----------- ------                ---------------
20    Po20          up     success     success               1-2,10
21    Po21          down*  success     success               -
22    Po22          down   Not         Consistency Check Not -
                           Applicable  Performed
leaf1# show hsrp brief
*:IPv6 group   #:group belongs to a bundle
                     P indicates configured to preempt.
                     |
 Interface   Grp  Prio P State    Active addr      Standby addr     Group addr
  Vlan10      10   110  P Active   local            10.0.10.3        10.0.10.1       (conf)
  Vlan10      11*  100    Standby  fe80::3          local            fe80::5:73ff:fea0:b  (impl auto EUI64)
leaf1# show cdp neighbors
Capability Codes: R - Router, T - Trans-Bridge, B - Source-Route-Bridge
                  S - Switch, H - Host, I - IGMP, r - Repeater,
                  V - VoIP-Phone, D - Remotely-Managed-Device,
                  s - Supports-STP-Dispute

Device-ID          Local Intrfce  Hldtme Capability  Platform      Port ID
spine1.example.net(FOX1234ABCD)
                    Eth1/10        122    R S I s   N9K-C9508     Eth1/1
mgmt-sw             mgmt0          173    S I       WS-C3560X-48  Gig0/48

Total entries displayed: 2`,
};
