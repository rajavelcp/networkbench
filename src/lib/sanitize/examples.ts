// Sample configurations for the config sanitizer. Every name, address, key and number is made up; the
// public addresses and AS numbers in them are ones anyone knows (Google's DNS, RIPE's website, two
// large carriers), as documentation addresses are left as they are and would show nothing.
// tests/sanitize.test.ts checks that nothing of "Acme" is left in the output.

export interface SanitizeSample {
	id: string;
	config: string;
}

// A branch router, IOS-XE. The last line before "end" is a command nobody has heard of.
export const SIMPLE_SANITIZE = `! Last configuration change at 09:14:02 CET Mon Dec 14 2026 by jsmith
hostname acme-cph-r1
!
enable secret 9 $9$2MJBozw/9R3UsU$2lFhcKvpghcyw8deP25GOfyZaagyUOGBymkryvOdfo6
username jsmith privilege 15 password 0 hunter2
ip domain name acme.example
!
ip access-list extended ACME-IN
 remark Acme head office, call 555 0100
 permit ip 10.20.0.0 0.0.255.255 any
 deny ip any any log
!
interface GigabitEthernet0/0/0
 description Cogent circuit 4471, noc@cogent.example
 ip address 8.8.4.2 255.255.255.252
 ip ospf message-digest-key 1 md5 7 070C285F4D06485744
interface GigabitEthernet0/0/1
 description Copenhagen LAN
 ip address 10.20.1.1 255.255.255.0
 ip access-group ACME-IN in
!
router bgp 3356
 neighbor 8.8.4.1 remote-as 174
 neighbor 8.8.4.1 password hunter2
 network 10.20.0.0 mask 255.255.0.0
!
snmp-server community public RO
snmp-server location Copenhagen, building 7
ntp authentication-key 1 md5 104D000A0618 7
widget-monitor upstream AcmeNet
end
`;

// A data center leaf, NX-OS, with a banner, a key chain, SNMPv3 and IPv6.
export const COMPLEX_SANITIZE = `!Command: show running-config
switchname acme-cph-leaf1
feature bgp
feature tacacs+
feature interface-vlan
!
username admin password 5 $5$BJKHEH$b5KZ2n0Yl1gOqPzV0cQ7yL8uZr1T2aXw3eS4dF5gH6j role network-admin
username backup-acme password 5 $5$KLMNOP$c6LZ3n1Zm2hPrQaW1dR8zM9vAs2U3bYx4fT5eG6hI7k role network-operator
banner motd #
Property of Acme A/S, Copenhagen.
Problems: call jsmith.
#
ip domain-name acme.example
tacacs-server host 10.20.9.10 key 7 "070C285F4D06" port 49
aaa group server tacacs+ ACME-ISE
  server 10.20.9.10
  use-vrf management
snmp-server contact jsmith
snmp-server user nms-acme network-operator auth sha 0x5632724fb8ac3699296af26281e1d0f1 priv aes-128 0x5632724fb8ac3699296af26281e1d0f1 localizedkey
snmp-server host 10.20.9.20 traps version 2c hunter2
!
vlan 10
  name ACME-USERS
vlan 20
  name voice
!
key chain ACME-KEYS
  key 1
    key-string 7 070c285f4d06485744
ip prefix-list ACME-NETS seq 5 permit 193.0.6.0/24
ip prefix-list ACME-NETS seq 10 permit 10.20.0.0/16 le 24
route-map ACME-OUT permit 10
  match ip address prefix-list ACME-NETS
  set community 3356:100
!
vrf context ACME-PROD
  ip route 0.0.0.0/0 10.20.1.254
interface Vlan10
  vrf member ACME-PROD
  ip address 10.20.1.1/24
  ipv6 address 2a00:1450:4001:10::1/64
interface Ethernet1/1
  description to acme-cph-spine1 Eth1/7
  ip address 10.20.255.1/31
  ip ospf authentication key-chain ACME-KEYS
router bgp 65010
  router-id 10.20.255.11
  neighbor 10.20.255.0
    remote-as 3356
    password 3 9125d59c18a9b015
    address-family ipv4 unicast
      route-map ACME-OUT out
telemetry
  destination-group 1
    ip address 10.20.9.30 port 57000 protocol gRPC encoding GPB
license-tracker site-key 88231907
`;

export const SANITIZE_SAMPLES: SanitizeSample[] = [
	{ id: 'simple', config: SIMPLE_SANITIZE },
	{ id: 'complex', config: COMPLEX_SANITIZE },
];
