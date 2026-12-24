// Sample configurations for the route policy simulator, each with routes to try. The tests run
// every try and pin its result, so when a sample or the engine changes, update the descriptions,
// the tries and the tests together.

export interface PolicyTry {
	map: string;
	description: string;
	// A route line, as the "Several routes" box reads it.
	route: string;
}

export interface PolicySample {
	id: string;
	config: string;
	tries: PolicyTry[];
}

// Inbound from a customer, with two findings: a sequence that seq 30 shadows, and a prefix-list
// that nothing uses.
export const SIMPLE_POLICY = `! Customer edge, IOS-XE: what to accept from customer AS 65010
ip prefix-list CUSTOMER-NETS seq 5 permit 198.51.100.0/22 le 24
ip prefix-list BOGONS seq 5 permit 0.0.0.0/0
ip prefix-list BOGONS seq 10 permit 10.0.0.0/8 le 32
ip prefix-list BOGONS seq 15 permit 192.168.0.0/16 le 32
ip prefix-list OLD-CUSTOMER seq 5 permit 192.0.2.0/24
ip as-path access-list 10 permit ^65010(_65010)*$
ip community-list standard BACKUP permit 65000:80
!
route-map FROM-CUSTOMER deny 10
 description Never accept a default route or private space
 match ip address prefix-list BOGONS
route-map FROM-CUSTOMER permit 20
 description Backup paths, marked by the customer
 match ip address prefix-list CUSTOMER-NETS
 match as-path 10
 match community BACKUP
 set local-preference 80
route-map FROM-CUSTOMER permit 30
 match ip address prefix-list CUSTOMER-NETS
 match as-path 10
 set local-preference 200
 set community 65000:100 additive
route-map FROM-CUSTOMER permit 40
 description Left over from an older policy
 match ip address prefix-list CUSTOMER-NETS
 match as-path 10
 set local-preference 150
`;

export const SIMPLE_TRIES: PolicyTry[] = [
	{ map: 'FROM-CUSTOMER', description: 'A customer route: accepted, preferred and tagged', route: '198.51.100.0/24 path 65010 community 65010:1' },
	{ map: 'FROM-CUSTOMER', description: 'Prepended by the customer: still their path', route: '198.51.101.0/24 path 65010 65010 65010' },
	{ map: 'FROM-CUSTOMER', description: 'Marked as a backup path', route: '198.51.100.0/23 path 65010 community 65000:80' },
	{ map: 'FROM-CUSTOMER', description: 'Too specific for the prefix-list', route: '198.51.100.0/25 path 65010' },
	{ map: 'FROM-CUSTOMER', description: 'Learned by the customer from someone else', route: '198.51.100.0/24 path 65010 64999' },
	{ map: 'FROM-CUSTOMER', description: 'A default route', route: '0.0.0.0/0 path 65010' },
];

// Outbound to transit, where each tricky line shows one behavior.
export const COMPLEX_POLICY = `! Internet edge, IOS-XE: routes sent to transit providers
ip prefix-list OURS seq 5 permit 203.0.113.0/24
ip prefix-list OURS seq 10 permit 198.51.100.0/22 le 24
ipv6 prefix-list OURS6 seq 5 permit 2001:db8::/32 le 48
ip as-path access-list 1 permit ^$
ip as-path access-list 2 permit ^65010_
ip community-list standard NO-TRANSIT permit 65000:666
ip community-list standard PREPEND-2 permit 65000:2
!
route-map TO-TRANSIT deny 5
 description Customers can keep a route off transit
 match community NO-TRANSIT
route-map TO-TRANSIT permit 10
 description Our address space: reset the MED, then check for prepends
 match ip address prefix-list OURS
 set metric 0
 continue 30
route-map TO-TRANSIT permit 20
 description Customer routes (skipped by the continue above)
 match as-path 2
 set community none
route-map TO-TRANSIT permit 30
 description Prepend twice when asked to
 match community PREPEND-2
 set as-path prepend 65000 65000
 set community none
route-map TO-TRANSIT permit 40
 description Routes this router originates
 match as-path 1
route-map TO-TRANSIT deny 50
 description Nothing else
!
route-map TO-TRANSIT-V6 permit 10
 match ipv6 address prefix-list OURS6
 set as-path prepend last-as 1
 set ipv6 next-hop 2001:db8:ffff::1
route-map TO-TRANSIT-V6 permit 20
 match ipv6 address prefix-list CUSTOMERS6
`;

export const COMPLEX_TRIES: PolicyTry[] = [
	{ map: 'TO-TRANSIT', description: 'Our own route: continue to 30, then permitted by 40', route: '203.0.113.0/24 med 50' },
	{ map: 'TO-TRANSIT', description: 'Our own route, asked to be prepended', route: '203.0.113.0/24 community 65000:2 med 50' },
	{ map: 'TO-TRANSIT', description: 'A customer route inside OURS: continue skips 20, so 50 denies it', route: '198.51.101.0/24 path 65010' },
	{ map: 'TO-TRANSIT', description: 'A customer route outside OURS', route: '192.0.2.0/24 path 65010 community 65010:5' },
	{ map: 'TO-TRANSIT', description: 'A customer route kept off transit', route: '192.0.2.0/24 path 65010 community 65000:666' },
	{ map: 'TO-TRANSIT', description: 'Someone else’s route', route: '8.8.8.0/24 path 15169' },
	{ map: 'TO-TRANSIT-V6', description: 'IPv6: prepend the neighbor AS and change the next hop', route: '2001:db8:100::/48 path 65010 nh 2001:db8:1::10' },
	{ map: 'TO-TRANSIT-V6', description: 'IPv6: a prefix-list that is not defined', route: '2a00:1450::/32 path 65010' },
];

export const POLICY_SAMPLES: PolicySample[] = [
	{ id: 'simple', config: SIMPLE_POLICY, tries: SIMPLE_TRIES },
	{ id: 'complex', config: COMPLEX_POLICY, tries: COMPLEX_TRIES },
];
