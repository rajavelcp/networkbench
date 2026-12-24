// The QoS policy analyzer's samples, with packets worth trying on each. Made up, with
// documentation addresses. tests/qos-examples.test.ts pins every finding and every try, so change
// a sample, its tries and the test together.
import type { Hardware } from './checks';

export interface QosTry {
	policy: string;
	description: string;
	packet: {
		protocol: number;
		src: string;
		dst: string;
		sport?: number;
		dport?: number;
		icmpType?: number;
		icmpCode?: number;
		dscp?: number;
		cos?: number | 'untagged';
	};
}

export interface QosSample {
	id: 'simple' | 'complex';
	config: string;
	// For IOS-XE, the platform family the checks follow.
	hardware?: Hardware;
	tries: QosTry[];
}

// A WAN edge: one finding of each kind.
const SIMPLE = `! A WAN edge router, IOS-XE

ip access-list extended VOICE-SIGNALING
 permit tcp any any eq 5060
 permit udp any any eq 5060
ip access-list extended CRITICAL-DATA
 permit tcp any 192.0.2.0 0.0.0.255 eq 443
 permit tcp any host 192.0.2.25 eq 1433

class-map match-any VOICE
 match dscp ef
class-map match-any SIGNALING
 match dscp cs3
 match access-group name VOICE-SIGNALING
class-map match-any LEGACY-VOICE
 match ip dscp ef
class-map match-any VIDEO
 match dscp af41 af42 af43
 match dscp af41
class-map match-any INTERACTIVE-VIDEO
 match dscp af41
class-map match-any STREAMING-VIDEO
 match dscp cs4
class-map match-all CRITICAL
 match access-group name CRITICAL-DATA
 match dscp af21
class-map match-all SCAVENGER
 match dscp cs1
 match dscp af11
class-map match-any BULK
 match access-group name BULK-DATA

policy-map VIDEO-SPLIT
 class INTERACTIVE-VIDEO
  bandwidth remaining percent 70
 class STREAMING-VIDEO
  bandwidth remaining percent 30
policy-map WAN-EDGE
 class VOICE
  priority percent 10
 class SIGNALING
  bandwidth percent 2
 class LEGACY-VOICE
  priority percent 5
 class VIDEO
  bandwidth percent 30
  service-policy VIDEO-SPLIT
 class CRITICAL
  bandwidth percent 25
 class SCAVENGER
  bandwidth percent 1
 class BULK
  bandwidth percent 10
 class class-default
  fair-queue
policy-map WAN-SHAPE
 class class-default
  shape average 100000000
  service-policy WAN-EDGE

interface GigabitEthernet0/0/1
 description WAN, 100 Mb/s from the provider
 service-policy output WAN-SHAPE
`;

// A data center leaf: NX-OS reads match-all as match-any, and a deny line in a QoS ACL as a match.
const COMPLEX = `! A data center leaf, NX-OS: ingress classification

ip access-list STORAGE
  10 permit tcp 198.51.100.0/24 any eq 3260
  20 permit tcp 198.51.100.0/24 eq 3260 any
ipv6 access-list STORAGE-V6
  10 permit tcp 2001:db8:100::/48 any eq 3260
ip access-list MGMT-CRITICAL
  10 permit tcp any any eq 22
  20 permit udp any any eq 161
  30 deny ip any any
ip access-list BACKUP
  10 permit tcp any any eq 10000

class-map type qos match-any NETWORK-CONTROL
  match precedence 6-7
  match cos 6-7
class-map type qos match-any VOICE
  match dscp 46
  match cos 5
class-map type qos match-all VIDEO
  match dscp 34
  match cos 4
class-map type qos match-any STORAGE
  match access-group name STORAGE
  match access-group name STORAGE-V6
class-map type qos match-any MGMT
  match access-group name MGMT-CRITICAL
class-map type qos match-any BACKUP
  match access-group name BACKUP
class-map type qos match-any CRITICAL-DATA
  match dscp af21, af22, af23, af31

policy-map type qos LEAF-IN
  class NETWORK-CONTROL
    set qos-group 6
  class VOICE
    set qos-group 5
  class VIDEO
    set qos-group 4
  class STORAGE
    set qos-group 3
  class MGMT
    set qos-group 2
  class BACKUP
    set qos-group 1
    police cir 2 gbps conform transmit violate drop
  class CRITICAL-DATA
    set qos-group 1

interface Ethernet1/1
  description To a server
  service-policy type qos input LEAF-IN
`;

export const QOS_SAMPLES: QosSample[] = [
	{
		id: 'simple',
		config: SIMPLE,
		hardware: 'router',
		tries: [
			{
				policy: 'WAN-EDGE',
				description: 'Voice marked EF is in VOICE; LEGACY-VOICE, after it, never gets a packet.',
				packet: { protocol: 17, src: '192.0.2.50', dst: '198.51.100.10', sport: 20000, dport: 30000, dscp: 46 },
			},
			{
				policy: 'WAN-EDGE',
				description: 'Unmarked SIP is in SIGNALING through its access list.',
				packet: { protocol: 6, src: '192.0.2.50', dst: '198.51.100.10', sport: 51000, dport: 5060, dscp: 0 },
			},
			{
				policy: 'WAN-EDGE',
				description: 'AF42 video is in VIDEO, then in VIDEO-SPLIT’s class-default.',
				packet: { protocol: 17, src: '192.0.2.60', dst: '198.51.100.20', sport: 40000, dport: 40000, dscp: 36 },
			},
			{
				policy: 'WAN-EDGE',
				description: 'HTTPS to the data center marked AF21 is in CRITICAL: its access list and its DSCP both match.',
				packet: { protocol: 6, src: '203.0.113.7', dst: '192.0.2.10', sport: 51000, dport: 443, dscp: 18 },
			},
			{
				policy: 'WAN-EDGE',
				description: 'The same HTTPS unmarked ends in class-default, but BULK might take it first, as its access list is missing.',
				packet: { protocol: 6, src: '203.0.113.7', dst: '192.0.2.10', sport: 51000, dport: 443, dscp: 0 },
			},
			{
				policy: 'WAN-SHAPE',
				description: 'Through the shaper: class-default, then WAN-EDGE’s VOICE.',
				packet: { protocol: 17, src: '192.0.2.50', dst: '198.51.100.10', sport: 20000, dport: 30000, dscp: 46 },
			},
		],
	},
	{
		id: 'complex',
		config: COMPLEX,
		tries: [
			{
				policy: 'LEAF-IN',
				description: 'A CoS 4 frame with DSCP 0 is in VIDEO: on NX-OS its match-all works as match-any.',
				packet: { protocol: 6, src: '203.0.113.5', dst: '192.0.2.10', sport: 51000, dport: 80, dscp: 0, cos: 4 },
			},
			{
				policy: 'LEAF-IN',
				description: 'A backup stream is in MGMT, by the deny line that ends MGMT-CRITICAL.',
				packet: { protocol: 6, src: '203.0.113.5', dst: '192.0.2.40', sport: 51000, dport: 10000, dscp: 0, cos: 0 },
			},
			{
				policy: 'LEAF-IN',
				description: 'iSCSI from the storage network is in STORAGE.',
				packet: { protocol: 6, src: '198.51.100.20', dst: '192.0.2.30', sport: 51000, dport: 3260, dscp: 0, cos: 0 },
			},
			{
				policy: 'LEAF-IN',
				description: 'IPv6 web traffic ends in class-default, as MGMT-CRITICAL is an IPv4 access list; NETWORK-CONTROL might take it first, as no document says what precedence means for IPv6.',
				packet: { protocol: 6, src: '2001:db8:200::5', dst: '2001:db8:300::10', sport: 51000, dport: 443, dscp: 0, cos: 0 },
			},
			{
				policy: 'LEAF-IN',
				description: 'Untagged SSH ends in MGMT, but the three classes with “match cos” might take it first: no document says what an untagged frame matches there.',
				packet: { protocol: 6, src: '203.0.113.5', dst: '192.0.2.10', sport: 51000, dport: 22, dscp: 0, cos: 'untagged' },
			},
		],
	},
];
