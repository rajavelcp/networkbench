// A made-up router before and after a link was moved, for the compare tool's show output example.

export const SHOW_BEFORE = `rtr-edge-01#show ip ospf neighbor

Neighbor ID     Pri   State           Dead Time   Address         Interface
10.255.0.2        1   FULL/BDR        00:00:36    10.0.12.2       GigabitEthernet0/0/1
10.255.0.3        1   FULL/DR         00:00:33    10.0.13.3       GigabitEthernet0/0/2
rtr-edge-01#show ip bgp summary
BGP router identifier 10.255.0.1, local AS number 64500
BGP table version is 412, main routing table version 412

Neighbor        V           AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd
10.255.0.2      4        64500   90518   90507      412    0    0 8w0d           38
192.0.2.1       4        64496   40211   40198      412    0    0 5w2d          120
198.51.100.1    4        64511   38120   38114      412    0    0 5w1d          118
rtr-edge-01#show ip route
Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP
       D - EIGRP, EX - EIGRP external, O - OSPF, IA - OSPF inter area
       E1 - OSPF external type 1, E2 - OSPF external type 2

Gateway of last resort is 192.0.2.1 to network 0.0.0.0

B*    0.0.0.0/0 [20/0] via 192.0.2.1, 5w2d
      10.0.0.0/8 is variably subnetted, 9 subnets, 3 masks
C        10.0.12.0/24 is directly connected, GigabitEthernet0/0/1
L        10.0.12.1/32 is directly connected, GigabitEthernet0/0/1
C        10.0.13.0/24 is directly connected, GigabitEthernet0/0/2
L        10.0.13.1/32 is directly connected, GigabitEthernet0/0/2
O        10.20.0.0/16 [110/20] via 10.0.13.3, 2d03h, GigabitEthernet0/0/2
                      [110/20] via 10.0.12.2, 2d03h, GigabitEthernet0/0/1
O        10.30.0.0/16 [110/20] via 10.0.13.3, 2d03h, GigabitEthernet0/0/2
O E2     10.40.0.0/16 [110/20] via 10.0.13.3, 2d03h, GigabitEthernet0/0/2
O        10.255.0.2/32 [110/11] via 10.0.12.2, 8w0d, GigabitEthernet0/0/1
O        10.255.0.3/32 [110/11] via 10.0.13.3, 2d03h, GigabitEthernet0/0/2
rtr-edge-01#show ip interface brief
Interface              IP-Address      OK? Method Status                Protocol
GigabitEthernet0/0/0   192.0.2.2       YES NVRAM  up                    up
GigabitEthernet0/0/1   10.0.12.1       YES NVRAM  up                    up
GigabitEthernet0/0/2   10.0.13.1       YES NVRAM  up                    up
GigabitEthernet0/0/3   unassigned      YES NVRAM  administratively down down
Loopback0              10.255.0.1      YES NVRAM  up                    up
rtr-edge-01#`;

export const SHOW_AFTER = `rtr-edge-01#show ip ospf neighbor

Neighbor ID     Pri   State           Dead Time   Address         Interface
10.255.0.2        1   FULL/BDR        00:00:31    10.0.12.2       GigabitEthernet0/0/1
rtr-edge-01#show ip bgp summary
BGP router identifier 10.255.0.1, local AS number 64500
BGP table version is 655, main routing table version 655

Neighbor        V           AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd
10.255.0.2      4        64500   90533   90521      655    0    0 8w0d           38
192.0.2.1       4        64496      14      12      655    0    0 00:09:12      120
198.51.100.1    4        64511   38131   38125        1    0    0 00:07:40 Idle
rtr-edge-01#show ip route
Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP
       D - EIGRP, EX - EIGRP external, O - OSPF, IA - OSPF inter area
       E1 - OSPF external type 1, E2 - OSPF external type 2

Gateway of last resort is 192.0.2.1 to network 0.0.0.0

B*    0.0.0.0/0 [20/0] via 192.0.2.1, 00:09:12
      10.0.0.0/8 is variably subnetted, 7 subnets, 3 masks
C        10.0.12.0/24 is directly connected, GigabitEthernet0/0/1
L        10.0.12.1/32 is directly connected, GigabitEthernet0/0/1
C        10.0.14.0/24 is directly connected, GigabitEthernet0/0/3
L        10.0.14.1/32 is directly connected, GigabitEthernet0/0/3
O        10.20.0.0/16 [110/20] via 10.0.12.2, 00:08:55, GigabitEthernet0/0/1
O        10.30.0.0/16 [110/30] via 10.0.12.2, 00:08:55, GigabitEthernet0/0/1
O        10.255.0.2/32 [110/11] via 10.0.12.2, 8w0d, GigabitEthernet0/0/1
rtr-edge-01#show ip interface brief
Interface              IP-Address      OK? Method Status                Protocol
GigabitEthernet0/0/0   192.0.2.2       YES NVRAM  up                    up
GigabitEthernet0/0/1   10.0.12.1       YES NVRAM  up                    up
GigabitEthernet0/0/2   10.0.13.1       YES NVRAM  down                  down
GigabitEthernet0/0/3   10.0.14.1       YES manual up                    up
Loopback0              10.255.0.1      YES NVRAM  up                    up
rtr-edge-01#`;
