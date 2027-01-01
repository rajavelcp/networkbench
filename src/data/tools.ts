// The pages under /tools, grouped as they appear on the tools index. Keywords are extra words
// the index search matches, for people who search by protocol or task rather than tool name.
// `short` is the one line under the title in the index's list, where `text` does not fit; `text`
// is shown there while searching, on the tool's page and in its preview image. `takes` says, in
// the mono type under `short`, what the visitor gives the tool. The groups are in
// the order the index lists them: the workbench tools first, the reference and lookup tools after.
//
// `source` is the sentence after "Runs in your browser" (or the services a tool queries) under its
// title, naming where its answers come from: the documents it follows, what it adds to the
// services named before it, or the arithmetic alone; never what the tool does or how it is tested.
// The home page, the tools index and About promise one on every tool page, so the Tool layout
// refuses a tool without one and tests/featured.test.ts keeps them short. `sourceRef` is the id of
// the page's own section on its sources, which the sentence then links to (opening its fold).
// Keep it true: it is a claim about the tool, like `lookup`.
//
// `lookup` names the outside services a tool sends queries to, for the label on the tools index
// and under the tool's title. A tool without one runs only in the browser. `connect` lists the
// hosts such a tool may reach: the page's security policy (src/lib/csp.ts) lets the browser
// contact this site and those hosts only, so adding an outside call means adding its host here.
// tests/csp.test.ts checks that the two fields go together, and the weekly host check
// (tests/hosts-live.test.ts) that the services still answer from these hosts.

import { cspFor } from '../lib/csp';

// The regional registries' RDAP servers, from IANA's bootstrap lists. They redirect some
// queries: ARIN to the other registries, LACNIC to Brazil's registro.br, and APNIC to the
// national registries it hosts under rdap.apnic.net (JPNIC, KRNIC, TWNIC, IDNIC and others).
const REGIONAL_REGISTRIES = [
	'https://rdap.arin.net',
	'https://rdap.db.ripe.net',
	'https://rdap.apnic.net',
	'https://*.rdap.apnic.net',
	'https://rdap.lacnic.net',
	'https://rdap.registro.br',
	'https://rdap.afrinic.net',
];

// A domain's registry can be any of hundreds of servers in IANA's list, so a domain lookup may
// reach any https host. Plain http, scripts, images and forms from other sites stay blocked.
const ANY_REGISTRY = ['https:'];

export interface Tool {
	href: string;
	icon: string;
	title: string;
	text: string;
	short: string;
	takes: string;
	source: string;
	sourceRef?: string;
	keywords: string;
	lookup?: string;
	connect?: string[];
	relay?: boolean;
	// Looks up the visitor's own address when it opens, which its label says.
	own?: boolean;
}

export interface ToolGroup {
	title: string;
	label: string;
	tools: Tool[];
}

export const toolGroups: ToolGroup[] = [
	{
		title: 'Routing and security',
		// Its category button on a phone, where the full names would take four rows.
		label: 'Routing',
		tools: [
			{
				href: '/tools/acl-analyzer/',
				icon: 'acl',
				title: 'ACL and prefix-list analyzer',
				text: 'Find access-list and prefix-list lines that never match or can be removed, and test a packet, a route or a whole list of flows. Cisco IOS-XE and NX-OS.',
				short: 'Lines that never match, and a packet tester',
				takes: 'access-list or prefix-list',
				source: 'Follows Cisco’s IOS-XE and NX-OS access-list and prefix-list documentation.',
				keywords: 'acl access-list access list access control list firewall filter rule rules prefix-list prefix list route filter bgp shadowed shadow redundant unused dead unreachable audit review cleanup wildcard ge le cisco ios ios-xe nx-os nexus ipv6 neighbor discovery packet tester flow flows firewall request policy check ports bulk ipv4',
			},
			{
				href: '/tools/qos/',
				icon: 'qos',
				title: 'QoS policy analyzer',
				text: 'Find QoS classes that never match, check priority, bandwidth and policing against Cisco’s documents, and test which class a packet falls into. Cisco IOS-XE and NX-OS.',
				short: 'Classes that never match, and a packet tester',
				takes: 'class-map and policy-map',
				source: 'Follows Cisco’s IOS-XE 17 QoS guides for routers and the Catalyst 9300, and the Nexus 9000 QoS guide.',
				sourceRef: 'checks',
				keywords: 'qos quality of service class-map class map policy-map policy map mqc modular classification classify marking dscp cos precedence tos priority queue queuing traffic class class-default match-any match-all service-policy child parent hierarchical bandwidth remaining police policer shape shaper llq catalyst 9300 voice video ef af41 access-group cisco ios ios-xe nx-os nexus type qos ipv4 ipv6 packet tester',
			},
			{
				href: '/tools/route-policy/',
				icon: 'policy',
				title: 'BGP route policy simulator',
				text: 'Run a BGP route through a route-map: which sequence decides, why each match line matches, and the attributes it leaves with. Cisco IOS-XE and NX-OS.',
				short: 'Run a route through a route-map',
				takes: 'route-map and a route',
				source: 'Follows Cisco’s IOS-XE and NX-OS configuration guides for route-maps and prefix-lists.',
				sourceRef: 'based-on',
				keywords: 'route-map route map routemap bgp policy simulator tester match set continue as-path access-list as path regex regular expression community community-list local-preference local preference med metric weight prepend next-hop prefix-list inbound outbound filter cisco ios ios-xe nx-os nexus ipv6 ipv4',
			},
			{
				href: '/tools/bgp-best-path/',
				icon: 'bestpath',
				title: 'BGP best-path explainer',
				text: 'Paste show ip bgp output for one prefix and see which path wins, at which step, why each other path lost, and whether the router agrees. Cisco IOS-XE and NX-OS.',
				short: 'Which path wins, and why each other lost',
				takes: 'show [ip] bgp <prefix>',
				source: 'Follows Cisco’s “Select BGP Best-path Algorithm” for IOS-XE and the Nexus 9000 unicast routing guide (10.6).',
				sourceRef: 'based-on',
				keywords: 'bgp best path bestpath best-path selection algorithm decision process tie breaker show ip bgp show bgp paths why not best med deterministic-med always-compare-med missing-as-worst compare-routerid router id oldest path local preference weight as path length origin igp metric ebgp ibgp route reflector originator cluster list multipath maximum-paths multipath-relax cisco ios ios-xe nx-os nexus ipv6 ipv4',
			},
			{
				href: '/tools/ospf/',
				icon: 'ospf',
				title: 'OSPF path and failure explainer',
				text: 'Paste an OSPFv2 or OSPFv3 area’s database and see the shortest paths from any router, each equal-cost next hop, and what moves when a link or router fails. IOS-XE, NX-OS.',
				short: 'Shortest paths from any router in an area',
				takes: 'show ip or ipv6 ospf database',
				source: 'Follows RFCs 2328, 5340 (OSPFv3), 3101 (NSSAs) and 6987, reading the database as Cisco’s samples print it.',
				sourceRef: 'based-on',
				keywords: 'ospf ospfv2 igp link state link-state database lsdb lsa router lsa network lsa spf shortest path first dijkstra tree cost metric equal cost multipath ecmp maximum-paths next hop designated router dr area abr asbr stub router max-metric inter-area intra-area summary lsa type 3 type 4 type 5 type 7 external e1 e2 n1 n2 nssa forwarding address routing table routing underlay leaf spine convergence failure single point of failure what if what-if link down ospfv3 link lsa intra-area-prefix link-local interface id parallel links cisco ios ios-xe nx-os nexus ipv4 ipv6',
			},
			{
				href: '/tools/route-lookup/',
				icon: 'lookup',
				title: 'Route lookup',
				text: 'Paste show ip route, type an address, and see which route it takes, its next hop and interface, and why the other routes are not used. Cisco IOS-XE and NX-OS.',
				short: 'Which route an address takes, and why',
				takes: 'show ip route and an address',
				source: 'Follows Cisco’s “Route Selection in Cisco Routers”, and reads output as its IOS-XE and NX-OS documents print it.',
				keywords: 'route lookup routing table rib show ip route show ipv6 route longest prefix match lpm longest match next hop nexthop recursive egress exit interface which route administrative distance metric default route gateway of last resort null0 discard blackhole ecmp equal cost vrf leak ubest destination path forwarding cisco ios ios-xe nx-os nexus ipv4 ipv6',
			},
		],
	},
	{
		title: 'Configuration and automation',
		label: 'Config',
		tools: [
			{
				href: '/tools/config-references/',
				icon: 'references',
				title: 'Config reference audit',
				text: 'Find ACLs, prefix-lists, route-maps, VRFs and other objects that are missing, misspelled or unused, and every line that uses an object. VXLAN EVPN VNI checks for NX-OS.',
				short: 'Missing, misspelled and unused objects',
				takes: 'running-config',
				source: 'Follows the object kinds of Cisco’s IOS-XE and NX-OS configurations, and the VXLAN EVPN mappings of NX-OS.',
				keywords: 'config audit lint cross reference xref where used unused dead orphan missing undefined acl access-list prefix-list route-map class-map policy-map object-group vrf key chain track ip sla vlan vni vxlan evpn nve vn-segment l3vni case sensitive cleanup cisco ios ios-xe nx-os nexus running-config show run ospf router ospf',
			},
			{
				href: '/tools/config-remediation/',
				icon: 'remediation',
				title: 'Config remediation',
				text: 'The commands that turn a running Cisco IOS-XE or NX-OS configuration into the intended one, in a safe order, with the commands to undo them.',
				short: 'Commands from running to intended config',
				takes: 'running and intended config',
				source: 'Follows Cisco’s IOS-XE and NX-OS command forms, and Ansible’s modules and hier_config for users and vty lines.',
				keywords: 'remediation remediate show run running-config config diff delta change script commands negate no golden config intended running compliance drift hier_config ordered acl sequence vlan vrf rollback undo cisco ios ios-xe nx-os nexus change window ansible playbook ios_config nxos_config cisco.ios cisco.nxos',
			},
			{
				href: '/tools/link-check/',
				icon: 'link',
				title: 'Link config checker',
				text: 'Paste the configs of both ends of a link and see what does not match: VLANs, port-channel, MTU, addresses, OSPF and BGP. Cisco IOS-XE, NX-OS or one of each.',
				short: 'What does not match between a link’s two ends',
				takes: 'configs of both ends',
				source: 'Follows Cisco’s IOS-XE and NX-OS guides for each setting, and RFC 2328 for OSPF neighbors.',
				keywords: 'link check checker two ends both ends mismatch compare interface port trunk native vlan allowed vlan access vlan port-channel portchannel etherchannel lacp pagp vpc mtu jumbo speed duplex fec spanning-tree stp bridge assurance bpdu guard dtp ospf ospfv3 neighbor adjacency exstart hello dead area bgp session peer remote-as password subnet mask subinterface svi cisco ios ios-xe nx-os nexus catalyst running-config show run ipv4 ipv6',
			},
			{
				href: '/tools/config-sanitizer/',
				icon: 'sanitizer',
				title: 'Config sanitizer',
				text: 'Remove passwords and keys from a Cisco IOS-XE or NX-OS configuration or show output, and replace names and addresses, before you share it. Lists what to check yourself.',
				short: 'Takes secrets and names out before you share',
				takes: 'running-config or show output',
				source: 'Follows Cisco’s IOS-XE and NX-OS guides for the usual places of a secret, and RFC 9637 for IPv6.',
				keywords: 'sanitize sanitise sanitizer anonymize anonymise redact scrub mask clean hide remove password secret key community snmp type 7 tacacs radius hostname username ip address public as number share forum tac support case ticket privacy show output show ip route show ip bgp summary show run running-config config cisco ios ios-xe nx-os nexus ipv4 ipv6',
			},
			{
				href: '/tools/automation-playground/',
				icon: 'automation',
				title: 'Network automation playground',
				text: 'Render Jinja-style config templates from YAML or JSON variables, one file per device, with Ansible’s network filters.',
				short: 'Jinja-style templates, one file per device',
				takes: 'Jinja template, YAML or JSON',
				source: 'Follows Jinja2, Ansible and PyYAML wherever they differ from Nunjucks, which renders the template.',
				keywords: 'jinja jinja2 j2 template nunjucks ansible awx yaml json variables group_vars host_vars inventory config generation generator render ipaddr filter automation iac infrastructure as code netdevops cisco ios nx-os playbook',
			},
			{
				href: '/tools/diff/',
				icon: 'diff',
				title: 'Config and text compare',
				text: 'Compare two configurations or texts line by line, or show output before and after a change: which routes, neighbors, interfaces or vPCs were lost, added or changed.',
				short: 'Two configs, or show output before and after',
				takes: 'two configs, texts or show outputs',
				source: 'Works from the two texts, and reads show output in the form Cisco’s IOS-XE and NX-OS documents print it.',
				keywords: 'diff compare difference pre-check post-check precheck postcheck maintenance window show ip route show ip bgp summary show ip ospf neighbor show interfaces status port-channel etherchannel lacp vpc hsrp standby vrrp cdp lldp routes neighbors interfaces lost missing down show run running config startup before after change switch router firewall beyond compare text file unified side by side',
			},
		],
	},
	{
		title: 'Network design',
		label: 'Design',
		tools: [
			{
				href: '/tools/mtu/',
				icon: 'mtu',
				title: 'MTU and overhead calculator',
				text: 'Tunnel and encryption overhead for GRE, VXLAN, GENEVE, WireGuard, IPsec, AWS and Azure VPNs, MPLS and PPPoE, with the MTU and MSS to set.',
				short: 'Tunnel overhead, and the packet size that fits',
				takes: 'path MTU, tunnels, cipher',
				source: 'Follows the header RFCs, WireGuard’s paper, RFC 4303 for ESP padding, and Cisco, wg-quick, AWS and Azure documents.',
				keywords: 'mss clamping fragmentation encapsulation esp nat-t jumbo tunnel cloud aws amazon azure microsoft site-to-site vpn gateway sd-wan overlay pppoe ppp dsl fiber broadband 1492 rfc 4638 baby jumbo ipv4 ipv6',
			},
			{
				href: '/tools/throughput/',
				icon: 'throughput',
				title: 'Throughput calculator',
				text: 'Bandwidth-delay product, TCP window and packet loss limits, and transfer times over a WAN.',
				short: 'TCP window, loss limits and transfer times',
				takes: 'RTT, loss, MSS',
				source: 'Works from the arithmetic: the bandwidth-delay product, and the Mathis formula for TCP with loss.',
				keywords: 'bdp tcp window latency rtt loss mathis transfer time speed bandwidth',
			},
		],
	},
	{
		title: 'Subnets and prefixes',
		label: 'Subnets',
		tools: [
			{
				href: '/tools/subnet/',
				icon: 'subnet',
				title: 'Subnet calculator',
				text: 'IPv4 and IPv6 subnet details, by the standard, Azure, AWS, Google or Oracle Cloud rules, with a visual divider to split a block into smaller subnets.',
				short: 'IPv4 and IPv6 details, and a visual divider',
				takes: 'IPv4 or IPv6 prefix',
				source: 'Works from the address arithmetic, IANA’s special-purpose registries, and the Azure, AWS, Google and Oracle documents.',
				keywords: 'cidr netmask subnet mask wildcard mask broadcast hosts ipv4 ipv6 divide split join addressing azure vnet aws vpc gcp google oracle oci vcn cloud reserved',
			},
			{
				href: '/tools/prefixes/',
				icon: 'prefixes',
				title: 'Prefix calculator',
				text: 'Summarize a list of prefixes, turn ranges into CIDR blocks, exclude prefixes, find overlaps, and copy the result as a Cisco prefix-list or object group.',
				short: 'Summarize, exclude and find overlaps',
				takes: 'prefixes or ranges',
				source: 'Works from the address arithmetic, and Cisco’s IOS-XE and NX-OS documents for the config lines.',
				keywords: 'summarise aggregate supernet route summarization range exclude subtract overlap acl prefix-list object-group cisco config wildcard ipv4 ipv6 addressing',
			},
			{
				href: '/tools/vlsm/',
				icon: 'vlsm',
				title: 'VLSM planner',
				text: 'Allocate subnets from a block for a list of sites or segments, around those already in use, with room to grow, by the standard, Azure, AWS, Google or Oracle Cloud rules.',
				short: 'Subnets for a list of sites, with room to grow',
				takes: 'an IPv4 block and its subnets',
				source: 'Works from the address arithmetic, and the Azure, AWS, Google and Oracle subnet documents.',
				keywords: 'ip addressing plan allocate subnets sites csv ipam azure vnet aws vpc gcp google oracle oci vcn cloud',
			},
		],
	},
	{
		title: 'Addresses and ASNs',
		label: 'Addresses',
		tools: [
			{
				href: '/tools/myip/',
				lookup: 'ipify, icanhazip, RIPEstat and Cloudflare DNS',
				own: true,
				connect: ['https://api.ipify.org', 'https://api6.ipify.org', 'https://ipv4.icanhazip.com', 'https://ipv6.icanhazip.com', 'https://stat.ripe.net', 'https://cloudflare-dns.com'],
				icon: 'myip',
				title: 'What is my IP address',
				text: 'Your public IPv4 and IPv6 addresses, with reverse DNS, the network that announces them and a rough location.',
				short: 'Your public IPv4 and IPv6 addresses',
				takes: 'your own connection',
				source: 'Answers as each service returns them; the location is MaxMind GeoLite’s, through RIPEstat.',
				keywords: 'my ip public ip address ipv4 ipv6 external wan nat cgnat geolocation geoip geo ip location isp provider',
			},
			{
				href: '/tools/ip-whois/',
				lookup: 'RIPEstat and the regional internet registries',
				own: true,
				connect: [
					'https://stat.ripe.net',
					'https://data.iana.org',
					...REGIONAL_REGISTRIES,
				],
				icon: 'asn',
				title: 'IP WHOIS, ASN and prefix lookup',
				text: 'Who announces an address or prefix, who it is registered to, its AWS, Azure, Google Cloud or Oracle Cloud region, RPKI status, and an AS’s prefixes and neighbors.',
				short: 'Who announces it, who holds it, RPKI status',
				takes: 'IP, prefix or ASN',
				source: 'Answers as they return them: RIPE RIS routing data, registration over RDAP, and the cloud providers’ own lists.',
				keywords: 'bgp autonomous system rpki roa origin whois ip whois rdap registration owner abuse contact arin ripe apnic lacnic afrinic upstream downstream neighbours neighbors peers adjacency routing announced ip propagation graph as path transit ipv4 ipv6 cloud aws amazon azure microsoft government china gcp google oracle oci service tag region s3 ec2 cloudfront ip ranges',
			},
			{
				href: '/tools/mac/',
				icon: 'mac',
				title: 'MAC address lookup',
				text: 'Vendor lookup, multicast and VRRP/HSRP decoding, format conversion and EUI-64, for one MAC or a whole table.',
				short: 'Vendor, formats and its IPv6 EUI-64 address',
				takes: 'one MAC or a whole table',
				source: 'Follows Wireshark’s copy of the IEEE registries, each protocol’s standard for its MACs, and RFC 4291 for EUI-64.',
				keywords: 'oui vendor manufacturer ethernet hardware address arp table convert converter format eui-64',
			},
		],
	},
	{
		title: 'Domains and email',
		label: 'Domains',
		tools: [
			{
				href: '/tools/health/',
				lookup: 'Cloudflare or Google DNS, IANA, RDAP and crt.sh',
				// Its DNS queries fall back to this site's relay, /api/dns, where a network blocks DoH.
				relay: true,
				connect: ANY_REGISTRY,
				icon: 'health',
				title: 'Domain health check',
				text: 'Name servers, DNSSEC, CAA checked against the certificates issued, IPv6, MX, SPF, DMARC, DKIM and expiry, each marked pass, warning or fail.',
				short: 'DNS, email and certificate checks, graded',
				takes: 'domain name',
				source: 'Follows RFC 7208 for SPF, RFC 7489 for DMARC and RFC 8659 for CAA.',
				keywords: 'domain report audit dns check mx spf dmarc dkim mta-sts dnssec caa ipv6 soa expiry test misconfiguration ssl tls certificate transparency ct logs crt.sh issuer ca',
			},
			{
				href: '/tools/dns/',
				lookup: 'Cloudflare or Google DNS',
				relay: true,
				connect: ['https://cloudflare-dns.com', 'https://dns.google'],
				icon: 'dns',
				title: 'DNS lookup',
				text: 'Query any record type through Cloudflare or Google, with reverse lookups and an SPF and DMARC check.',
				short: 'Any record type, with reverse lookups',
				takes: 'name or IP, record type',
				source: 'Answers as the resolver returns them, with SPF read as RFC 7208 says and DMARC as RFC 7489.',
				keywords: 'nslookup dig a aaaa mx txt ns soa caa ptr reverse spf dmarc dkim email dnssec',
			},
			{
				href: '/tools/whois/',
				lookup: 'IANA, the domain registry and its registrar',
				connect: ANY_REGISTRY,
				icon: 'whois',
				title: 'Domain WHOIS lookup',
				text: 'Registrar, registration and expiry dates, status, name servers and DNSSEC for a domain, over RDAP.',
				short: 'Registrar, dates and name servers',
				takes: 'domain name',
				source: 'Answers over RDAP, with the registry found through IANA’s bootstrap list.',
				keywords: 'rdap registrar expiry expiration registered owner registrant domain name tld',
			},
			{
				href: '/tools/cert-decoder/',
				icon: 'certdecoder',
				title: 'Certificate decoder',
				text: 'Decode a pasted certificate, chain or CSR: names, validity, key and usage, and whether the chain is in the right order.',
				short: 'A pasted certificate, chain or CSR, decoded',
				takes: 'PEM certificate, chain or CSR',
				source: 'Follows RFC 5280 for certificates, RFC 2986 for CSRs and RFC 6125 for host names.',
				keywords: 'x509 pem csr ssl tls certificate signing request san subject alternative name openssl chain intermediate root expiry fingerprint decode parse view',
			},
			{
				href: '/tools/headers/',
				icon: 'headers',
				title: 'Email header analyzer',
				text: 'The servers an email passed through, the delay at each one, and its SPF, DKIM and DMARC results.',
				short: 'Each hop, its delay, and the sender checks',
				takes: 'raw email headers',
				source: 'Follows RFC 5322, with SPF, DKIM and DMARC results as the receiving server recorded them.',
				keywords: 'email mail headers received delay spam phishing spf dkim dmarc arc authentication-results message trace analyzer',
			},
		],
	},
	{
		title: 'Operations',
		label: 'Operations',
		tools: [
			{
				href: '/tools/capture/',
				icon: 'capture',
				title: 'Packet capture builder',
				text: 'Describe the traffic once and get the capture commands for Cisco IOS-XE, NX-OS and tcpdump, with the Wireshark filter, all matching the same packets.',
				short: 'Capture commands for Cisco and tcpdump',
				takes: 'addresses and ports of the flows',
				source: 'Follows Cisco’s Embedded Packet Capture and ethanalyzer documents, and tcpdump’s and Wireshark’s filter syntax.',
				sourceRef: 'what-to-know',
				keywords: 'epc embedded packet capture monitor capture access-list acl filter ethanalyzer span to cpu sup-eth0 monitor session nexus nx-os tcpdump bpf pcap wireshark display filter sniffer span troubleshooting ipv6 catalyst isr asr cisco capture filter generator ipv4',
			},
			{
				href: '/tools/packet/',
				icon: 'packet',
				title: 'Packet decoder',
				text: 'Decode a pcap file or the hex dump of a captured packet, header by header, and see how the layers fit together, with an example of each protocol.',
				short: 'A pcap file or hex dump, header by header',
				takes: 'pcap file or hex dump',
				source: 'Follows each header’s RFC or IEEE 802 standard, named in Explain.',
				keywords: 'hex dump packet capture pcap pcapng viewer reader online epc monitor capture buffer ethanalyzer tcpdump wireshark tshark decode header frame ethernet ipv4 ipv6 tcp udp icmp arp vlan dot1q vxlan gre erspan mpls stp rstp cdp lldp lacp dhcp dns tls esp ipsec checksum flags syn troubleshooting cisco catalyst nexus asa explain encapsulation layers osi learn example sample vtep vni neighbor discovery traceroute ping echo mtu display filter packet list request reply',
			},
			{
				href: '/tools/time/',
				icon: 'time',
				title: 'Time zone converter',
				text: 'Convert a log timestamp or Unix time between time zones, and plan a change window across sites on a 24-hour strip.',
				short: 'Log timestamps and change windows',
				takes: 'log line, date or Unix time',
				source: 'Works from the IANA time zone database, as your browser carries it.',
				keywords: 'timezone utc epoch unix time iso 8601 syslog log correlation change window maintenance meeting planner world clock dst daylight saving cet ist est convert',
			},
			{
				href: '/tools/markdown-table/',
				icon: 'markdown',
				title: 'Markdown table editor',
				text: 'Edit the tables in a Markdown text as a grid, paste cells from Excel, and see what NetBox will show, with the lines it would show wrongly.',
				short: 'Tables as a grid, with NetBox’s preview',
				takes: 'Markdown, or cells from Excel',
				source: 'Follows NetBox 4.7 and the Python-Markdown library it uses, and compares with GitHub’s parser.',
				keywords: 'markdown md table tables editor reader viewer preview render netbox comments comment documentation docs ipam excel spreadsheet csv tsv cells grid github gitlab readme wiki format pipe align columns generator convert ip plan',
			},
		],
	},
];

export const findTool = (href: string): Tool | undefined =>
	toolGroups.flatMap((group) => group.tools).find((tool) => tool.href === href);

// The security policy for a tool's page: this site only, plus the tool's `connect` hosts.
export const toolCsp = (tool: Tool): string => cspFor(tool.connect ?? []);

// For other pages that work entirely in the browser, such as the tools index.
export const LOCAL_ONLY_CSP = cspFor();

// The group a tool is in, for the list at the bottom of its page.
export const groupOf = (href: string) => toolGroups.find((group) => group.tools.some((tool) => tool.href === href))!;
