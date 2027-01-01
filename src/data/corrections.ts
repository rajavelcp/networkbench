// Wrong answers the tools gave, one entry per tool: what was wrong and what to check, in two or three
// plain sentences, with the pull requests that hold the details. Always listed, however small. A new
// correction goes into its tool's entry (rewrite it, move `date` to the new fix, add the pull
// request), and the entries stay newest first, those that ask most of a visitor first within a day.
// Never leave out that a result could cut off access, lose configuration or show a secret.
// Each tool with an entry here says so on its own page as well: in "Sources and corrections" at the end
// and, with `urgent`, right under its title, for a wrong answer that could cut off access, lose
// configuration or show a secret (src/layouts/Tool.astro). An entry about several tools names them in `tools`.
export type Correction = { tool: string; href: string; date: string; html: string; pulls?: number[]; urgent?: string; tools?: string[] };
export const corrections: Correction[] = [
	{
		tool: 'Domain health check',
		href: '/tools/health/',
		date: '2027-01-01',
		html: 'When a DNS query got no answer, it reported the record as missing, such as “No SPF record”, or DNSSEC as broken. It said that a domain with broken DNSSEC has no name servers, and that a www name with only IPv6 does not resolve. It also said “Everything checked looks healthy” when something could not be checked. Before you act on a fault it reported, run the check again.',
		pulls: [60, 66, 68],
	},
	{
		tool: 'DNS lookup',
		href: '/tools/dns/',
		date: '2027-01-01',
		html: 'When a DNS query got no answer, it said that the record does not exist, such as “No SPF record”. The email check could also call an SPF record within the limit of 10 lookups although a record it includes could not be looked up. If you acted on a missing record or the count was close to 10, look the domain up again.',
		pulls: [68, 71],
	},
	{
		tool: 'Automation playground',
		href: '/tools/automation-playground/',
		date: '2027-01-01',
		html: 'Some uses of <code>sum</code>, <code>min</code>, <code>max</code>, <code>map</code>, <code>select</code>, the <code>match</code>, <code>search</code> and <code>regex</code> tests, <code>ipaddr</code>, <code>regex_replace</code>, <code>regex_search</code>, <code>bool</code> and <code>flatten</code> gave other results than Ansible. Render templates that use them again.',
		pulls: [71],
	},
	{
		tool: 'Config reference audit',
		href: '/tools/config-references/',
		date: '2027-01-01',
		html: 'It missed a VRF on a <code>router ospf</code> or <code>crypto keyring</code> line, and an interface on a <code>track</code> or <code>crypto map</code> line, that is not defined. It also reported some objects as missing that were not, such as <code>Null0</code>. Run the audit again, and if you added something because of it, check whether you need it.',
		pulls: [12, 71],
	},
	{
		tool: 'Packet decoder',
		href: '/tools/packet/',
		date: '2027-01-01',
		html: 'It read mirrored frames without an ERSPAN header (type I) wrongly, and called a correct checksum wrong in IPv6 packets with a routing header. It could also cut or misread a pasted hex dump without a warning, and its display filter showed the wrong packets for <code>!=</code>. If such a result mattered, run it again.',
		pulls: [71],
	},
	{
		tool: 'Certificate decoder',
		href: '/tools/cert-decoder/',
		date: '2027-01-01',
		html: 'It said that a correct signature on a curve the browser does not offer, such as brainpoolP256r1, does not verify. It also did not match an IPv6 address written in another form than the certificate’s. Check such a certificate again.',
		pulls: [71],
	},
	{
		tool: 'Email header analyzer',
		href: '/tools/headers/',
		date: '2027-01-01',
		html: 'It could leave out the warning about a failed DKIM signature when a message had several results, or give it although another signature passed. Read such headers again.',
		pulls: [71],
	},
	{
		tool: 'MAC address lookup',
		href: '/tools/mac/',
		date: '2027-01-01',
		html: 'It skipped an address with a full stop right after it. If you pasted running text, look it up again.',
		pulls: [71],
	},
	{
		tool: 'Markdown table editor',
		href: '/tools/markdown-table/',
		date: '2026-12-28',
		html: 'Editing a cell made a table row of a line of text right under the table, and the warning about that line went away. If you edited such a table, check that the text below it is not in its last row.',
		pulls: [58],
	},
	{
		tool: 'Config remediation',
		href: '/tools/config-remediation/',
		date: '2026-12-25',
		html: 'Some commands were wrong or in an unsafe order, and could remove settings or cut off access. Routes, BGP neighbors, VNIs, vPC, HSRP addresses and QoS or control plane policies could be lost, and EIGRP or IS-IS interfaces could turn passive. If you used it, check that device, and make any commands you have not used yet again.',
		pulls: [23, 26, 27],
		urgent: 'some commands could remove settings or cut off access',
	},
	{
		tool: 'Config sanitizer',
		href: '/tools/config-sanitizer/',
		date: '2026-12-25',
		html: 'It left some passwords, SNMP communities, phone numbers, public addresses and names in its output. If you shared that output, read it again and change any password still in it.',
		pulls: [17, 22],
		urgent: 'some passwords and names were left in the output',
	},
	{
		tool: 'ACL and prefix-list analyzer',
		href: '/tools/acl-analyzer/',
		date: '2026-12-25',
		html: 'It could call a line dead that still matters, skip lines without saying so, and get an empty list or a Nexus IPv6 list wrong. If you removed a line because of it or used “Clean up”, check the list again.',
		pulls: [21],
		urgent: 'a line that still matters could be called dead',
	},
	{
		tool: 'Link config checker',
		href: '/tools/link-check/',
		date: '2026-12-25',
		html: 'It could say that two ends fit when they do not, and report mismatches that are not there. Run the comparison again.',
		pulls: [16, 20],
	},
	{
		tool: 'VLSM planner',
		href: '/tools/vlsm/',
		date: '2026-12-25',
		html: 'It could misread a host count such as “1,500”, give a subnet twice the size needed, and plan over subnets already in use. Run plans made from such a list again.',
		pulls: [18],
	},
	{
		tool: 'BGP route policy simulator',
		href: '/tools/route-policy/',
		date: '2026-12-25',
		html: 'It could skip route-map lines without saying so, and read community lists, AS-path lists and <code>no</code> lines wrongly. If your policy has any of these, run it again.',
		pulls: [19],
	},
	{
		tool: 'BGP best-path explainer',
		href: '/tools/bgp-best-path/',
		date: '2026-12-25',
		html: 'It could choose a dampened path, leave paths out, ignore RPKI states, and name a best path where the router had chosen none. If your output has any of these, run it again.',
		pulls: [19],
	},
	{
		tool: 'Config and text compare',
		href: '/tools/diff/',
		date: '2026-12-25',
		html: 'On its first day, the comparison of <code>show</code> output could miss a lost route or neighbor, or report a loss that did not happen. Compare that output again.',
		pulls: [15],
	},
	{
		tool: 'QoS policy analyzer',
		href: '/tools/qos/',
		date: '2026-12-25',
		html: 'It called match lines needless when it could not read them, and reported faults in some valid policies. If you removed a line that it said “changes nothing”, put it back.',
		pulls: [12],
		urgent: 'a match line that still matters could be called needless',
	},
	{
		tool: 'Prefix calculator',
		href: '/tools/prefixes/',
		date: '2026-12-25',
		html: 'It could take a mask for an address, so a summary could miss a network or hold a mask. Run lists that contain masks again.',
		pulls: [18],
	},
	{
		tool: 'MTU calculator',
		href: '/tools/mtu/',
		date: '2026-12-25',
		html: 'For IPsec transport mode without a tunnel, the MTU was 20 bytes too small with IPv4 and 40 with IPv6. It also accepted some MTU values that cannot be used.',
		pulls: [18],
	},
	{
		tool: 'Subnet calculator',
		href: '/tools/subnet/',
		date: '2026-12-25',
		html: 'It read <code>10.1.1.1 0.0.0.0</code> as all of IPv4 instead of one host, and called 10.0.0.0/7 private although half of it is public. For IPv6, a screen reader heard the wrong number of addresses.',
		pulls: [18],
	},
	{
		tool: 'IP WHOIS',
		href: '/tools/ip-whois/',
		date: '2026-12-25',
		html: 'It showed a prefix that nobody announces as announced, with the origin of the larger prefix around it and often a false RPKI “Invalid”. If you looked up a prefix rather than an address, look it up again. It also called every related prefix less specific, also the more specific ones.',
		pulls: [40],
	},
	{
		tool: 'All config tools',
		href: '/tools/',
		date: '2026-12-24',
		html: 'A paste from another platform, such as Junos or ASA, was read as IOS-XE. In config remediation and the reference audit, so was part of a Nexus configuration. Do not use commands made from such a paste.',
		tools: ['/tools/acl-analyzer/', '/tools/qos/', '/tools/route-policy/', '/tools/config-references/', '/tools/config-remediation/'],
	},
	{
		tool: 'Throughput calculator',
		href: '/tools/throughput/',
		date: '2026-12-24',
		html: 'It gave a rate for a packet loss of 100% or more. It now says which values it takes.',
	},
];

// A tool's own entry, then those it shares with others, and where an entry stands on /changes/.
export const correctionsFor = (href: string) => [...corrections.filter((entry) => entry.href === href), ...corrections.filter((entry) => entry.tools?.includes(href))];
export const correctionId = (entry: Correction) => `corrected-${entry.href.split('/').filter(Boolean).at(-1)}`;

export const day = (date: string) =>
	new Date(date).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
// For a date with no month and year over it.
export const fullDay = (date: string) =>
	new Date(date).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
