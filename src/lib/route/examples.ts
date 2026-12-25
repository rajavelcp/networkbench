// Two made-up route tables for the route lookup: an IOS-XE edge router, and a Nexus leaf with a
// tenant VRF over VXLAN. `address` is looked up when the example opens; the tries are others that
// end differently.

export interface RouteTry {
	label: string;
	note: string;
	address: string;
	// The VRF to look in, as the page names it; the default one when it is not given.
	vrf?: string;
}

export interface RouteSample {
	id: string;
	config: string;
	address: string;
	vrf?: string;
	tries: RouteTry[];
}

const SIMPLE = `rtr-edge-01#show ip route
Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP
       D - EIGRP, EX - EIGRP external, O - OSPF, IA - OSPF inter area
       E1 - OSPF external type 1, E2 - OSPF external type 2

Gateway of last resort is 192.0.2.1 to network 0.0.0.0

S*    0.0.0.0/0 [1/0] via 192.0.2.1
      10.0.0.0/8 is variably subnetted, 10 subnets, 4 masks
S        10.0.0.0/8 is directly connected, Null0
C        10.0.12.0/24 is directly connected, GigabitEthernet0/0/1
L        10.0.12.1/32 is directly connected, GigabitEthernet0/0/1
C        10.0.13.0/24 is directly connected, GigabitEthernet0/0/2
L        10.0.13.1/32 is directly connected, GigabitEthernet0/0/2
O        10.20.0.0/16 [110/20] via 10.0.13.3, 2d03h, GigabitEthernet0/0/2
                      [110/20] via 10.0.12.2, 2d03h, GigabitEthernet0/0/1
S        10.20.5.0/24 [1/0] via 10.0.12.9
B        10.30.0.0/16 [200/0] via 10.255.0.3, 5w2d
O        10.255.0.2/32 [110/11] via 10.0.12.2, 8w0d, GigabitEthernet0/0/1
O        10.255.0.3/32 [110/11] via 10.0.13.3, 2d03h, GigabitEthernet0/0/2
      192.0.2.0/24 is variably subnetted, 2 subnets, 2 masks
C        192.0.2.0/30 is directly connected, GigabitEthernet0/0/0
L        192.0.2.2/32 is directly connected, GigabitEthernet0/0/0
rtr-edge-01#`;

const COMPLEX = `leaf-101# show ip route vrf all
IP Route Table for VRF "default"
'*' denotes best ucast next-hop
'**' denotes best mcast next-hop
'[x/y]' denotes [preference/metric]
'%<string>' in via output denotes VRF <string>

10.255.0.101/32, ubest/mbest: 2/0, attached
    *via 10.255.0.101, Lo0, [0/0], 8w0d, local
    *via 10.255.0.101, Lo0, [0/0], 8w0d, direct
10.255.0.102/32, ubest/mbest: 2/0
    *via 172.16.1.0, Eth1/49, [110/81], 5w2d, ospf-1, intra
    *via 172.16.2.0, Eth1/50, [110/81], 5w2d, ospf-1, intra
172.16.1.0/31, ubest/mbest: 1/0, attached
    *via 172.16.1.1, Eth1/49, [0/0], 8w0d, direct
172.16.1.1/32, ubest/mbest: 1/0, attached
    *via 172.16.1.1, Eth1/49, [0/0], 8w0d, local
172.16.2.0/31, ubest/mbest: 1/0, attached
    *via 172.16.2.1, Eth1/50, [0/0], 8w0d, direct
172.16.2.1/32, ubest/mbest: 1/0, attached
    *via 172.16.2.1, Eth1/50, [0/0], 8w0d, local

IP Route Table for VRF "TENANT-A"
'*' denotes best ucast next-hop
'**' denotes best mcast next-hop
'[x/y]' denotes [preference/metric]
'%<string>' in via output denotes VRF <string>

10.50.10.0/24, ubest/mbest: 1/0, attached
    *via 10.50.10.1, Vlan110, [0/0], 8w0d, direct
10.50.10.1/32, ubest/mbest: 1/0, attached
    *via 10.50.10.1, Vlan110, [0/0], 8w0d, local
10.50.20.0/24, ubest/mbest: 1/0
    *via 10.255.0.102%default, [200/0], 5w2d, bgp-65001, internal, tag 65001, segid: 50001 tunnelid: 0xaff0066 encap: VXLAN
10.50.20.44/32, ubest/mbest: 1/0
    *via 10.255.0.103%default, [200/0], 00:14:02, bgp-65001, internal, tag 65001, segid: 50001 tunnelid: 0xaff0067 encap: VXLAN
leaf-101# show ipv6 route vrf TENANT-A
IPv6 Routing Table for VRF "TENANT-A"
'*' denotes best ucast next-hop
'**' denotes best mcast next-hop
'[x/y]' denotes [preference/metric]

2001:db8:50:10::/64, ubest/mbest: 1/0, attached
    *via 2001:db8:50:10::1, Vlan110, [0/0], 8w0d, direct
2001:db8:50:10::1/128, ubest/mbest: 1/0, attached
    *via 2001:db8:50:10::1, Vlan110, [0/0], 8w0d, local
2001:db8:50::/48, ubest/mbest: 1/0
    *via Null0, [220/0], 8w0d, bgp-65001, discard
leaf-101#`;

export const ROUTE_SAMPLES: RouteSample[] = [
	{
		id: 'simple',
		config: SIMPLE,
		address: '10.20.5.9',
		tries: [
			{ label: '10.20.6.9', note: 'two equal paths', address: '10.20.6.9' },
			{ label: '10.30.1.1', note: 'a next hop that is looked up again', address: '10.30.1.1' },
			{ label: '10.99.0.1', note: 'dropped, although there is a default route', address: '10.99.0.1' },
			{ label: '198.51.100.7', note: 'the default route', address: '198.51.100.7' },
		],
	},
	{
		id: 'complex',
		config: COMPLEX,
		address: '10.50.20.7',
		vrf: 'VRF TENANT-A',
		tries: [
			{ label: '10.50.20.44', note: 'a host route to a VTEP with no route', address: '10.50.20.44', vrf: 'VRF TENANT-A' },
			{ label: '10.50.30.1', note: 'no route in the tenant', address: '10.50.30.1', vrf: 'VRF TENANT-A' },
			{ label: '10.50.10.25', note: 'a connected subnet', address: '10.50.10.25', vrf: 'VRF TENANT-A' },
			{ label: '2001:db8:50:99::1', note: 'an IPv6 discard route', address: '2001:db8:50:99::1', vrf: 'VRF TENANT-A' },
		],
	},
];
