// The tools that do what a generic calculator site or a chat answer cannot. The home page lists
// them in this order with what each does, a few lines of its sample (what the tool prints for its
// own example, the lines linking to it) and what it follows; the tools index shows one line of
// it after "prints", linking to the example. tests/featured.test.ts runs every example through the tool's engine
// and compares, so a sample cannot drift from what the tool does. When an example or an engine
// changes, update the sample here with it.

export type Tone = 'ok' | 'warn' | 'bad';

export interface SampleRow {
	// A line of configuration or output, in monospace.
	code?: string;
	// What the tool says about the line above it (or, with `code`, about the same line).
	note?: string;
	tone?: Tone;
	// A line the visitor gives the tool, shown fainter than what the tool answers.
	input?: boolean;
}

export interface Featured {
	href: string;
	// What the tool does, in plain words a learner can follow, on the home page.
	does: string;
	// What it follows, on the home page after "Follows". Keep both true: they are claims about the tool.
	follows: string;
	// The tool's output for its example, pinned word for word by tests/featured.test.ts.
	rows: SampleRow[];
	// The rows the home page shows under the tool's name, by their place in `rows` (at most
	// MAX_HOME_ROWS, in order): a line of what the tool prints, so the list shows output, not only
	// what the tool is said to do. They are rows of the sample, so tests/featured.test.ts pins them too.
	home: number[];
	// The row the tools index shows after "prints", by its place in `rows`: one thing the tool
	// prints for its example (never a line the visitor gives it), linking to the example.
	listed: number;
	// The query string that opens this example on the tool's page.
	example: string;
}

export const FEATURED: Featured[] = [
	{
		href: '/tools/acl-analyzer/',
		does: 'Finds the lines in an access list or prefix-list that can never match, and says why.',
		follows: 'Cisco’s IOS-XE and NX-OS access-list and prefix-list documentation, every finding cross-checked by brute force',
		rows: [
			{ code: '40 permit tcp any any established' },
			{ code: '131 permit object-group MAIL any host 192.0.2.25' },
			{ code: '132 permit tcp any host 192.0.2.25 eq smtp' },
			{ note: 'Redundant. Never matches: seqs 40 and 131 already permit all of its traffic.', tone: 'warn' },
			{ code: '133 permit tcp object-group VENDORS host 192.0.2.30 eq 22' },
			{ note: 'Not analyzed. Object group “VENDORS” is not in the pasted configuration. Paste the group too.' },
		],
		home: [2, 3],
		// The line, with its finding's word beside it on the index: the note alone says "its".
		listed: 2,
		example: '?example=complex',
	},
	{
		href: '/tools/route-policy/',
		does: 'Shows which part of a route-map decides a BGP route, and what the route leaves with.',
		follows: 'Cisco’s IOS-XE and NX-OS configuration guides for route-maps',
		rows: [
			{ code: '198.51.100.0/24 path 65010 community 65010:1', input: true },
			{ note: 'Sequence 30 permits the route.', tone: 'ok' },
			{ code: 'set local-preference 200' },
			{ code: 'set community 65000:100 additive' },
			{ code: '0.0.0.0/0 path 65010', input: true },
			{ note: 'Sequence 10 is a deny.', tone: 'bad' },
		],
		home: [0, 1],
		listed: 1,
		example: '?example=simple',
	},
	{
		href: '/tools/bgp-best-path/',
		does: 'Says which BGP path the router picks, and why each other path lost.',
		follows: 'Cisco’s BGP best-path and MED documents for IOS-XE, and the Nexus 9000 routing guide for NX-OS',
		rows: [
			{ code: '64500 64510', input: true },
			{ code: '192.0.2.2 from 192.0.2.2 (192.0.2.2)', input: true },
			{ code: 'Origin IGP, metric 10, localpref 100, valid, external, best', input: true },
			{ note: 'Path 4 is the best path.', tone: 'ok' },
			{ note: 'Path 2 loses to path 4 at MED: MED 10 against MED 50.' },
			{ note: 'Path 3 loses to path 4 at AS path length: AS path length 2 against AS path length 3.' },
			{ note: 'Path 6 loses to path 4 at local preference: local preference 100 against local preference 80.' },
		],
		home: [3, 4],
		listed: 4,
		example: '?example=simple',
	},
	{
		href: '/tools/config-references/',
		does: 'Finds objects a config uses but never defines, names it misspells, and objects it never uses.',
		follows: 'Cisco’s IOS-XE and NX-OS command forms for each kind of object, and NX-OS VXLAN EVPN mappings',
		rows: [
			{ code: 'ip access-group Guest-In in', input: true },
			{ note: 'IPv4 ACL Guest-In is not defined, but GUEST-IN is (line 9).', tone: 'bad' },
			{ code: 'match ip address DEFAULT-ONLY', input: true },
			{ note: 'This line needs an IPv4 ACL, but DEFAULT-ONLY is an IPv4 prefix-list (line 16).', tone: 'bad' },
			{ code: 'ip access-list extended OLD-VENDOR', input: true },
			{ note: 'Nothing in this configuration uses IPv4 ACL OLD-VENDOR.', tone: 'warn' },
		],
		home: [0, 1],
		listed: 1,
		example: '?example=simple',
	},
	{
		href: '/tools/config-remediation/',
		does: 'Writes the commands that turn the running config into the one you want, and the ones to undo them.',
		follows: 'Cisco’s IOS-XE and NX-OS command forms, and Ansible’s modules and hier_config for changing users and vty lines',
		rows: [
			{ code: 'interface GigabitEthernet0/0/0' },
			{ code: ' no ip verify unicast source reachable-via rx' },
			{ note: 'No rule is known for removing this command, so the tool put "no" before the whole line, the usual form. Check it.', tone: 'warn' },
			{ code: 'interface GigabitEthernet0/0/1.30' },
			{ code: ' no ip helper-address 10.20.1.10' },
			{ code: ' ip helper-address 10.20.1.20' },
			{ code: ' no shutdown' },
		],
		home: [3, 4, 5],
		listed: 4,
		example: '?example=simple',
	},
	{
		href: '/tools/automation-playground/',
		does: 'Fills in a config template for each device from your variables, as Ansible would.',
		follows: 'Jinja2 and Ansible, wherever they differ from Nunjucks',
		rows: [
			{ code: '{% set announce = networks | cidr_merge %}', input: true },
			{ code: 'permit {{ prefix }}', input: true },
			{ note: 'edge-rtr-01, edge-rtr-02', tone: 'ok' },
			{ code: 'ip prefix-list ANNOUNCE seq 10 permit 198.51.100.0/24' },
			{ code: 'ip prefix-list ANNOUNCE seq 20 permit 203.0.113.0/24' },
		],
		home: [0, 3],
		listed: 3,
		example: '?example=ios-bgp',
	},
	{
		href: '/tools/capture/',
		does: 'Writes the commands to capture exactly the traffic you describe, on a Cisco device or Linux.',
		follows: 'Cisco’s capture documents, tcpdump and Wireshark, with exact filters',
		rows: [
			{ note: 'Cisco IOS-XE' },
			{ code: ' permit tcp host 192.0.2.10 host 198.51.100.20 eq 443' },
			{ code: ' permit tcp host 198.51.100.20 eq 443 host 192.0.2.10' },
			{ note: 'Linux tcpdump' },
			{
				code: "sudo timeout 60 tcpdump -i eth0 -nn -s 0 -w CAP.pcap 'ip and tcp and ((src host 192.0.2.10 and dst host 198.51.100.20 and dst port 443) or (src host 198.51.100.20 and src port 443 and dst host 192.0.2.10))'",
			},
		],
		home: [0, 1, 2],
		listed: 1,
		example: '?example=simple',
	},
	{
		href: '/tools/packet/',
		does: 'Decodes captured packets header by header, and explains how each layer leads to the next, tunnels included.',
		follows: 'the RFCs and IEEE 802 standards for each header, with lengths and checksums checked in the bytes',
		rows: [
			{ code: 'Ethernet › IPv4 › UDP › VXLAN 10100 › Ethernet › IPv4 › ICMP' },
			{ note: 'The outer addresses, 198.51.100.1 → 198.51.100.2, are the tunnel’s two ends, the VTEPs.' },
			{ note: 'VNI 10100 names the segment the inner frame belongs to.' },
		],
		home: [0, 1, 2],
		listed: 0,
		example: '?example=vxlan',
	},
];
