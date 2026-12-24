// A made-up access switch, before and after a small change window, for the compare tool's example.

export const EXAMPLE_BEFORE = `Building configuration...

Current configuration : 2841 bytes
!
! Last configuration change at 09:14:02 UTC Mon Nov 9 2026 by admin
!
version 17.9
hostname sw-access-01
!
vlan 10
 name USERS
vlan 20
 name VOICE
!
interface GigabitEthernet1/0/1
 description Reception desk
 switchport access vlan 10
 switchport mode access
 spanning-tree portfast
!
interface GigabitEthernet1/0/2
 description Meeting room
 switchport access vlan 10
 switchport mode access
 spanning-tree portfast
!
interface GigabitEthernet1/0/48
 description Uplink to core
 switchport trunk allowed vlan 10,20
 switchport mode trunk
!
ip default-gateway 10.0.0.1
!
ntp server 10.0.0.10
ntp clock-period 36028
!
line vty 0 4
 transport input telnet ssh
!
end`;

export const EXAMPLE_AFTER = `Building configuration...

Current configuration : 2990 bytes
!
! Last configuration change at 16:40:51 UTC Fri Nov 13 2026 by admin
!
version 17.9
hostname sw-access-01
!
vlan 10
 name USERS
vlan 20
 name VOICE
vlan 30
 name PRINTERS
!
interface GigabitEthernet1/0/1
 description Reception desk
 switchport access vlan 10
 switchport mode access
 spanning-tree portfast
!
interface GigabitEthernet1/0/2
 description Printer, second floor
 switchport access vlan 30
 switchport mode access
 spanning-tree portfast
!
interface GigabitEthernet1/0/48
 description Uplink to core
 switchport trunk allowed vlan 10,20,30
 switchport mode trunk
!
ip default-gateway 10.0.0.1
!
ntp server 10.0.0.10
ntp server 10.0.0.11
ntp clock-period 36031
!
line vty 0 4
 transport input ssh
!
end`;
