// Tells the config sanitizer which lines are show output that this site reads, so that the words the
// device prints stay and the output can still be followed, and read by the other tools.
//
// The line decides, not the word: a heading such as "Status" or a state such as "Idle" stays only on a
// line that the reader of the compare tool took into a table (show/parse.ts), or one in the detail of a
// BGP prefix or an OSPF database. On every other line the sanitizer's own rules hold.
import { formatAddress, parseAddress } from '../ip';
import { type Reading, readShow, textLines } from '../show/parse';
import { LAST_RESORT } from './secrets';

export interface ShowLine {
	// The words of the device that may stay on this line.
	words: ReadonlySet<string>;
	// Text the owner wrote, from and to.
	text?: [number, number];
	// Where AS numbers stand.
	as: [number, number][];
	// Names of the owner's, with what they are.
	names: [name: string, prefix: string][];
	// The line has communities, route targets or route distinguishers, which start with an AS number.
	communities?: boolean;
	// The line has the address of a tunnel end written in hexadecimal.
	hexAddress?: boolean;
	// A neighbor's device ID in CDP or LLDP output, and the model beside it, from and to.
	device?: [number, number];
	model?: [number, number];
	// The command itself. The sanitizer's rules for commands read it, with these words added.
	command?: boolean;
}

export interface ShowText {
	lines: Map<number, ShowLine>;
	// The prefix length of networks whose mask stands on another line.
	networks: Map<string, number>;
	// Commands whose output is not one of those read, by line.
	unknown: { line: number; command: string }[];
}

const set = (words: string) => new Set(words.trim().split(/\s+/));

const COMMAND = set(`brief description detail interfaces neighbors route routes status summary vpnv4 vpnv6 evpn
	begin include exclude section asbr-summary nssa-external self-originate
	etherchannel port-channel vpc standby hsrp vrrp vrrpv3 cdp lldp`);

const TABLE = set(`A AS ASB Active Address Admin Administratively BGP Base Bit Ch Closing Codes Connect Connected D Dead
	Default Description Duplex EGP EIGRP EVPN EX EXCHANGE EXSTART DOWN ATTEMPT INIT LOADING TWOWAY 2WAY BDR DR DROTHER FULL Dynamically ENCAP Encap
	Gateway I ID IA IP IPv4 IPv6 IS-IS ISIS Idle InQ Inter Interface Intra L L2VPN LISP Link Local M Method Mode MTU MsgRcvd
	MsgSent Multicast N1 N2 E1 E2 L1 L2 NA NDr NHRP ND NDp NO NVRAM Name Neighbor No None Not OK? OE1 OE2 ON1 ON2 OI O OK ODR OSPF OSPFv3 OpenConfirm OpenSent OutQ
	P PfR PfxRcd Per-user Port Prefix Present Pri Process Protocol R RIP Reason Redirect Replicated Route Router Routing S Secondary Shut
	Speed State Static Status TFTP Table TblVer Time Total Tunnel Type U UDP Unicast Up Up/Down V VLAN VPN VPNv4 VPNv6 VRF VXLAN YES i o su B C H N X IP-Address IP6 ia
	a activity address administratively admin aggregate all always alert an are area as attached attribute auto best bgp broadcast bytes cache
	capable candidate clusterlist command config connected created default deleted denotes dhcp direct directly discard down downloaded dynamic encap entries entry
	err-disabled ext external extended family for from full half group hmm hop identical identifier in inactive information inter inter-area internal intra invalid is ip isis
	last level-1 level-2 linkFlapE link link-up listen local main manual masks mbest mcast members memory metric mobile monitoring multipath neighbors network network-specific next
	next-hop noOperMem none not notconnec notconnect number of on-demand operational output override overrides path paths peers per-user periodic
	preference prefix proc process-id protocol-up protocol-down pre range received receive replicated reset resort route route-map routed router router-id routes routing sfpAbsent
	static station string subnets subnetted summary suspended suspnd admin-up admin-down link-down segid setup static synced table tag to trunk tunnelid type ubest ucast unassigned
	unknown unnumbered unset up using variably version via was with xcvrAbsen channelDo disabled x y
`);

// The tables of show/lan.ts, with the letters of their flags and capabilities.
const LAN = set(`A B V IP codes A-F AF-UNDEFINED Access Active Applicable Auto Auto-recovery AutoLAG BFD Backup Bridge C CVTA Cable Capability Channel Check Codes Consistency
	Configuration D DOCSIS Delay-restore Device Device-ID Disabled Dual-active Down Enabled Eth Failed FEX Fas Fiv Flags For FC GC Gateway Gig Global Graceful Group Grp H Ho Hldtme Hold-time Holdtme
	Host Hot-standby Hun I ID IGMP INIT INITIAL IPv4 IPv6 IPV4 IPV6 Id Individual Init Initial Inst Interface Intf Intrfce IpVersion Ivl LACP LACP-ACTIVE LAG Layer2 Layer3 Learn Legend Listen
	Local M MASTER BACKUP Mac Master Member Min-links Module-removed NONE N Not Number O Operational Orphan-port Other Own P Pre PAgP Peer Peer-link Peer-router Per-vlan Performed
	Phone Platform Point Port Port- Port-Channel Port-channel Ports Pri Prio Protocol R RD RU RM Reason Relay Remote Remotely-Managed-Device Repeater Role Route Router Routed S SD SU SM
	SVI Session Source Source-Route-Bridge Speak Standby State Station Status Supports-STP-Dispute Suspended Switch Switched T Telephone Ten Time Timer Trans Trans-Bridge Twe Two Two-port Type Type-1 Type-2 U
	Unknown Up VLANs VR VIP Virtual Virtual-peerlink VoIP-Phone W WLAN Wait Y a active addr adjacency aggregated aggregator aggregators alive allocate an and any as auto be belongs bundle bundled bundling by bypassed
	b cdp channel-groups check checks compat conf configured consistency consistency-parameters d default delay-lacp disabled displayed domain down entries enabled excluded f failed failure for formed forwarding from
	global group hot-standby id impl EUI64 in inconsistent indicates is keep-alive link links local lldp member members met minimum mode mst no not of off ok on only operational
	p peer peer-link performed port port-channel preempt primary r reachable reason reasons removed role s secondary show stand-alone state status success suspended the through timeout timer to total type type-1 type-2 u unknown
	unsuitable up use used vPC vPCs via vlans vpc w waiting was were with address restored reload delay none`);

const BGP_DETAIL = set(`AFI AGI AS AS-Path AS-Set Additional-path Advertised Advertisement Aggregated BGP Best Cluster Community Connector
	Dampinfo ENCAP EGP EVPN Epoch ESI Distinguisher L2VPN Route VPNv4 VPNv6 Evaluation Extended Extcommunity Flag Flags HW IGP IPv4 IPv6 Imported Invalid Label Large Local MAC MED
	Multicast Multipath NONE Not Only Origin Originator Path Path-id Paths Peer Preference RIB-failure RPKI RR-client RT Received Refresh Router
	State Unicast Updated VPN VRF Weight a aa address advertise advertised aggregated aggregator allowed any as atomic-aggregate attribute available aware
	best bestpath but by client confed-external confed-internal confederation dampened dampening discarded due entry epoch external family for from group groups
	has history igp imported in inaccessible incomplete information internal invalid is label labels labeled link-bandwidth list local localpref locally
	long-lived loop lowest metric mpls multi-path multipath multipath-relax newer nexthop no nolabel non not of on only or originated out path path-id pathid peer peers
	pending possible preference reason received received-only recurse redist redistributed remote rib route router routing rx set sourced stale suppressed
	table through to transitive tx type u6rib unknown unsuppressed update-group update-groups urib used using valid validation value version via vpn
	was weight with withdrawn xmit-list len neighbor cost community not-found NotFound notfound not-advertised`);

const OSPF_DETAIL = set(`ABR AS ASB ASBR Address Adv Advertising Age Another Area Attached Base Bit Bits Border Boundary Checksum Comparable DC DC-Bit DR DN Data
	Delete Designated Destination Displaying Do Dijkstra E E-Bit E-bit External Forward Forwarding Global ID Id Inter Inter-Area Inter-Area-Prefix Inter-Area-Router
	Interface Intra Intra-Area Intra-Area-Prefix Intra-Area-Prefix-LSA LA LS LSA LSA's Larger Length Link Link-LSA Links Links(AS Links(Network List Local MAXAGE MC-Bit MT MTID Mask Metric Metrics
	N-Bit N-bit NP NSSA NU Neighbor Neighbour Neighboring Net Network Network/subnet Network/Subnet No None Not Number OSPF OSPFv3 Options P-bit P-Bit Prefix Prefix-LSA Prefixes
	Priority Process R R-Bit R-bit Referenced Route Router Routing Seq Set State States Stub Summary TOS TOS-capability TOS-Capability Tag This Transit Translator Type Type-3 Type-4 Type-5
	Type-7 Type-8 Unconditional Upward V6 V6-Bit V6-bit Virtual a age an and another any as asbr-summary base bit boundary bits connected destination directly exist flag for from in
	is link links metric metrics not not-reachable number of on or path point-to-point router routers set state stub subnet summary than the this to topology translation translator
	transit using virtual with Endpoint VRF Unreachable`);

const COMMAND_LINE = /^(?:([\w.\-:/@]+(?:\([\w.\-/]+\))?)[#>]\s*)?(?:do\s+)?(sh(?:o|ow)?\s+\S.*)$/i;
const PROMPT_LINE = /^[\w.\-:/@]+(?:\([\w.\-/]+\))?[#>](?:\s|$)/;
// Lines of a table's section that its reader leaves for the text comparison.
const BESIDE_TABLE = [
	/^Gateway of last resort is (?:not set|\S+ to network \S+)$/i,
	/^BGP router identifier \S+, local AS number \S+(?: vrf-id \d+)?$/i,
	/^\* Dynamically created based on a listen range command$/,
	/^Route Distinguisher: \S+(?:\s+\(.*\))?$/,
	/^OSPFv3 \S+ address-family ipv[46](?: vrf \S+)? \(router-id \S+\)$/i,
	/^OSPFv3 Router with ID \(\S+\) \(Process ID [^()]+\)$/i,
];
const BGP_START = /^BGP routing table (?:entry for|information for VRF) /;
const OSPF_START = /^(?:OSPF(?:v3)? Router with ID \(|(?:Displaying )?(?:Router|Net(?:work)?|Summary (?:Net|ASB)|Type-[57] AS External|AS External|Link \(Type-8\)|Int(?:er|ra) Area (?:Prefix|Router)) Link States)/i;
// A detail ends where a configuration or other text starts, which begins with a small letter; these
// lines of the detail do too.
const DETAIL_SMALL = /^(?:rx pathid|mpls labels|type \d+ len |value [\da-f]{4}|path |external to AS|unknown transitive|discarded unknown|best #|not advertised|imported |recursive|is |via |local AS )/;

const spanOf = (raw: string, pattern: RegExp): [number, number][] => [...raw.matchAll(pattern)].map((m) => m.indices![1]!);
// The AS numbers inside a stretch of a line.
const within = (raw: string, [from, to]: [number, number]): [number, number][] => [...raw.slice(from, to).matchAll(/\d+(?:\.\d+)?/g)].map((m) => [from + m.index, from + m.index + m[0].length]);

const NAMED: [RegExp, string][] = [
	[/^\s*Routing Table: (\S+)/g, 'VRF'],
	[/^\s*IPv6 Routing Table - (\S+) - \d+ entr/g, 'VRF'],
	[/\bVRF "?([^\s",()]+)/gi, 'VRF'],
	[/\bvia \S+ \(([^)\s:]+)[^)]*\)/g, 'VRF'],
	[/\bis directly connected \(([^)\s]+)\)/g, 'VRF'],
	[/%([A-Za-z][^\s,:]*)/g, 'VRF'],
	[/\btable ([^\s,)]+)\)/g, 'VRF'],
	[/\bProcess ID "?([^\s",()]+)/gi, 'PROC'],
	[/^\s*OSPFv3 (\S+) address-family/g, 'PROC'],
	[/, (?:ospf|ospfv3|eigrp|isis|rip)-([^\s,]+)/g, 'PROC'],
];
// "sw1.example.net(FOX1234ABCD)": the host name, its domain and the serial number. A device that names
// itself by an address has no name.
export function deviceParts(id: string): { host: string; domain: string; serial: string } {
	const [, name, serial = ''] = /^(.*?)(?:\(([^()]*)\))?$/.exec(id)!;
	if (parseAddress(name) || /^(?:[\da-f]{4}[.:]){2}[\da-f]{4}$|^[\da-f]{2}(?:[:-][\da-f]{2}){5}$/i.test(name)) return { host: '', domain: '', serial };
	const dot = name.includes(' ') ? -1 : name.indexOf('.', 1);
	return { host: dot < 0 ? name : name.slice(0, dot), domain: dot < 0 ? '' : name.slice(dot + 1), serial };
}
const isName = (word: string) => /[A-Za-z]/.test(word) && !/^(?:denotes|default|all)$|^<string>/i.test(word) && !/^(?:Ethernet|GigabitEthernet|Vlan|Eth|Gi|Te|Po)\d/i.test(word);

export function readShowText(text: string): ShowText {
	const reading: Reading = readShow(text);
	const lines = new Map<number, ShowLine>();
	const networks = new Map<string, number>();
	const known = new Set(reading.runs.filter((run) => run.tables.size).map((run) => run.line));
	let detail: 'bgp' | 'ospf' | null = null;
	let command: { line: number; command: string } | null = null;
	let summary = false;
	let groups = false;
	// A network of an OSPF database waiting for its mask.
	let network: string | null = null;
	textLines(text).forEach((raw, i) => {
		const n = i + 1;
		const line = raw.trim();
		if (!line) return;
		const asked = COMMAND_LINE.exec(line);
		if (asked || PROMPT_LINE.test(line)) {
			detail = null;
			command = asked && { line: n, command: asked[2] };
			if (asked) lines.set(n, { words: COMMAND, as: [], names: [...asked[2].matchAll(/\svrf\s+(\S+)/gi)].map(([, name]): [string, string] => [name, 'VRF']).filter(([name]) => isName(name)), command: true });
			return;
		}
		if (BGP_START.test(line)) detail = 'bgp';
		else if (OSPF_START.test(line) && !reading.read.has(n) && !/\snei/i.test(command?.command ?? '')) detail = 'ospf';
		else if (detail && /^[a-z!]/.test(line) && !(detail === 'bgp' && DETAIL_SMALL.test(line))) detail = null;
		if (detail && command) known.add(command.line);

		const table = reading.read.has(n) || BESIDE_TABLE.some((pattern) => pattern.test(line));
		if (!table && !detail) return;
		// No line of these outputs speaks of a password, so this is another text.
		if (!reading.texts.has(n) && LAST_RESORT.test(line)) return;
		if (/^Neighbor\s+V\s+AS\s/i.test(line)) summary = true;
		else if (/^[A-Z]/i.test(line) && !/^[0-9a-f]*:/i.test(line)) summary = false;
		const lan = reading.lan.get(n);
		const show: ShowLine = { words: detail === 'bgp' ? BGP_DETAIL : detail === 'ospf' ? OSPF_DETAIL : lan ? LAN : TABLE, text: reading.texts.get(n), as: [], names: [], ...lan };
		if (lan?.device) {
			const { host } = deviceParts(raw.slice(...lan.device));
			if (host) show.names.push([host, 'device']);
		}
		if (!show.text && !lan) for (const [pattern, prefix] of NAMED) for (const [, name] of raw.matchAll(pattern)) if (isName(name)) show.names.push([name, prefix]);
		show.as.push(...spanOf(raw, /\blocal AS(?: number)? (\d+(?:\.\d+)?)/dg), ...spanOf(raw, /, bgp-(\d+(?:\.\d+)?)/dg), ...spanOf(raw, /\baggregated by (\d+(?:\.\d+)?) /dg));
		if (summary) show.as.push(...spanOf(raw, /^\s*(?:\S+\s+)?\d\s+(\d+(?:\.\d+)?)(?=(?:\s+\d+){2}|\s*$)/dg));
		if (detail === 'bgp') {
			const path = /\bAS-Path: ([\d.{}() ]+)/d.exec(raw) ?? (groups ? null : /^\s*((?:\{[\d, ]+\}|\([\d. ]+\)|\d+(?:\.\d+)?)(?: (?:\{[\d, ]+\}|\([\d. ]+\)|\d+(?:\.\d+)?))*)(?:,? ?\([A-Za-z].*|, .*)?$/d.exec(raw));
			show.communities = /communit|\bRT:|^Imported from|^Route Distinguisher|^\d+:\d+(?::|\s|$)|^BGP routing table entry for \S*:/i.test(line);
			if (path) show.as.push(...within(raw, path.indices![1]!));
			groups = /update-groups:$/.test(line) || (groups && /^[\d\s]+$/.test(line));
		}
		if (/\btunnelid: 0x/.test(raw)) show.hexAddress = true;
		if (detail === 'ospf') {
			const starts = /^(?:\(Link ID\) Network\S* number|Link State ID|Prefix Address):\s*(\S+)/i.exec(line)?.[1];
			const mask = /^(?:\(Link Data\) )?Network Mask:\s*(\S+)|^Prefix Length:\s*(\d+)/i.exec(line);
			if (starts) network = starts;
			else if (mask && network) {
				const length = mask[2] ? Number(mask[2]) : mask[1].startsWith('/') ? Number(mask[1].slice(1)) : bitsOf(mask[1]);
				// A LAN is named after an address of its router, which is no network.
				if (length !== null && !/^\//.test(mask[1] ?? '')) networks.set(network, Math.max(length, networks.get(network) ?? 0));
				network = null;
			}
		}
		lines.set(n, show);
	});
	for (const table of reading.tables) for (const { route } of table.items.values()) if (route) networks.set(formatAddress(route.value, route.family), route.length);
	const unknown = reading.runs.flatMap((run) => (run.command && run.other && !known.has(run.line) && !/^sh\w*\s+(?:run|start|conf|tech|derived)/i.test(run.command) ? [{ line: run.line, command: run.command }] : []));
	return { lines, networks, unknown };
}

function bitsOf(mask: string): number | null {
	const numbers = mask.split('.').map(Number);
	if (numbers.length !== 4 || numbers.some((n) => !(n >= 0 && n <= 255))) return null;
	const bits = numbers.map((n) => n.toString(2).padStart(8, '0')).join('');
	return /^1*0*$/.test(bits) ? bits.replaceAll('0', '').length : null;
}
