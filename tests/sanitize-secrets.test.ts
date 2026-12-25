// Plants a secret in every command form the sanitizer knows, and in some it does not, and looks for
// it in the output: a word of its own, a number, a command word, and a secret with spaces.
import { describe, expect, it } from 'vitest';
import { DEFAULTS, Sanitizer, outputText } from '../src/lib/sanitize/sanitize';

const clean = (text: string, options = DEFAULTS) => outputText(new Sanitizer().run(text, options).lines);

// § is where the secret goes. A form ending in § takes a secret with spaces too.
const FORMS = `
enable secret 9 §
enable secret 5 §
enable secret §
enable secret level 5 §
enable password §
enable password 7 §
enable algorithm-type scrypt secret §
username bob password §
username bob password 0 §
username bob privilege 15 secret 5 §
username bob privilege 15 algorithm-type sha256 secret §
username bob one-time password 0 §
username bob common-criteria-policy P password 0 §
username bob secret 9 §
username bob password 5 § role network-admin
username bob password § role vdc-operator
 password §
 password 7 §
password 0 §
snmp-server community § RO
snmp-server community § RW 10
snmp-server community 7 § ro
snmp-server community § view V ro ipv6 A6 10
snmp-server community § group network-operator
snmp-server community § use-ipv4acl A
snmp-server community §
snmp-server host 10.0.0.1 §
snmp-server host 10.0.0.1 traps §
snmp-server host 10.0.0.1 version 2c § bgp ospf
snmp-server host 10.0.0.1 vrf Mgmt-vrf informs version 2c § udp-port 1620
snmp-server host 10.0.0.1 traps version 2c § udp_port 1162
snmp-server host 10.0.0.1 version 3 auth §
snmp-server host 10.0.0.1 source-interface ethernet 1/1 traps version 2c §
snmp-server host 10.0.0.1 source-interface Ethernet1/1 traps version 2c §
snmp-server user u g v3 auth sha § priv aes 128 §
snmp-server user u g v3 auth sha-2 256 § priv aes 256 § access 10
snmp-server user u g v3 auth md5 § priv des §
snmp-server user u g v3 encrypted auth sha § priv 3des §
snmp-server user u network-admin auth md5 § priv § localizedkey
snmp-server user u network-admin auth sha-256 § priv aes-128 § localizedV2key
snmp-server user u auth sha § engineID 1:2:3
snmp-server user u g remote 10.0.0.1 v3 auth sha §
snmp-server mib community-map § context C
snmp mib community-map § context C
snmp-server community 7 §
mpls ldp password fallback §
mpls ldp password fallback 7 §
mpls ldp vrf A password option 1 for 10 7 §
crypto pki token default user-pin §
 etr map-server 10.0.0.1 key §
 ipv4 etr map-server 10.0.0.1 key 0 §
 security static-wep-key encryption 104 ascii 0 § 1
 secret 5 §
 user bob pass §
 frobnicate admin-password §
 frobnicate admin_password §
"password": "§",
"password" : §
<password>§</password>
dialer string §
vacant-message ^C § ^C
rmon event 1 log trap § owner o
tacacs-server key §
tacacs-server key 7 §
tacacs-server host 10.0.0.1 key §
tacacs-server host 10.0.0.1 key 7 "§" port 49 timeout 5
tacacs-server host 10.0.0.1 single-connection key 6 §
radius-server key §
radius-server host 10.0.0.1 auth-port 1812 acct-port 1813 key §
radius-server host 10.0.0.1 key 7 "§" authentication accounting
radius-server host 10.0.0.1 test username u password § idle-time 5
tacacs-server test username u password §
 key §
 key 7 §
 pac key 7 §
 client 10.0.0.1 server-key §
 server-key 7 §
 server-private 10.0.0.1 key §
 server-private 10.0.0.1 timeout 5 key 7 §
 automate-tester username §
ldap-server host 10.0.0.1 rootDN "cn=x" password 7 § port 389
 bind authenticate root-dn cn=admin password §
 key-string §
 key-string 7 §
 key-string 0 §
 key-octet-string § cryptographic-algorithm AES_128_CMAC
 key-octet-string 7 § cryptographic-algorithm AES_256_CMAC
ntp authentication-key 1 md5 §
ntp authentication-key 1 md5 § 7
ntp authentication-key 1 hmac-sha2-256 7 §
 ip ospf authentication-key §
 ip ospf authentication-key 7 §
 ip ospf message-digest-key 1 md5 §
 ip ospf message-digest-key 1 md5 7 §
 area 1 virtual-link 10.0.0.1 authentication-key §
 area 1 virtual-link 10.0.0.1 message-digest-key 1 md5 §
 ipv6 ospf authentication ipsec spi 500 md5 §
 ipv6 ospf authentication ipsec spi 500 sha1 7 §
 ospfv3 authentication ipsec spi 500 sha1 §
 ospfv3 encryption ipsec spi 500 esp aes-cbc 128 § sha1 §
 ipv6 ospf encryption ipsec spi 500 esp 3des § md5 §
 area 0 authentication ipsec spi 500 md5 §
 area 0 encryption ipsec spi 500 esp null sha1 §
 neighbor 10.0.0.1 password §
 neighbor 10.0.0.1 password 7 §
 neighbor PEERS password §
 neighbor 2001:db8::1 password §
 isis password §
 isis password § level-2
 area-password §
 domain-password § authenticate snp validate
ip msdp password peer 10.0.0.1 §
ip msdp password peer 10.0.0.1 7 §
mpls ldp neighbor 10.0.0.1 password §
mpls ldp neighbor vrf A 10.0.0.1 password 7 §
 authentication mode hmac-sha-256 §
 authentication mode hmac-sha-256 7 §
 standby 1 authentication §
 standby 1 authentication text §
 standby 1 authentication md5 key-string §
 standby 1 authentication md5 key-string 7 § timeout 30
 standby authentication §
 vrrp 1 authentication §
 vrrp 1 authentication text §
 vrrp 1 authentication md5 key-string §
 glbp 1 authentication md5 key-string §
 authentication text §
 authentication md5 key-string §
 ip nhrp authentication §
 ip pim hello-authentication ah-md5 §
 tunnel key §
crypto isakmp key § address 10.0.0.1
crypto isakmp key 6 § address 10.0.0.1 255.255.255.0
crypto isakmp key 0 § hostname h.example.com
crypto isakmp key § address 0.0.0.0 no-xauth
 pre-shared-key address 10.0.0.1 key §
 pre-shared-key address 10.0.0.1 255.255.255.0 key 6 §
 pre-shared-key address ipv6 2001:db8::/32 key §
 pre-shared-key hostname h.example.com key §
 pre-shared-key §
 pre-shared-key 6 §
 pre-shared-key local §
 pre-shared-key remote 6 §
 pre-shared-key hex §
 pre-shared-key local hex §
 authentication remote pre-share key §
 authentication local pre-share key 6 §
 set aggressive-mode password §
 group mygroup key §
 group mygroup key 6 §
 set session-key inbound esp 256 cipher § authenticator §
 set session-key outbound ah 256 §
 ppk manual id X key §
key config-key password-encrypt §
key config-key ascii §
 cts credentials id sw1 password §
cts credentials id sw1 password 7 §
 sap pmk § mode-list gcm-encrypt
 ppp chap password 0 §
 ppp chap hostname §
 ppp pap sent-username § password 0 §
 l2tp tunnel password §
 l2tp tunnel password 7 §
vtp password §
vtp password § hidden
vtp password § secret
ip ftp password 7 §
ip ftp username §
ip http client password §
ip http client username §
 security wpa psk set-key ascii 0 §
 security wpa akm psk set-key hex 8 §
 wpa-psk ascii 7 §
event manager environment _password §
key-hash ssh-rsa §
license smart trust idtoken §
 dot1x username u password 0 § secret 0 §
 mgmtuser username u password 0 § secret 0 §
fcsp dhchap password §
fcsp dhchap password 7 § 20:00:00:00:00:00:00:00
snmp-server contact §
snmp-server location §
 description §
 neighbor 10.0.0.1 description §
 remark §
 10 remark §
access-list 10 remark §
ip prefix-list P description §
! §
!§
# §
 action 1.0 cli command "username x password 0 §"
 action 1.0 cli command "enable" pattern "§x9"
 path ftp://user:§@10.0.0.1/backup
 path scp://user:§x@h.example.com//cfg
ip sla 1 password §
 something token §
 something api-key §
 frobnicate secret 0 §
 frobnicate passphrase §
 frobnicate psk §
no username bob password 7 §
no snmp-server community § RO
default enable password §
router1(config)#enable password §
router1#username bob password 0 §
hostname §
username § privilege 15
snmp-server user u auth sha512 § priv §
snmp-server mib community-map x engineid §
snmp-server community encrypted § RO
netconf-yang cisco-ia snmp-community-string §
test aaa group radius bob § legacy
test aaa group tacacs+ bob § new-code
test aaa group radius server 10.0.0.1 bob §
test aaa server radius 10.0.0.1 vrf V bob §
test aaa group radius server 10.0.0.1 auth-port 1812 acct-port 1813 bob § new-code
 address ipv4 10.0.0.1 key 7 §
 user u nthash 7 §
 user u nthash 0 § group g
 license 0 §
 license 7 §
 secret-key §
license smart register idtoken § force
bfd authentication Keyed-SHA1 key-id 1 key §
 bfd authentication Keyed-SHA1 key-id 1 hex-key §
 ip rsvp authentication key §
 ip rsvp authentication key 7 §
 nhrp authentication §
 vrrp 1 authentication text 7 §
 standby 1 authentication 7 §
 encryption key 1 size 40bit §
 encryption key 1 size 128bit 7 § transmit-key
 cellular 0 lte profile create 1 internet chap bob §
   Authorization: Basic §
 fingerprint §
crypto pki import T pkcs12 terminal §
crypto pki import T pkcs12 bootflash:x §
crypto pki export T pem terminal 3des §
crypto key export rsa N pem url nvram: 3des §
crypto key import rsa N pem terminal §
 frobnicate 10.0.0.1 key §
enable sec §
en pass §
username bob priv 15 sec 0 §
username bob p 15 pass §
user bob pass 0 §
 pass §
snmp-s com § ro
snmp-server h 10.0.0.1 §
tacacs-s k §
crypto isa key § addr 10.0.0.1
 key-str 7 §
 neigh 10.0.0.1 pass §
ntp auth 1 md5 §
 stand 1 auth §
vtp pass §
"community": "§",
"key": "§",
<community>§</community>
<key>§</key>
key: §
Community name: §
pass: §
> snmp-server community § RO
12: snmp-server community § RO
r1.cfg:snmp-server community § RO
r1.cfg-12-snmp-server community § RO
%PARSER-5-CFGLOG_LOGGEDCMD: User:bob  logged command:snmp-server community § RO
   3    1        bob@vty0      |snmp-server community § RO
r1/admin# snmp-server community § RO
(config)# snmp-server community § RO
snmp-server community x RO ; ntp authentication-key 1 md5 §
 action 1.0 cli command "snmp-server community § RO"
 cli snmp-server community § RO
alias exec x snmp-server community § RO
 e164 §
 clid network-number §
 call-forward busy §
 speed-dial 1 § label "Bob"
 voicemail §
 dialer-string §
 dialer caller §
 isdn caller §
 connection plar §
 vrrp 1 description §
 action 1.0 syslog msg "§"
 building §
 postal-code §
snmp-server user § g
ip domain name §
ip domain-name §
vtp domain §
`
	.split('\n')
	.filter((form) => form.trim());

const KINDS: [string, string][] = [
	['a word of its own', 'Zq9xkPlant'],
	['a number', '48151623'],
	['a command word', 'multicast'],
	['a hexadecimal string', '0b4c61e7'],
	['a word with odd characters', '^aKPIQ_KJE!P|x<y>;'],
	['a word that starts like an encryption type', '7up-Zq'],
];

describe('a secret in every command form', () => {
	for (const [kind, value] of KINDS) {
		it(`hides ${kind}`, () => {
			for (const form of FORMS) expect(clean(form.replaceAll('§', value)), form).not.toContain(value);
		});
	}

	it('hides it after a prompt, "no", the sign of a comparison or what a terminal adds', () => {
		const starts = ['r1(config)#no ', 'r1(config)# do ', 'default ', '+', '- ', ' --More--         ', ` --More-- ${'\b'.repeat(9)}        ${'\b'.repeat(8)}`, '--More--\r        \r', '\x1b[K', '\u202a'];
		for (const start of starts) for (const form of ['snmp-server community § RO', 'enable password §', 'neighbor 10.0.0.1 password 7 §', 'username bob secret §']) expect(clean(start + form.replace('§', 'multicast')), start + form).not.toContain('multicast');
	});

	it('reads "key" as a number or a list where it is one, in commands that hold no secret', () => {
		for (const line of ['ip ospf authentication key-chain default', 'crypto key generate rsa modulus 2048', 'crypto pki export default pem terminal', 'authentication pre-share', 'authentication remote pre-share', 'pass', 'pass log', 'ppp authentication chap callin', 'key config-key password-encrypt', 'password strength-check', 'snmp-server enable traps snmp authentication linkdown', 'set community 65000:1 additive', 'aaa authentication enable default group tacacs+ enable'])
			expect(clean(line)).toBe(line);
	});

	it('hides the rest of a secret that the terminal broke over two lines, and points at it', () => {
		const { lines, checks } = new Sanitizer().run(`snmp-server user u network-admin auth md5 0x${'12'.repeat(11)} priv 0x12345678\n90123456789012 localizedkey\ninterface Vlan1`, DEFAULTS);
		expect(outputText(lines)).toBe('snmp-server user user-1 network-admin auth md5 <removed> priv <removed>\n<removed> localizedkey\ninterface Vlan1');
		expect(checks.map((c) => [c.kind, c.lines])).toContainEqual(['secret', [2]]);
	});

	it('hides a password that is also the user name', () => {
		expect(clean('username guest privilege 15 secret guest')).toBe('username user-1 privilege 15 secret <removed>');
		expect(clean('username 001122334455 password 0 001122334455')).toBe('username user-1 password 0 <removed>');
	});

	it('hides a password without a word before it under HSRP on NX-OS', () => {
		expect(clean('interface Vlan1\n hsrp 1\n  authentication multicast\ninterface Gi1\n authentication open')).toBe('interface Vlan1\n hsrp 1\n  authentication <removed>\ninterface Gi1\n authentication open');
	});

	it('hides what follows a word such as "password" in a description that is kept', () => {
		expect(clean('interface Vlan1\n description to core, password multicast', { ...DEFAULTS, text: false })).toBe('interface Vlan1\n description to core, password <removed>');
	});

	it('leaves lines that name a key or a password but hold none', () => {
		for (const line of ['ntp server 10.0.0.1 key 5 prefer', 'ntp server 10.0.0.1 key 7 source Loopback0', 'ntp server 10.0.0.1 key 1234', 'cts sxp connection peer 10.0.0.1 password default mode local', 'mpls ldp password required for 10']) expect(clean(line, { ...DEFAULTS, addresses: false })).toBe(line);
	});

	it('hides every word of a secret with spaces, where the command ends with it', () => {
		const spaced = FORMS.filter((form) => /(password|secret|key|key-string|key-string 7|ascii|location|contact|description|remark) §$/.test(form));
		expect(spaced.length).toBeGreaterThan(40);
		for (const form of spaced) {
			const out = clean(form.replaceAll('§', 'multicast Zq9x unicast 48151623'));
			for (const word of ['multicast', 'Zq9x', 'unicast', '48151623']) expect(out, form).not.toContain(word);
		}
	});

	it('hides it with extra spaces and tabs, and in capitals', () => {
		for (const form of FORMS) {
			expect(clean(form.replaceAll('§', '48151623').replace(/(?<=\S) /g, ' \t ')), form).not.toContain('48151623');
			if (!/:\/\//.test(form)) expect(clean(form.toUpperCase().replaceAll('§', '48151623')), form).not.toContain('48151623');
		}
	});

	it('hides it with names, addresses and descriptions kept', () => {
		const kept = { ...DEFAULTS, names: false, addresses: false, text: false };
		for (const form of FORMS.filter((f) => !/(^!|^#|description|remark|hostname|username §|user §|domain|contact|location|pattern|msg)/.test(f))) expect(clean(form.replaceAll('§', '48151623'), kept), form).not.toContain('48151623');
	});
});
