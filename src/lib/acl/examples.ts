// Sample configurations for the ACL and prefix-list analyzer: a simple one to start with, and a
// complex one in which each tricky line shows one behavior. Their remarks say what to expect, and
// tests/acl.test.ts checks every line's finding, so the samples cannot drift from what they claim.
// Addresses are from documentation ranges; the names are made up.

export const SAMPLE_CONFIG = `! Internet edge router, IOS-XE

ip access-list extended INTERNET-IN
 remark Web server: several ports on one line (www is port 80)
 10 permit tcp any host 192.0.2.10 eq www 443
 remark Already permitted by line 10
 20 permit tcp any host 192.0.2.10 eq 80
 remark Blocking an attacker after the permit: it never takes effect
 30 deny tcp host 203.0.113.66 host 192.0.2.10 eq 443 log
 remark Return traffic for sessions started inside
 40 permit tcp any any established
 remark DNS from two halves of the resolver range; line 70 would also permit each
 50 permit udp 198.51.100.0 0.0.0.127 host 192.0.2.53 eq domain
 60 permit udp 198.51.100.128 0.0.0.127 host 192.0.2.53 eq domain
 remark Covered only by lines 50 and 60 together, so only one side can be removed
 70 permit udp 198.51.100.0 0.0.0.255 host 192.0.2.53 eq domain
 remark One partner host, then its whole subnet with the same result
 80 permit tcp host 198.51.100.5 host 192.0.2.40 eq 8443
 90 permit tcp 198.51.100.0 0.0.0.255 host 192.0.2.40 eq 8443
 remark Host bits set by mistake: this is all of 198.51.100.0/24, not one host
 100 permit tcp 198.51.100.77 0.0.0.255 host 192.0.2.20 eq 22
 remark SSH only in the maintenance window, then denied and logged
 110 permit tcp 203.0.113.0 0.0.0.255 host 192.0.2.20 eq 22 time-range MAINTENANCE
 120 deny tcp any host 192.0.2.20 eq 22 log
 remark Partner networks from an object group, defined further down
 130 permit tcp object-group PARTNERS host 192.0.2.30 eq 443
 remark A service group in place of the protocol: SMTP, submission and IMAPS
 131 permit object-group MAIL any host 192.0.2.25
 remark Already permitted by line 131 through the MAIL group
 132 permit tcp any host 192.0.2.25 eq smtp
 remark VENDORS is not in this configuration, so this line is not analyzed
 133 permit tcp object-group VENDORS host 192.0.2.30 eq 22
 remark ICMP: packet-too-big is one of the unreachable messages
 140 permit icmp any any echo-reply
 150 permit icmp any any unreachable
 160 permit icmp any any packet-too-big
 170 permit icmp any any time-exceeded
 remark No sequence number, so the router numbers it 180
 permit udp any host 192.0.2.53 eq ntp
 remark Explicit final deny, kept for its hit counter and log
 1000 deny ip any any log
 remark Added after the final deny: never matches
 1010 permit tcp any host 192.0.2.50 eq 3389

! Object groups can come after the ACLs that use them.
! In an IOS network group the second address is a netmask, not a wildcard:
! "10.99.0.0 0.0.255.255" is refused by the router and left out of PARTNER-LABS.
object-group network PARTNERS
 description Partner networks
 host 198.51.100.5
 203.0.113.0 255.255.255.0
 group-object PARTNER-LABS
object-group network PARTNER-LABS
 range 192.0.2.200 192.0.2.215
 10.99.0.0 0.0.255.255
object-group service MAIL
 tcp eq smtp
 tcp eq 587
 tcp eq 993

! Who may log in to the router
access-list 10 remark Management network
access-list 10 permit 10.10.0.0 0.0.255.255
access-list 10 remark Already inside 10.10.0.0/16
access-list 10 permit 10.10.5.0 0.0.0.255
access-list 10 remark Non-contiguous wildcard: the .1 gateway in every 10.20.x.0/24
access-list 10 permit 10.20.0.1 0.0.255.0
access-list 10 deny any log

! IPv6 inbound
ipv6 access-list INTERNET-IN-V6
 sequence 10 permit tcp any host 2001:db8:100::10 eq 443
 remark A bad network is denied, but only after line 10 lets it reach the web server
 sequence 20 deny ipv6 2001:db8:bad::/48 any
 remark Inside line 20's /48, and line 10 comes first: never matches
 sequence 25 deny ipv6 host 2001:db8:bad::1 any
 sequence 30 permit icmp any any echo-reply
 remark A final deny carried over from IPv4: it also blocks neighbor discovery
 sequence 40 deny ipv6 any any log

! Routes accepted from a customer
! seq 5 denies the default route only: without ge or le, a line matches its exact length.
! seq 25 is meant to accept one customer network, but seq 20 has already denied it.
! seq 45 is covered only by seq 35 and 40 together.
! seq 55 is rejected by IOS-XE: ge must be greater than the prefix length.
! The last line has no seq, so it is numbered 60, and has host bits set.
ip prefix-list CUSTOMER-IN seq 5 deny 0.0.0.0/0
ip prefix-list CUSTOMER-IN seq 10 deny 10.0.0.0/8 le 32
ip prefix-list CUSTOMER-IN seq 15 deny 172.16.0.0/12 le 32
ip prefix-list CUSTOMER-IN seq 20 deny 192.168.0.0/16 le 32
ip prefix-list CUSTOMER-IN seq 25 permit 192.168.50.0/24
ip prefix-list CUSTOMER-IN seq 30 permit 198.51.100.0/24 le 25
ip prefix-list CUSTOMER-IN seq 35 permit 203.0.113.0/25 le 27
ip prefix-list CUSTOMER-IN seq 40 permit 203.0.113.128/25 le 27
ip prefix-list CUSTOMER-IN seq 45 permit 203.0.113.0/24 ge 25 le 26
ip prefix-list CUSTOMER-IN seq 50 deny 10.20.0.0/16 le 24
ip prefix-list CUSTOMER-IN seq 55 permit 192.0.2.0/24 ge 24
ip prefix-list CUSTOMER-IN permit 100.64.1.1/16

ipv6 prefix-list CUSTOMER-IN-V6 seq 10 permit 2001:db8:1000::/36 le 48
ipv6 prefix-list CUSTOMER-IN-V6 seq 20 permit 2001:db8:1000::/40 le 44
`;

// Packets and routes worth trying on the sample, each showing something the findings alone do not.
export interface SampleTry {
	list: string;
	description: string;
	packet?: { protocol: number; src: string; dst: string; sport?: number; dport?: number; icmpType?: number; icmpCode?: number; established?: boolean; dscp?: number; cos?: number | 'untagged' };
	route?: string;
}

export const SAMPLE_TRIES: SampleTry[] = [
	{
		list: 'INTERNET-IN',
		description: 'The blocked attacker still reaches the web server: line 10 permits it before line 30 denies it.',
		packet: { protocol: 6, src: '203.0.113.66', dst: '192.0.2.10', sport: 51000, dport: 443 },
	},
	{
		list: 'INTERNET-IN',
		description: 'SSH in the maintenance window: line 110 decides only while the time range is active; otherwise line 120 denies it.',
		packet: { protocol: 6, src: '203.0.113.9', dst: '192.0.2.20', sport: 51000, dport: 22 },
	},
	{
		list: 'INTERNET-IN',
		description: 'A path MTU message (ICMP 3/4) is permitted by line 150, as one of the unreachable messages.',
		packet: { protocol: 1, src: '203.0.113.1', dst: '192.0.2.10', icmpType: 3, icmpCode: 4 },
	},
	{
		list: 'INTERNET-IN',
		description: 'IMAPS to the mail server is permitted by line 131, through the MAIL service group.',
		packet: { protocol: 6, src: '203.0.113.7', dst: '192.0.2.25', sport: 51000, dport: 993 },
	},
	{
		list: 'INTERNET-IN-V6',
		description: 'A neighbor solicitation meets the explicit deny at line 40 before the hidden neighbor discovery permits.',
		packet: { protocol: 58, src: 'fe80::1', dst: 'ff02::1:ff00:10', icmpType: 135, icmpCode: 0 },
	},
	{
		list: 'CUSTOMER-IN',
		description: 'A /26 is not accepted: "198.51.100.0/24 le 25" stops at /25.',
		route: '198.51.100.64/26',
	},
	{
		list: 'CUSTOMER-IN',
		description: 'The customer network meant to be permitted at seq 25 is denied at seq 20.',
		route: '192.168.50.0/24',
	},
];

// A short sample to start with: one finding of each common kind, easy to read in one go.
export const SIMPLE_CONFIG = `! A small office router, IOS-XE

ip access-list extended OFFICE-IN
 remark Web and mail to our servers
 10 permit tcp any host 192.0.2.10 eq 443
 20 permit tcp any host 192.0.2.25 eq smtp
 remark Block a known bad host: too late, line 10 already permits it
 30 deny tcp host 203.0.113.66 host 192.0.2.10 eq 443
 remark The same as line 10
 40 permit tcp any host 192.0.2.10 eq 443
 remark Return traffic for sessions started inside
 50 permit tcp any any established
 60 deny ip any any log

! Routes accepted from the ISP: only a default route
ip prefix-list FROM-ISP seq 10 permit 0.0.0.0/0
ip prefix-list FROM-ISP seq 20 deny 0.0.0.0/0
`;

export const SIMPLE_TRIES: SampleTry[] = [
	{
		list: 'OFFICE-IN',
		description: 'The bad host still reaches the web server: line 10 permits it before line 30 can deny it.',
		packet: { protocol: 6, src: '203.0.113.66', dst: '192.0.2.10', sport: 51000, dport: 443 },
	},
	{
		list: 'OFFICE-IN',
		description: 'SSH to the web server is not permitted, so the final deny logs and drops it.',
		packet: { protocol: 6, src: '198.51.100.20', dst: '192.0.2.10', sport: 51000, dport: 22 },
	},
	{
		list: 'FROM-ISP',
		description: 'The default route is accepted by seq 10.',
		route: '0.0.0.0/0',
	},
	{
		list: 'FROM-ISP',
		description: 'Any other route meets no line, so the implicit deny drops it.',
		route: '198.51.100.0/24',
	},
];

export interface Sample {
	id: string;
	title: string;
	config: string;
	tries: SampleTry[];
}

export const SAMPLES: Sample[] = [
	{ id: 'simple', title: 'Simple sample', config: SIMPLE_CONFIG, tries: SIMPLE_TRIES },
	{ id: 'complex', title: 'Complex sample', config: SAMPLE_CONFIG, tries: SAMPLE_TRIES },
];

// The access list the home page analyzes live: OFFICE-IN from the simple sample, without its
// remarks, plus seq 25, which uses an object group the paste does not hold, so the page shows the
// analyzer saying what it cannot analyze. tests/home.test.ts pins its three findings, so update
// both together.
export const HOME_ACL = `ip access-list extended OFFICE-IN
 10 permit tcp any host 192.0.2.10 eq 443
 20 permit tcp any host 192.0.2.25 eq smtp
 25 permit tcp object-group VENDORS any eq 22
 30 deny tcp host 203.0.113.66 host 192.0.2.10 eq 443
 40 permit tcp any host 192.0.2.10 eq 443
 50 permit tcp any any established
 60 deny ip any any log`;
