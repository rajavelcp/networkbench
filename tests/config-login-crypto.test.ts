import { describe, expect, it } from 'vitest';
import { audit } from '../src/lib/config/references';
import { planRemoval } from '../src/lib/config/removal';

// A branch router and an access switch in one paste, in which every reference holds.
const GOOD = `vrf definition MGMT
 address-family ipv4
aaa new-model
aaa group server tacacs+ TAC
 server name ISE1
 server-private 192.0.2.7 key 7 AA
 ip vrf forwarding MGMT
aaa group server radius RAD
 server name RAD1
aaa authentication login default group tacacs+ local
aaa authentication login VTY group TAC group RAD local
aaa authorization exec default group TAC if-authenticated
aaa accounting exec default start-stop group TAC
aaa accounting commands 15 default
 action-type start-stop
 group RAD
tacacs server ISE1
 address ipv4 192.0.2.5
radius server RAD1
 address ipv4 192.0.2.6 auth-port 1812 acct-port 1813
flow record REC
 match ipv4 source address
flow exporter EXP
 destination 192.0.2.9
flow monitor MON
 exporter EXP
 record REC
flow monitor BUILTIN
 record netflow ipv4 original-input
flow monitor BUILTIN2
 record netflow-original
sampler SAM
 mode random 1 out-of 100
crypto ikev2 proposal PROP
 encryption aes-cbc-256
crypto ikev2 policy POL
 match fvrf any
 proposal PROP
crypto ikev2 keyring RING
 peer HUB
  address 203.0.113.1
crypto ikev2 profile IKE
 match fvrf MGMT
 match identity remote address 203.0.113.1 255.255.255.255
 keyring local RING
crypto keyring OLDRING
 pre-shared-key address 203.0.113.9 key x
crypto isakmp profile ISA
 keyring OLDRING
crypto ipsec transform-set TS esp-gcm 256
crypto ipsec profile IPSEC
 set transform-set TS
 set ikev2-profile IKE
crypto dynamic-map DYN 10
 set transform-set TS
 set isakmp-profile ISA
crypto map CMAP local-address Loopback0
crypto map CMAP 10 ipsec-isakmp
 set peer 203.0.113.9
 set transform-set TS
 match address VPN
crypto map CMAP 20 ipsec-isakmp dynamic DYN
time-range WORK
 periodic weekdays 8:00 to 17:00
ip access-list extended VPN
 10 remark time-range is not used here
 20 permit ip 192.0.2.0 0.0.0.255 198.51.100.0 0.0.0.255 time-range WORK
template PORT
 switchport mode access
interface Loopback0
 ip address 192.0.2.1 255.255.255.255
interface Tunnel0
 tunnel source Loopback0
 tunnel protection ipsec profile IPSEC shared
interface Tunnel1
 tunnel source 192.0.2.1
interface GigabitEthernet0/0/0
 ip flow monitor MON sampler SAM input
 ip flow monitor BUILTIN output
 ipv6 flow monitor BUILTIN2 input
 crypto map CMAP
interface GigabitEthernet1/0/1
 source template PORT
interface GigabitEthernet1/0/2
 source template IP_PHONE_INTERFACE_TEMPLATE
line con 0
 login authentication default
line vty 0 4
 login authentication VTY`;

const found = (text: string) => audit(text, 'ios').findings.map((f) => `${f.type} ${f.kind} ${f.name}`);

describe('AAA, IPsec, flow, time-range and template references', () => {
	it('finds nothing in a configuration where every reference holds', () => {
		expect(found(GOOD)).toEqual([]);
	});

	// One line changed so its reference no longer holds, and what that makes missing.
	const broken: [string, string, string][] = [
		[' server name ISE1', ' server name ISE9', 'missing tacacs-server ISE9'],
		[' server name RAD1', ' server name RAD9', 'missing radius-server RAD9'],
		['VTY group TAC group RAD', 'VTY group TAC group RAD9', 'missing aaa-group RAD9'],
		['exec default group TAC', 'exec default group TAC9', 'missing aaa-group TAC9'],
		[' group RAD\n', ' group RAD9\n', 'missing aaa-group RAD9'],
		['login authentication VTY', 'login authentication VTY9', 'missing login-list VTY9'],
		['\n exporter EXP\n', '\n exporter EXP9\n', 'missing flow-exporter EXP9'],
		['\n record REC\n', '\n record REC9\n', 'missing flow-record REC9'],
		['ip flow monitor MON', 'ip flow monitor MON9', 'missing flow-monitor MON9'],
		['sampler SAM input', 'sampler SAM9 input', 'missing sampler SAM9'],
		['\n proposal PROP\n', '\n proposal PROP9\n', 'missing ikev2-proposal PROP9'],
		[' keyring local RING', ' keyring local RING9', 'missing ikev2-keyring RING9'],
		['\n keyring OLDRING\n', '\n keyring OLDRING9\n', 'missing crypto-keyring OLDRING9'],
		[' match fvrf MGMT', ' match fvrf MGMT9', 'missing vrf MGMT9'],
		[' set ikev2-profile IKE', ' set ikev2-profile IKE9', 'missing ikev2-profile IKE9'],
		[' set isakmp-profile ISA', ' set isakmp-profile ISA9', 'missing isakmp-profile ISA9'],
		['203.0.113.9\n set transform-set TS', '203.0.113.9\n set transform-set TS9', 'missing transform-set TS9'],
		['ipsec profile IPSEC shared', 'ipsec profile IPSEC9 shared', 'missing ipsec-profile IPSEC9'],
		['dynamic DYN', 'dynamic DYN9', 'missing dynamic-map DYN9'],
		[' match address VPN', ' match address VPN9', 'missing acl4 VPN9'],
		['input\n ip flow monitor BUILTIN output\n ipv6 flow monitor BUILTIN2 input\n crypto map CMAP', 'input\n ip flow monitor BUILTIN output\n ipv6 flow monitor BUILTIN2 input\n crypto map CMAP9', 'missing crypto-map CMAP9'],
		['0.0.0.255 time-range WORK', '0.0.0.255 time-range WORK9', 'missing time-range WORK9'],
		[' source template PORT', ' source template PORT9', 'missing template PORT9'],
		[' tunnel source Loopback0', ' tunnel source Loopback9', 'missing interface Loopback9'],
	];
	it.each(broken)('%j to %j', (from, to, finding) => {
		expect(GOOD.split(from)).toHaveLength(2);
		expect(found(GOOD.replace(from, to))).toContain(finding);
	});

	it('does not call an ACL unused when a crypto map uses it', () => {
		const text = 'ip access-list extended VPN\n 10 permit ip any any\ncrypto map M 10 ipsec-isakmp\n match address VPN\ninterface Gi1\n crypto map M';
		expect(found(text)).toEqual([]);
	});

	it('reports unused flow objects and time ranges, and removes them outermost first', () => {
		const text = 'flow exporter E\n destination 192.0.2.9\nflow monitor M\n exporter E\ntime-range T\n periodic daily 8:00 to 9:00';
		expect(found(text)).toEqual(['unused flow-monitor M', 'unused time-range T']);
		expect(planRemoval(text, audit(text, 'ios')).steps.map((s) => s.map((i) => i.commands))).toEqual([[['no flow monitor M'], ['no time-range T']], [['no flow exporter E']]]);
	});

	it('leaves out what can be in use without a line naming it', () => {
		expect(found('radius server R\n address ipv4 192.0.2.6\ncrypto ikev2 profile P\n match identity remote any\ntemplate T\n switchport')).toEqual([]);
	});
});
