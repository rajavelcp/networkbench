// The commands that turn a running configuration into an intended one, for Cisco IOS-XE and
// NX-OS, and the commands that undo them.
//
// Both configurations are read into trees (tree.ts) and compared section by section: a line is
// matched by the lines it sits under. For each difference a rule gives the command:
//
// - A line that sets a single value (description, mtu, ip address, switchport access vlan...)
//   is replaced by setting the new value; removed, it is negated without its value
//   ("no description").
// - "no X" and "X" are the two states of one setting: each undoes the other.
// - Other lines are negated with "no" before the whole line. Where no rule covers the line, that
//   form is used and marked "check".
// - Sections that go away are removed with the command for their kind; a physical interface
//   cannot be removed, so it is reset with "default interface".
// - Lists where order matters are changed by sequence number. An IOS ACL without sequence numbers
//   can only grow at the end or lose entries; any other change recreates it, with a warning. So
//   can a prefix-list with entries that have no number (Cisco's own examples edit both that way).
// - An entry that moves to another number: IOS makes no change for an entry the list already has
//   (IOS XE, "IP Access List Entry Sequence Numbering"), so the old one goes first; the NX-OS ACL
//   guide adds the new one first, to keep the traffic covered. That IOS prefix-lists refuse a second
//   copy too is assumed, not read; removing first is right either way.
//
// The commands are ordered so nothing refers to an object that does not exist yet: features and
// definitions (VRFs, VLANs, ACLs, prefix-lists, route-maps...) are added before the sections
// that use them, and removed after those sections stop using them.
import { type Platform, type PlatformChoice, detectPlatform } from '../platform';
import { type AuditFinding, type ConfigObject, audit, interfaceName } from './references';
import { fullNames, readBoth, sameEntry } from './remediate-read';
import { untestedParts, untestedWarning } from './remediate-untested';
import { commandFor } from './removal';
import { type ConfigLine, parseTree } from './tree';

export type NoteLevel = 'check' | 'warning';

export interface ScriptLine {
	text: string;
	note?: { level: NoteLevel; message: string };
}

export interface Block {
	context: string[];
	lines: ScriptLine[];
}

export interface SectionSummary {
	section: string;
	added: number;
	removed: number;
	changed: number;
}

export interface Remediation {
	platform: Platform;
	blocks: Block[];
	text: string;
	warnings: string[];
	checks: number;
	summary: SectionSummary[];
	// Faults in the intended configuration that the running one does not have.
	intendedFindings: AuditFinding[];
}

// --- Reading

interface Node {
	text: string;
	key: string;
	lower: string;
	children: Node[];
	source: ConfigLine;
}

// Lines the device adds to its output that are not configuration.
const NOISE = /^(building configuration|current configuration|version\s|end$|last configuration change|nvram config last updated|ntp clock-period|command:|time:)/i;

const squash = (s: string) => s.replace(/[ \t]+/g, ' ').trim();

function toNodes(lines: ConfigLine[], top = true, parent = ''): Node[] {
	const nodes = lines
		.filter((l) => !(top && NOISE.test(l.text)))
		.map((l) => {
			// A banner's text is kept as it is, spaces too.
			const text = /^banner\s/i.test(l.text) ? l.text : squash(l.text);
			return { text, key: keyOf(text, parent), lower: text.toLowerCase(), children: joinVlanLists(toNodes(l.children, false, text)), source: l };
		});
	return oncePerKey(nodes);
}

// A section written twice (two "interface Gi1" blocks) is one section, and of two lines for one
// setting the last holds, as when the text is typed in.
function oncePerKey(nodes: Node[]): Node[] {
	const out: (Node | null)[] = [];
	const seen = new Map<string, number>();
	for (const n of nodes) {
		const i = VLAN_LIST.test(n.lower) ? undefined : seen.get(n.key);
		const o = i === undefined ? null : out[i];
		const section = !!o && (o.children.length > 0 || n.children.length > 0 || n.key.startsWith('interface '));
		if (i !== undefined && o && section && sameName(o, n)) {
			out[i] = { ...o, children: joinVlanLists(oncePerKey([...o.children, ...n.children])) };
			continue;
		}
		if (i !== undefined && o && !section && sameName(o, n) && (n.key.startsWith('=') || n.lower.startsWith('no ') !== o.lower.startsWith('no '))) out[i] = null;
		seen.set(n.key, out.length);
		out.push(n);
	}
	return out.filter((n) => n !== null);
}

// The same line, but for how an interface in it is spelled and the case of the words a rule reads.
// "force" is only for the moment a channel-group is set: NX-OS does not show it.
const plain = (text: string) => fullNames(sameEntry(text)).replace(/^(channel-group \d+) force\b/i, '$1');
const sameText = (a: string, b: string) => a === b || plain(a) === plain(b);
// Whether two lines with one key are about the same thing: names are case-sensitive.
const sameName = (a: Node, b: Node) => a.key.startsWith('=') || sameInterface(a, b) || sameText(a.text.replace(/^no /, ''), b.text.replace(/^no /, ''));

// --- Lists of VLANs

// The lines that hold a list of VLANs and take "add" and "remove": the VLANs a trunk allows or
// prunes, and private VLAN trunks, mappings and associations.
const VLAN_LIST = /^(switchport trunk (?:allowed|pruning) vlan|switchport private-vlan trunk allowed vlan|switchport private-vlan mapping (?:trunk )?\d+|private-vlan (?:mapping|association)) (?:(add|remove|except) )?(all|none|[\d,-]+)$/i;
const MAX_VLAN = 4094;

interface VlanList {
	command: string;
	vlans: Set<number>;
	every: Set<number>;
}

// Only VLANs 2 to 1001 can be pruned.
const everyVlan = (command: string) => (/ pruning /i.test(command) ? vlanIds('2-1001') : vlanIds(`1-${MAX_VLAN}`));

// The VLANs that lines of one command name together, or null when they do not start from a whole list.
function vlanList(texts: string[]): VlanList | null {
	let list: VlanList | null = null;
	for (const text of texts) {
		const m = VLAN_LIST.exec(text);
		if (!m) return null;
		const [command, word, value] = [m[1], m[2]?.toLowerCase(), m[3].toLowerCase()];
		const every = everyVlan(command);
		const named = value === 'all' ? every : value === 'none' ? new Set<number>() : vlanIds(value);
		if (!word) list = { command, every, vlans: new Set(named) };
		else if (word === 'except') list = { command, every, vlans: new Set([...every].filter((v) => !named.has(v))) };
		else if (!list) return null;
		else for (const v of named) word === 'add' ? list.vlans.add(v) : list.vlans.delete(v);
	}
	return list;
}

// A long list is written over several lines ("... vlan 1-10", then "... vlan add 20"), which are
// one setting: the first line alone would take the VLANs of the others off the trunk. They are
// compared as one line, and written out again by vlanLines.
function joinVlanLists(nodes: Node[]): Node[] {
	const byCommand = new Map<string, Node[]>();
	for (const n of nodes) {
		const command = VLAN_LIST.exec(n.lower)?.[1];
		if (command) byCommand.set(command, [...(byCommand.get(command) ?? []), n]);
	}
	let out = nodes;
	for (const lines of byCommand.values()) {
		const list = lines.length > 1 ? vlanList(lines.map((n) => n.text)) : null;
		if (!list) continue;
		const text = `${list.command} ${list.vlans.size === MAX_VLAN ? 'all' : ranges([...list.vlans]) || 'none'}`;
		out = out.filter((n) => n === lines[0] || !lines.includes(n)).map((n) => (n === lines[0] ? { ...n, text, lower: text.toLowerCase() } : n));
	}
	return out;
}

const sameVlans = (a: string, b: string) => {
	const [x, y] = [vlanList([a]), vlanList([b])];
	return !!x && !!y && x.vlans.size === y.vlans.size && [...x.vlans].every((v) => y.vlans.has(v));
};

// A line to set, with a long list of VLANs cut into lines the way the device writes it.
const VLANS_PER_LINE = 40;
function toSet(text: string): ScriptLine[] {
	const m = VLAN_LIST.exec(text);
	if (!m || m[2] || m[3].split(',').length <= VLANS_PER_LINE) return [{ text }];
	return vlanLines(m[1], m[3], (i) => (i ? 'add ' : ''));
}

function vlanLines(command: string, list: string, word: (index: number) => string): ScriptLine[] {
	const parts = list.split(',');
	const out: ScriptLine[] = [];
	for (let i = 0; i < parts.length; i += VLANS_PER_LINE) out.push({ text: `${command} ${word(i)}${parts.slice(i, i + VLANS_PER_LINE).join(',')}` });
	return out;
}

// A line that goes from one list to another: only the VLANs that differ, with add and remove, so
// a VLAN the pasted running configuration does not show stays. From or to every VLAN or none the
// whole list is set, as is a line this does not read.
function changeTo(from: string, to: string): ScriptLine[] {
	const [was, is] = [vlanList([from]), vlanList([to])];
	const whole = (l: VlanList) => l.vlans.size === 0 || l.vlans.size === l.every.size;
	if (!was || !is || whole(was) || whole(is)) return toSet(to);
	const lines = (word: string, a: Set<number>, b: Set<number>) => {
		const differ = [...a].filter((v) => !b.has(v));
		return differ.length ? vlanLines(is.command, ranges(differ), () => `${word} `) : [];
	};
	return [...lines('add', is.vlans, was.vlans), ...lines('remove', was.vlans, is.vlans)];
}

// --- Line rules

interface Replace {
	re: RegExp;
	// The section the line has to be in, for words that mean something else in another one.
	in?: RegExp;
	// "no" plus these first words removes the setting ("no description"); otherwise "no" plus the
	// whole line.
	negateWords?: number;
	// The old line must be removed before the new one is set.
	removeFirst?: boolean;
	// What is removed first is the whole old line, though "no" plus the first words removes the setting.
	removeWhole?: boolean;
	// The matched text holds a name, and names are case-sensitive.
	cased?: boolean;
	// An option that a new line without it may leave in place, so the old line goes first then.
	option?: RegExp;
	// What the line sets, when that is not the matched text itself (an ACL's direction, not its name).
	slot?: (m: RegExpExecArray) => string;
}

// A user's line with a password or secret. A user can have other lines too (autocommand, a second
// role, an SSH key), which stay lines of their own.
const CREDENTIAL = /^username \S+(?= (?:.* )?(?:password|secret|nopassword)\b)/i;

// Lines that set one value: the matched text is the key, so a new value replaces the old one.
const HSRP = /^hsrp \d+( ipv6)?$/i;
const VPC = /^vpc domain /i;
const REPLACE: Replace[] = [
	// First hop redundancy. Cisco's node utils reset an NX-OS group's address and authentication first.
	{ in: HSRP, re: /^(priority|timers|mac-address|name)(?= )/i },
	{ in: HSRP, re: /^preempt\b/i, option: / delay /i },
	{ in: HSRP, re: /^authentication\b/i, removeFirst: true },
	{ in: /^hsrp \d+$/i, re: /^ip(?= (?!.*\bsecondary\b))/i, removeFirst: true },
	{ in: /^vrrp \d+$/i, re: /^(priority|address(?!.*\bsecondary\b)|advertisement-interval)(?= )/i },
	{ re: /^(standby|hsrp) version(?= )/i },
	{ re: /^standby \d+ preempt\b/i, option: / delay /i },
	// vPC, from Ansible's nxos_vpc.
	{ in: VPC, re: /^(role priority|system-priority|delay restore( interface-vlan| orphan-port)?|system-mac)(?= [\da-f.]+$)/i },
	{ in: VPC, re: /^auto-recovery\b/i },
	{ in: VPC, re: /^peer-gateway\b/i, option: / exclude-/i },
	{ re: /^vpc(?= \d+$)/i, removeFirst: true },
	// The system always has a queuing and a network-qos policy: another one takes its place.
	{ in: /^system qos$/i, re: /^service-policy type (network-qos|queuing (input|output))(?= \S+$)/i },
	{ in: /^vlan access-map /i, re: /^action(?= )/i },
	// EIGRP and IS-IS values. Taken away first, some of them reset every neighbor once more.
	{ re: /^(eigrp router-id|variance|distance eigrp|autonomous-system)(?= )/i },
	{ re: /^ip (bandwidth-percent|hello-interval|hold-time|authentication (mode|key-chain)) eigrp \S+/i },
	{ in: /^af-interface /i, re: /^(hello-interval|hold-time|bandwidth-percent|authentication (mode|key-chain))(?= )/i },
	{ re: /^is-type(?= )/i },
	{ re: /^(isis (metric|priority|hello-interval|hello-multiplier|csnp-interval)) \S+( level-\S+)?$/i, slot: (m) => `${m[1]}${m[3] ?? ''}` },
	{ re: /^isis circuit-type(?= )/i },
	// Multicast. An interface has one PIM mode, and without one it leaves PIM.
	{ re: /^ip pim (sparse|dense|sparse-dense)-mode$/i, slot: () => 'ip pim mode' },
	{ re: /^ip (pim|igmp) [\w-]+(?= \d+$)/i },
	{ re: /^ip multicast-routing( vrf \S+)?(?= distributed$|$)/i, option: / distributed$/i },
	{ re: /^description\b/i, negateWords: 1 },
	{ re: /^hostname\b/i },
	{ re: /^mtu\b/i, negateWords: 1 },
	{ re: /^bandwidth\b/i, negateWords: 1 },
	{ re: /^speed\b/i, negateWords: 1 },
	{ re: /^duplex\b/i, negateWords: 1 },
	{ re: /^ip address(?=$| (?!.*\bsecondary\b))/i, negateWords: 2 },
	{ re: /^switchport mode\b/i, negateWords: 2 },
	{ re: /^switchport access vlan\b/i, negateWords: 3 },
	{ re: /^switchport trunk native vlan\b/i, negateWords: 4 },
	{ re: /^switchport trunk allowed vlan\b/i, negateWords: 4 },
	{ re: /^switchport trunk pruning vlan\b/i, negateWords: 4 },
	{ re: /^switchport voice vlan\b/i, negateWords: 3 },
	{ re: /^switchport private-vlan trunk allowed vlan\b/i, negateWords: 5 },
	{ re: /^switchport private-vlan mapping (trunk )?\d+\b/i },
	{ re: /^private-vlan (mapping|association)\b/i, negateWords: 2 },
	{ re: /^encapsulation dot1q\b/i, negateWords: 2 },
	{ re: /^channel-group\b/i, negateWords: 1, removeFirst: true },
	{ re: /^vrf member\b/i },
	{ re: /^(ip )?vrf forwarding\b/i },
	{ re: /^(ip router ospf|ipv6 router ospfv3) \S+ area\b/i },
	{ re: /^ip ospf network\b/i, negateWords: 3 },
	{ re: /^(ip ospf|ospfv3|ipv6 ospf) (cost|hello-interval|dead-interval|priority|retransmit-interval|transmit-delay)\b/i },
	{ re: /^router-id\b/i, negateWords: 1 },
	// Process settings with one value, set over the old one: "no" first would reset every session, or run
	// the process on its defaults in between.
	{ re: /^(bgp router-id|(bgp )?cluster-id|timers (bgp|throttle spf|throttle lsa)|auto-cost reference-bandwidth|default-metric|distance bgp|maximum-paths( ibgp| eibgp)?(?= \d))(?= |$)/i },
	{ re: /^distance(?= \d+$)/i },
	// A network or a default route keeps going out while its route-map changes.
	{ re: /^network (\S+\/\d+|\d\S+ mask \S+|\d\S+)(?= route-map \S+$|$)/i, option: / route-map /i },
	// A neighbor inherits from one template of each kind.
	{ re: /^(neighbor \S+ inherit peer-(session|policy)|inherit peer(?= ))/i },
	{ re: /^neighbor \S+ default-originate(?= route-map |$)/i, option: / route-map /i },
	{ re: /^(boot nxos|copp profile|fabric forwarding anycast-gateway-mac)\b/i },
	{ re: /^remote-as\b/i },
	// IOS: a new remote-as is set over the old one. "no neighbor X remote-as" would delete the
	// neighbor and everything configured for it (description, password, route-maps, activate).
	{ re: /^neighbor \S+ remote-as\b/i },
	// Set over the old one: between "no neighbor X route-map OLD out" and the new line, every route
	// would be sent to the neighbor.
	{ re: /^neighbor \S+ (description|password|update-source|ebgp-multihop|local-as|weight|timers|maximum-prefix|advertisement-interval|ttl-security|version)\b/i },
	{ re: /^(neighbor \S+ (?:route-map|prefix-list|filter-list|distribute-list)) \S+ (in|out)$/i, slot: (m) => `${m[1]} ${m[2]}` },
	{ re: /^(route-map|prefix-list|filter-list) \S+ (in|out)$/i, slot: (m) => `${m[1]} ${m[2]}` },
	{ re: /^(peer-keepalive|ip default-gateway|spanning-tree mode|ip (?:tacacs|radius) source-interface|snmp-server (?:location|contact))\b/i },
	{ re: /^spanning-tree vlan \S+ priority\b/i },
	{ re: /^standby( \d+)? (priority|timers|name|authentication|ip(?!.*\bsecondary\b))(?= |$)/i },
	{ re: /^(ip|ipv6) mtu\b/i },
	{ re: /^ip tcp adjust-mss\b/i },
	{ re: /^tunnel (source|destination|mode)\b/i, negateWords: 2 },
	// OSPF area types: whether "no area 1 stub no-summary" takes the area type or only the option is
	// not stated, so a removal names no option and a change sends the whole old line before the new.
	{ re: /^area \S+ (stub|nssa)(?! translate)\b/i, negateWords: 3, removeFirst: true, removeWhole: true },
	{ re: /^default-information originate\b/i, negateWords: 2, removeFirst: true, removeWhole: true },
	{ re: /^ip sla schedule \d+/i, negateWords: 4, removeFirst: true },
	{ re: /^(ip|ipv6) prefix-list \S+ description\b/i, cased: true },	{ re: /^update-source\b/i, negateWords: 1 },
	{ re: /^ebgp-multihop\b/i, negateWords: 1 },
	// A port holds one policy for each direction, and may refuse a second one.
	{ re: /^service-policy (type \S+ )?(input|output)\b/i, removeFirst: true },
	{ re: /^((?:ip|ipv6|mac)(?: port)? (?:access-group|traffic-filter)) \S+ (in|out)\b/i, slot: (m) => `${m[1]} ${m[2]}` },
	// How people log in to the device. The new value is set over the old one, never "no" first: a
	// session that drops between the two lines could not be opened again. From Cisco's command
	// references, Ansible's ios_user and nxos_user modules, and hier_config's NX-OS rules (exec-timeout,
	// transport input, access-class, username), not from a device.
	{ re: CREDENTIAL, negateWords: 2, cased: true },
	{ re: /^enable (secret|password)( level \d+)?(?= )/i },
	{ re: /^aaa (authentication|authorization|accounting) (commands \d+|(?!commands\b)\S+) \S+(?= (?!fallback\b))/i, cased: true },
	{ re: /^(tacacs|radius)-server (key|timeout)\b/i, negateWords: 2 },
	{ re: /^address (ipv4|ipv6)\b/i, negateWords: 2 },
	// A typed key ("key 7 0822..."), not a key chain's "key 1".
	{ re: /^key(?= \d \S+$)/i, negateWords: 1 },
	{ re: /^exec-timeout\b/i, negateWords: 1 },
	{ re: /^transport (input|output|preferred)\b/i },
	{ re: /^login(?= local$| authentication \S+$|$)/i },
	{ re: /^password\b/i },
	{ re: /^((?:ip |ipv6 )?access-class) \S+ (in|out)\b/i, slot: (m) => `${m[1]} ${m[2]}` },
	{ re: /^ip ssh (version|time-out|authentication-retries|source-interface)\b/i, negateWords: 3 },
	{ re: /^spanning-tree port type\b/i },
	// "cli doesn't support overwriting" (Cisco's node utils for NX-OS, vlan.rb).
	{ re: /^vn-segment\b/i, negateWords: 1, removeFirst: true },
	{ re: /^name\b/i, negateWords: 1 },
	{ re: /^revision\b/i, negateWords: 1 },
	{ re: /^rd\b/i, removeFirst: true },
	{ re: /^vni \d+$/i },
	{ re: /^source-interface\b/i, negateWords: 1 },
	{ re: /^ip domain[- ]name\b/i },
	{ re: /^clock timezone\b/i },
	{ re: /^banner \S+/i, negateWords: 2 },
	// Entries numbered by sequence: NX-OS ACL lines, prefix-list and list entries with "seq".
	{ re: /^\d+(?= )/, removeFirst: true },
	{ re: /^(ip|ipv6) prefix-list \S+ seq \d+(?= )/i, removeFirst: true, cased: true },
	{ re: /^ip (as-path access-list|community-list (standard|expanded)) \S+ seq \d+(?= )/i, removeFirst: true, cased: true },
];

// Lines removed with "no" and the whole line: known to be right for these.
const FULL_NEGATION = [
	/^(ip|ipv6) helper-address\b/i,
	/^ip dhcp relay address\b/i,
	/^logging (host|server)\b/i,
	/^ntp server\b/i,
	/^snmp-server\b/i,
	/^neighbor\b/i,
	/^network\b/i,
	/^redistribute\b/i,
	/^(ip|ipv6) route\b/i,
	/^(ip|ipv6|mac)( port)? (access-group|traffic-filter)\b/i,
	/^service-policy\b/i,
	/^match\b/i,
	/^set\b/i,
	/^(ip|ipv6) prefix-list\b/i,
	/^route-target\b/i,
	/^member vni\b/i,
	/^mcast-group\b/i,
	/^ip (pim|igmp)\b/i,
	/^spanning-tree\b/i,
	/^lldp\b/i,
	/^ip ospf\b/i,
	/^ip router ospf\b/i,
	/^maximum-paths\b/i,
	/^send-community\b/i,
	/^advertise\b/i,
	/^(ip|ipv6) address \S+( \S+)? secondary$/i,
	/^ipv6 address\b/i,
	/^vrf member\b/i,
	/^(ip )?vrf forwarding\b/i,
	/^channel-group\b/i,
	/^feature\b/i,
	/^switchport$/i,
	/^ip domain[- ]name\b/i,
	/^(permit|deny|remark)\b/i,
	/^standby\b/i,
	/^(host \d|\d+\.\d+\.\d+\.\d+(\/| \d))/i,
	/^vpc\b/i,
	/^(ip router (eigrp|isis)|ip (hello-interval|hold-time|authentication (mode|key-chain)|summary-address) eigrp|eigrp|variance|net|is-type|metric-style|isis)\b/i,
	/^ip (multicast-routing|msdp)\b/i,
	/^vlan filter\b/i,
	/^(preempt|timers|authentication|ip \S+( secondary)?$|peer-gateway|peer-switch|layer3 peer-router|auto-recovery|system-mac)\b/i,
	/^vrrp\b/i,
	/^hsrp\b/i,
	/^police\b/i,
	/^priority\b/i,
	/^class\b/i,
	/^remote-as\b/i,
	/^inherit\b/i,
	/^password\b/i,
	/^address-family\b/i,
	/^(route-map|prefix-list|filter-list) \S+ (in|out)$/i,
	/^ip (mtu|tcp adjust-mss|default-gateway)\b/i,
	/^peer-keepalive\b/i,
	/^rd\b/i,
	/^passive-interface\b/i,
	/^ip nat\b/i,
	// Read in Cisco's node utils and Ansible's modules, as "no" and the whole line.
	/^(ip ospf|ospfv3|ipv6 ospf|ipv6 router ospfv3)\b/i,
	/^(auto-cost|default-metric|aggregate-address|suppress-inactive|cluster-id|log-neighbor-changes|log-adjacency-changes)\b/i,
	/^(next-hop-self|route-reflector-client|soft-reconfiguration|as-override|allowas-in|default-originate|disable-peer-as-check)\b/i,
	/^(bgp router-id|timers (bgp|throttle)|distance)\b/i,
	/^area \S+ (range|authentication|default-cost|filter-list|virtual-link)\b/i,
];

const WARN_ON: [RegExp, string][] = [
	[/^switchport$/i, 'Removing "switchport" turns the port into a routed port.'],
	[/^feature\b/i, 'Removing a feature removes all the configuration that depends on it.'],
	[/^no shutdown$/i, 'This shuts the interface down.'],
	[/^boot nxos\b/i, 'Without this line, check which image the switch starts with at the next reload.'],
	[/^no switchport$/i, 'This turns the port into a switch port, which removes its IP configuration.'],
];

// Lines a running configuration shows with "no" for what is off anyway. When the intended one leaves
// such a line out, there is nothing to turn on: "aaa new-model" would change how everyone logs in.
const OFF_ANYWAY = /^no (aaa new-model|ip address|ipv6 address|auto-summary|synchronization|ip directed-broadcast|feature \S+)$/i;
const LEFT_OFF = /^no ip http (server|secure-server)$/i;

// The protocol a "redistribute" line names, without its options.
const REDISTRIBUTE = /^redistribute (?:vrf \S+ |maximum-prefix\b)?(?:(?:ospfv3|ospf|eigrp|bgp|isis|rip)(?: (?!level|metric|route-map|route-policy|ip\b|match|tag\b|clns|subnets|include-connected|nssa-only|vrf\b|maximum-prefix)\S+)?|[a-z][\w-]*)/i;
const REDISTRIBUTE_OPTION = /^(metric-type|metric|route-map|tag|match|subnets|include-connected|nssa-only|level-\S+)$/i;

export function keyOf(text: string, parent = ''): string {
	const lower = text.toLowerCase();
	// "no X" and "X" are two states of one setting.
	if (lower.startsWith('no ')) return keyOf(text.slice(3), parent);
	if (lower === 'shutdown') return 'shutdown';
	if (/^interface\s/i.test(text)) return `interface ${interfaceName(text.slice(10))}`;
	for (const rule of REPLACE) {
		const m = !rule.in || rule.in.test(parent) ? rule.re.exec(text) : null;
		if (!m) continue;
		const slot = (rule.slot?.(m) ?? m[0]).trim();
		return `=${rule.cased ? slot : slot.toLowerCase()}`;
	}
	const redistribute = REDISTRIBUTE.exec(text);
	if (redistribute) return `=${redistribute[0].toLowerCase()}`;
	// IOS IPv6 ACL entries end with their sequence number.
	const seq = /\bsequence (\d+)$/i.exec(text);
	if (seq) return `=sequence ${seq[1]}`;
	return fullNames(sameEntry(lower));
}

const ruleOf = (text: string, parent = '') => REPLACE.find((r) => (!r.in || r.in.test(parent)) && r.re.test(text));

const VPC_DEFAULTS: [RegExp, string, string?][] = [
	[/^role priority /i, 'role priority 32667'],
	[/^system-priority /i, 'system-priority 32667'],
	[/^delay restore interface-vlan /i, 'delay restore interface-vlan 10'],
	[/^delay restore orphan-port /i, 'delay restore orphan-port 0'],
	[/^delay restore \d/i, 'delay restore 30', 'This sets the default. One Cisco source gives 30 seconds and another 60, so check the default of your release.'],
];

// The command that removes a line, and whether a rule covers it.
function negate(text: string, platform: Platform, context: string[] = []): ScriptLine[] {
	// "no" and the line itself both override "passive-interface default"; "default" takes the line away
	// (NX-OS OSPFv2 guide). With "no" first, one makes the interface active and the other passive.
	const passive = /^(?:no )?((?:ip ospf|ospfv3) passive-interface|isis passive-interface(?: level-\S+)?)$/i.exec(text);
	const value = platform === 'nxos' && VPC.test(context.at(-1) ?? '') && VPC_DEFAULTS.find(([re]) => re.test(text));
	// NX-OS refuses "no" for some of these, so the default is set (Ansible's nxos_vpc).
	if (value) return [{ text: value[1], ...(value[2] ? { note: { level: 'check', message: value[2] } as const } : {}) }];
	if (VPC.test(context.at(-1) ?? '') && /^auto-recovery reload-delay /i.test(text)) return [{ text: 'auto-recovery reload-delay 240' }, { text: 'no auto-recovery' }];
	if (platform === 'nxos' && passive) return [{ text: `default ${passive[1]}` }];
	const warn = WARN_ON.find(([re]) => re.test(text));
	const note = (line: string, known: boolean): ScriptLine => ({
		text: line,
		note: warn ? { level: 'warning', message: warn[1] } : known ? undefined : { level: 'check', message: 'No rule is known for removing this command, so the tool put "no" before the whole line, the usual form. Check it.' },
	});
	if (/^no\s/i.test(text)) {
		// IOS shows nothing for an interface that is up, so a missing "no shutdown" is no difference there.
		if (OFF_ANYWAY.test(text) || LEFT_OFF.test(text) || (platform === 'ios' && /^no shutdown$/i.test(text))) return [];
		// A neighbor is off by default in every address family but IPv4 unicast, which remediate-read.ts settles.
		if (/^no neighbor \S+ activate$/i.test(text)) return [];
		if (warn || /^no shutdown$/i.test(text)) return [note(text.slice(3), true)];
		return [{ text: text.slice(3), note: { level: 'check', message: 'The running configuration has this turned off and the intended one does not mention it, so this turns it back on. Check that this is meant.' } }];
	}
	if (platform === 'ios' && CREDENTIAL.test(text)) {
		const user = text.split(' ')[1];
		return [{ text: `no username ${user}`, note: { level: 'warning', message: `IOS asks to confirm this: enter the line by itself, and not while logged in as ${user}. In a paste, the next line would answer the question.` } }];
	}
	if (platform === 'ios' && /^login( local)?$/i.test(text) && /^line /i.test(context[0] ?? '')) {
		return [{ text: `no ${text}`, note: { level: 'warning', message: 'Without "aaa new-model", this lets anyone who can reach the line in without a password.' } }];
	}
	// Cisco's reference, "Using the no Form of the redistribute Command": under BGP, OSPF and RIP, "no
	// redistribute static route-map X" removes only the route-map, and leaves "redistribute static"
	// in place with no filter. Without the options the whole line goes under every protocol.
	if (platform === 'ios' && /^redistribute /i.test(text)) return [{ text: `no ${REDISTRIBUTE.exec(text)?.[0] ?? text}` }];
	if (/^shutdown$/i.test(text)) return [note('no shutdown', true)];
	const seq = /^(\d+) /.exec(text);
	if (seq) return [note(`no ${seq[1]}`, true)];
	const rule = ruleOf(text, context.at(-1));
	// NX-OS can want the current value here (Cisco's node utils, bgp.rb).
	if (platform === 'nxos' && /^router-id /i.test(text) && /^router bgp /i.test(context[0] ?? '')) return [note(`no ${text}`, true)];
	if (rule?.negateWords) return [note(`no ${text.split(' ').slice(0, rule.negateWords).join(' ')}`, true)];
	return [note(`no ${text}`, FULL_NEGATION.some((re) => re.test(text)))];
}

// What goes before a new value when the old one does not simply give way to it.
function clearing(from: string, to: string, platform: Platform, context: string[]): ScriptLine[] {
	const rule = ruleOf(to, context.at(-1));
	if (VPC.test(context.at(-1) ?? '') && /^auto-recovery reload-delay /i.test(from) && /^auto-recovery$/i.test(to)) return [{ text: 'auto-recovery reload-delay 240' }];
	if (rule?.removeWhole || (rule?.option?.test(from) && !rule.option.test(to))) return [{ text: `no ${from}` }];
	return rule?.removeFirst || /\bsequence \d+$/i.test(to) ? negate(from, platform, context) : [];
}

// A "redistribute" line whose options change. The new line sets its options over the old ones, so the
// ones it no longer has are taken off, by name where the protocol removes only what is named.
function redistributeChange(from: string, to: string, context: string[]): ScriptLine[] {
	const base = REDISTRIBUTE.exec(from)![0];
	const options = (text: string) => {
		const found = new Map<string, string>();
		let name = '';
		for (const word of text.slice(REDISTRIBUTE.exec(text)![0].length).split(' ').filter(Boolean)) {
			if (REDISTRIBUTE_OPTION.test(word)) name = word.toLowerCase();
			found.set(name, found.has(name) ? `${found.get(name)} ${word}` : word);
		}
		return found;
	};
	const [was, is] = [options(from), options(to)];
	const gone = [...was].filter(([name, value]) => !is.has(name) || (name === 'match' && is.get(name) !== value)).map(([, value]) => value);
	if (!gone.length) return [{ text: to }];
	const some = /^router (bgp|ospf|ospfv3|rip)\b/i.test(context[0] ?? '');
	return [{ text: some ? `no ${base} ${gone.join(' ')}` : `no ${base}` }, { text: to }];
}

// A user whose line changes. The new line is set over the old one, except where the device does
// not take that: IOS refuses a secret for a user with a password, and the reverse.
function userChange(from: string, to: string, platform: Platform): ScriptLine[] {
	const user = to.split(' ')[1];
	const option = (text: string, name: string) => new RegExp(`\\s${name} (\\S+)`, 'i').exec(text)?.[1];
	const type = (text: string) => /\s(password|secret|nopassword)\b/i.exec(text)![1].toLowerCase();
	if (platform === 'ios' && type(from) !== type(to)) {
		return [
			{
				text: `no username ${user}`,
				note: {
					level: 'warning',
					message: `IOS does not take a ${type(to)} for a user with a ${type(from)}, so the user is removed and added again. IOS asks to confirm: enter this line by itself, and not while logged in as ${user}.`,
				},
			},
			{ text: to },
		];
	}
	const lines: ScriptLine[] = [{ text: to }];
	const [was, is] = [option(from, 'role'), option(to, 'role')];
	// NX-OS: a user can have several roles, so setting the new one keeps the old one.
	if (platform === 'nxos' && was && was !== is) lines.push({ text: `no username ${user} role ${was}`, note: { level: 'check', message: `Setting a role adds it, so the old one is removed after. Check that ${user} keeps the roles it needs.` } });
	else if (platform === 'ios' && option(from, 'privilege') && !option(to, 'privilege')) {
		lines[0].note = { level: 'check', message: `The new line sets no privilege level. Check that ${user} does not keep level ${option(from, 'privilege')}.` };
	}
	return lines;
}

// --- Section rules

const PHYSICAL = /^(ethernet|gigabitethernet|tengigabitethernet|fastethernet|twentyfivegige|twentyfivegigabitethernet|fortygigabitethernet|fiftygige|hundredgige|twohundredgige|fourhundredgige|twogigabitethernet|fivegigabitethernet|appgigabitethernet|serial|cellular|mgmt)\d[\d/:]*$/;

const NESTED_REMOVE = [/^neighbor\b/i, /^address-family\b/i, /^template\b/i, /^class\b/i, /^vni \d+/i, /^member vni\b/i, /^vrf\b/i, /^key \d+$/i, /^hsrp \d+/i, /^af-interface\b/i];

// Sections that are always there: their lines can be removed, they cannot.
const ALWAYS = /^(system qos|control-plane( host| transit| cef-exception)?|topology base)$/i;

// Lines cannot be removed, except the vty lines past the first five on IOS.
const FIXED_LINE = /^line (?!vty (?:[5-9]|\d\d)\b)/;

function removeSection(n: Node, top: boolean): ScriptLine[] {
	const text = n.text;
	const lower = n.lower;
	if (top) {
		if (lower.startsWith('interface ')) {
			const name = interfaceName(text.slice(10));
			if (PHYSICAL.test(name)) return [{ text: `default ${text}`, note: { level: 'warning', message: /^mgmt/.test(name) ? 'This removes the address of the management interface. If you are connected through it, you lose the device.' : 'A physical interface cannot be removed; this resets it to its defaults.' } }];
			return [{ text: `no ${text}` }];
		}
		if (/^route-map \S+ (permit|deny) \d+$/i.test(text) || /^(ip|ipv6) access-list\b/i.test(text) || /^object-group\b/i.test(text) || /^(vrf (definition|context)|ip vrf|key chain)\b/i.test(text)) return [{ text: `no ${text}` }];
		if (/^route-map \S+$/i.test(text)) return [{ text: `no ${text}` }];
		if (/^line vty /i.test(text)) return [{ text: `no ${text}`, note: { level: 'warning', message: 'This removes the lines and closes the sessions on them. IOS may also remove the vty lines after them.' } }];
		if (/^vlan [\d,-]+$/i.test(text)) return [{ text: `no ${text}` }];
		if (/^(router \S+ \S+|router isis|vpc domain \d+)$/i.test(text)) return [{ text: `no ${text}` }];
		if (/^(track \d+|ip sla \d+)\b/i.test(text)) return [{ text: `no ${n.source.words.slice(0, lower.startsWith('track') ? 2 : 3).join(' ')}` }];
		if (/^(class-map|policy-map)\b/i.test(text)) {
			const kind = lower.startsWith('class-map') ? 'class-map' : 'policy-map';
			const made = commandFor({ kind, name: n.source.words.at(-1)! } as ConfigObject, n.source);
			if ('commands' in made) return made.commands.map((c) => ({ text: c }));
			return [{ text: `no ${text}`, note: { level: 'check', message: made.reason } }];
		}
		return [{ text: `no ${text}`, note: { level: 'check', message: 'No rule is known for removing this section, so the tool put "no" before its first line, the usual form. Check it.' } }];
	}
	if (NESTED_REMOVE.some((re) => re.test(text))) return [{ text: lower.startsWith('member vni') ? `no ${text.split(' ').slice(0, 3).join(' ')}` : `no ${text}` }];
	return [{ text: `no ${text}`, note: { level: 'check', message: 'No rule is known for removing this section, so the tool put "no" before its first line, the usual form. Check it.' } }];
}

// --- Order

// Where a top-level section goes: definitions before the lines that use them, and removed after.
function rankOf(text: string): number | null {
	const t = text.toLowerCase();
	if (/^(vrf (definition|context)|ip vrf|vlan( \d|$))/.test(t)) return 0;
	if (/^(object-group|key chain|ip sla)\b/.test(t)) return 1;
	if (/^(track|ip access-list|ipv6 access-list|access-list)\b/.test(t)) return 2;
	if (/^((ip|ipv6) prefix-list|ip as-path|ip community-list)\b/.test(t)) return 3;
	if (/^class-map\b/.test(t)) return 4;
	if (/^route-map\b/.test(t)) return 5;
	if (/^vlan access-map\b/.test(t)) return 5;
	if (/^policy-map\b/.test(t)) return 6;
	// Before the port-channels that are in it.
	if (/^vpc domain\b/.test(t)) return 7;
	return null;
}

// Sections that others name and that no list above holds. Removed late like the rest, but only as
// sections: a single line of these commands can be a setting whose "no" would undo the new value.
const NAMED_SECTION = /^(flow (record|exporter|monitor)|crypto (ikev2|ipsec|isakmp (policy|profile)|keyring|map|dynamic-map)|bfd-template|template|parameter-map)\b/i;

// What a header names, for sections and lines where the rest of the header can change. The device
// holds one object by that name, so the old one must not be removed after the new one is set.
function identityOf(text: string): string | null {
	const forms: [RegExp, string][] = [
		[/^(route-map \S+) (?:permit|deny) (\d+)$/i, 'route-map'],
		[/^track (\d+)\b/i, 'track'],
		[/^(vpc domain) /i, 'vpc'],
		[/^class-map (?:type (\S+) )?(?:match-(?:any|all) )?(\S+)$/i, 'class-map'],
		[/^(?:ip vrf|vrf definition) (\S+)$/i, 'vrf'],
		[/^(ip access-list) (?:standard |extended )?(\S+)$/i, 'acl'],
		[/^object-group (?:ip |ipv6 )?(?:network|service|address|port|v6-network|v6-service) (\S+)/i, 'object-group'],
		[/^crypto ipsec (transform-set) (\S+)/i, 'transform-set'],
	];
	for (const [re, kind] of forms) {
		const m = re.exec(text);
		if (m) return `${kind} ${m.slice(1).join(' ')}`;
	}
	return null;
}

// Users, AAA servers and the groups of them: added before the method lists and lines that use
// them, with the users before "aaa new-model", which sends logins to them. Removed after every
// other change, in the reverse order, so a login works at each step.
const LOGIN_ORDER = [/^(username|enable)\b/i, /^aaa new-model$/i, /^(tacacs|radius)(-server)?\b/i, /^aaa group\b/i, /^aaa\b/i];

function phaseOf(text: string, removing: boolean, section = false): number {
	const login = LOGIN_ORDER.findIndex((re) => re.test(text));
	if (login >= 0) return removing ? 70 - login : login === 4 ? 50 : 20 + login;
	if (/^feature\b/i.test(text) || /^nv overlay\b/i.test(text)) return removing ? 95 : 0;
	const rank = NAMED_SECTION.test(text) && section ? 4 : rankOf(text);
	if (rank === null) return 50;
	return removing ? 90 - rank : 10 + rank;
}

// --- Comparing

interface Out {
	platform: Platform;
	blocks: (Block & { phase: number; section: string })[];
	summary: Map<string, SectionSummary>;
	warnings: Set<string>;
	// Where the intended configuration has interfaces passive unless they say otherwise.
	passive: Set<string>;
}

function count(out: Out, section: string, field: 'added' | 'removed' | 'changed', n = 1) {
	const s = out.summary.get(section) ?? { section, added: 0, removed: 0, changed: 0 };
	s[field] += n;
	out.summary.set(section, s);
}

function emit(out: Out, phase: number, section: string, context: string[], lines: ScriptLine[]) {
	if (lines.length) out.blocks.push({ phase, section, context, lines });
}

// A section and everything under it, as lines to add.
function addAll(n: Node, out: Out, phase: number, section: string, context: string[]) {
	emit(out, phase, section, context, toSet(n.text));
	const inside = [...context, n.text];
	const lines = inOrderToSet(n.children, inside);
	// IOS has the neighbors as plain lines, which its address families refer to.
	const late = (c: Node) => out.platform === 'ios' && /^address-family /i.test(c.text);
	for (const c of /^router bgp /i.test(inside[0]) ? [...lines.filter((c) => !late(c)), ...lines.filter(late)] : lines) addAll(c, out, phase, section, [...context, n.text]);
}

const sameInterface = (a: Node, b: Node) => /^interface\s/i.test(a.text) && a.key === b.key;

// The lines of an interface in an order the device takes: the port made routed, then its VRF, which
// removes the addresses set before it, then the primary address before the secondary ones.
function inOrderToSet<T extends { text: string }>(lines: T[], context: string[]): T[] {
	if (/^router bgp /i.test(context[0] ?? '')) return byRank(lines, bgpRank);
	// The address starts an HSRP group, so the rest of it goes first (NX-OS HSRP guide).
	if (HSRP.test(context.at(-1) ?? '')) return byRank(lines, (t) => (!/^ip /i.test(t) ? 0 : / secondary$/i.test(t) ? 2 : 1));
	if (context.length !== 1 || !/^interface /i.test(context[0])) return lines;
	let out = lines;
	const before = (first: RegExp, then: RegExp) => {
		const at = out.findIndex((l) => then.test(l.text));
		const late = out.filter((l, i) => i > at && first.test(l.text));
		if (at >= 0 && late.length) out = [...out.slice(0, at), ...late, ...out.slice(at).filter((l) => !late.includes(l))];
	};
	const LAYER3 = /^(ip|ipv6|standby|hsrp|vrrp|fabric forwarding)\b(?! vrf)/i;
	before(VRF_LINE, LAYER3);
	before(/^encapsulation dot1q\b/i, LAYER3);
	before(/^no switchport$/i, new RegExp(`${LAYER3.source}|${VRF_LINE.source}`, 'i'));
	before(/^ip address (?!.*\bsecondary\b)/i, /^ip address .*\bsecondary\b/i);
	// Groups above 255 need version 2.
	before(/^(standby|hsrp) version 2$/i, /^(standby|hsrp) \d{3,}/i);
	return out;
}

const byRank = <T extends { text: string }>(lines: T[], rank: (text: string) => number) => [...lines].sort((a, b) => rank(a.text) - rank(b.text));

// The lines of BGP in an order the device takes: templates and groups before the neighbors that use them,
// a neighbor's AS before the rest of it, and on IOS "activate" before the neighbor's other lines in an
// address family. NX-OS has a neighbor's address families under it, and those of the process come first.
function bgpRank(text: string): number {
	if (/^(no )?bgp /i.test(text)) return 0;
	if (/^template /i.test(text)) return 2;
	const m = /^(?:no )?neighbor \S+(?: (.+))?$/i.exec(text);
	if (m) return !m[1] ? 8 : /^peer-group$/i.test(m[1]) ? 3 : /^remote-as /i.test(m[1]) ? 4 : /^(peer-group|inherit peer-session) /i.test(m[1]) ? 5 : /^activate$/i.test(m[1]) ? 6 : 7;
	return /^vrf /i.test(text) ? 9 : 1;
}

const VRF_LINE = /^(vrf member|vrf forwarding|ip vrf forwarding)\b/i;

// IOS named ACLs show no sequence numbers: their entries are in order.
// The same goes for an intended ACL written without them.
const isEntryLine = (n: Node) => /^(\d+ |sequence \d+ )?(permit|deny|remark|evaluate)\b/i.test(n.text);
const isOrderedAcl = (n: Node) => /^(ip|ipv6) access-list /i.test(n.text) && n.children.some(isEntryLine) && n.children.filter(isEntryLine).every((c) => !/^(\d+|sequence \d+) /i.test(c.text) && !/\bsequence \d+$/i.test(c.text));

// An entry without its sequence number: what makes two entries the same to the device.
const unnumbered = (text: string) =>
	text
		.replace(/^(\d+|sequence \d+) /i, '')
		.replace(/ sequence \d+$/i, '')
		.replace(/^((?:ip|ipv6) prefix-list \S+|ip as-path access-list \S+|ip community-list (?:(?:standard|expanded) )?\S+) seq \d+ /i, '$1 ')
		.toLowerCase();
const entryBody = (text: string) => sameEntry(unnumbered(text));

// The running entries that leave their place while the same entry is set at another one.
function movedEntries(run: Node[], want: Node[]): Set<Node> {
	const wantByKey = new Map(want.map((n) => [n.key, n]));
	const runByKey = new Map(run.map((n) => [n.key, n]));
	const set = new Set(want.filter((w) => runByKey.get(w.key)?.text !== w.text).map((w) => entryBody(w.text)));
	return new Set(run.filter((r) => wantByKey.get(r.key)?.text !== r.text && set.has(entryBody(r.text))));
}

// The names in `run` that have to go and be added again for the list to end in the order of `want`,
// on a device that adds at the end.
function outOfOrder(run: string[], want: string[]): string[] {
	const kept = run.filter((n) => want.includes(n));
	const result = [...kept, ...want.filter((n) => !run.includes(n))];
	const first = result.findIndex((n, i) => want[i] !== n);
	return first < 0 ? [] : kept.slice(first);
}

// A static route up to its next hop, without distance, name, tag or track: the device holds one of
// each, so another distance for the same next hop needs the old line gone first.
const ROUTE = /^(ip|ipv6) route\b/i;
const routeId = (text: string) => {
	const m = /^((?:ip|ipv6) route (?:vrf \S+ )?(?:\S+\/\d+|\S+ \d+\.\d+\.\d+\.\d+)) (.+)$/i.exec(text);
	return (m ? `${m[1]} ${m[2].replace(/ (\d+|name|tag|track|permanent|global|multicast)( .*)?$/i, '')}` : text).toLowerCase();
};
// The old routes that can wait until the new ones are set, so the way back to whoever is connected
// is never missing.
// So can an old IS-IS NET with the system ID of a new one: the router keeps an ID throughout. It takes
// three NETs at most, and they have to share the system ID.
const systemId = (text: string) => /^net (?:\S*\.)?([\da-f]{4}\.[\da-f]{4}\.[\da-f]{4})\.00$/i.exec(text)?.[1].toLowerCase();
const waits = (r: Node, want: Node[]) =>
	(ROUTE.test(r.text) && !want.some((w) => routeId(w.text) === routeId(r.text))) || (!!systemId(r.text) && want.some((w) => systemId(w.text) === systemId(r.text)));

const MATCH_VALUES = /^(match (?:(?:ip|ipv6) (?:address|next-hop|route-source)(?: prefix-list)?|tag|community|extcommunity|as-path|interface)) (?!prefix-list )/i;

function diffChildren(runAll: Node[], wantAll: Node[], context: string[], out: Out, phase: number, section: string) {
	const { platform } = out;
	const neg = (text: string) => negate(text, platform, context);
	let run = runAll;
	let want = wantAll;

	// Traffic takes the first class that matches, and a new class goes to the end of the policy. IOS has
	// "insert-before" only for flexible packet matching, so the classes after it are added again.
	const isClass = (n: Node) => /^class (?!(type \S+ )?class-default$)/i.test(n.text);
	if (/^policy-map (?!type (queuing|network-qos) )/i.test(context[0]) && context.length === 1) {
		const again = outOfOrder(run.filter(isClass).map((n) => n.key), want.filter(isClass).map((n) => n.key));
		if (again.length) {
			const lines = run.filter((n) => isClass(n) && again.includes(n.key));
			emit(out, phase, section, context, lines.map((n) => ({ text: `no ${n.text}` })));
			run = run.filter((n) => !lines.includes(n));
			out.warnings.add(`${context[0]} has classes in another order. A class is added at the end, so ${lines.map((n) => n.text).join(', ')} ${lines.length === 1 ? 'is' : 'are'} removed and added again in the intended order. Until then that traffic is in class-default.`);
		}
	}
	const isServer = (n: Node) => /^server /i.test(n.text);
	if (/^aaa group server /i.test(context[0]) && outOfOrder(run.filter(isServer).map((n) => n.key), want.filter(isServer).map((n) => n.key)).length) {
		out.warnings.add(`${context[0]} lists its servers in another order, which is the order they are tried in. The commands do not change the order of servers that stay: remove and add them by hand, one at a time.`);
	}
	// The device adds the values of a match line to those of the same kind that are there, and "no" takes
	// off the ones it names (for NX-OS: Ansible's nxos_route_maps, "negate existing config so that want is
	// not appended").
	const matchChanges: ScriptLine[] = [];
	if (/^route-map /i.test(context[0])) {
		const kindOf = (n: Node) => (/ exact/i.test(n.text) ? undefined : MATCH_VALUES.exec(n.text)?.[1]);
		for (const r of run) {
			const kind = kindOf(r);
			const w = kind && want.find((n) => kindOf(n) === kind);
			if (!w || w.key === r.key) continue;
			const [was, is] = [r, w].map((n) => n.text.slice(kind.length + 1).split(' '));
			const [added, gone] = [is.filter((v) => !was.includes(v)), was.filter((v) => !is.includes(v))];
			if (added.length) matchChanges.push({ text: `${kind} ${added.join(' ')}` });
			if (gone.length) matchChanges.push({ text: `no ${kind} ${gone.join(' ')}` });
			run = run.filter((n) => n !== r);
			want = want.filter((n) => n !== w);
			count(out, section, 'changed');
		}
	}
	// An HSRP group may lose its secondary addresses with its primary one, so they are set again after it.
	if (platform === 'nxos' && /^hsrp \d+$/i.test(context.at(-1) ?? '')) {
		const isPrimary = (n: Node) => /^ip /i.test(n.text) && !/ secondary$/i.test(n.text);
		const [was, is] = [run.find(isPrimary), want.find(isPrimary)];
		const secondary = run.filter((n) => / secondary$/i.test(n.text));
		if (was && was.lower !== is?.lower && secondary.length) {
			emit(out, phase, section, context, secondary.map((n) => ({ text: `no ${n.text}` })));
			run = run.filter((n) => !secondary.includes(n));
		}
	}
	// "no passive-interface X" is an exception to "passive-interface default", and goes with it.
	const passiveGone = run.some((n) => n.lower === 'passive-interface default') && !want.some((n) => n.lower === 'passive-interface default');
	const runKeys = new Map(run.map((n) => [n.key, n]));
	const wantKeys = new Map(want.map((n) => [n.key, n]));
	let removals: ScriptLine[] = [];
	const changes: ScriptLine[] = [...matchChanges];
	const movedLast: ScriptLine[] = [];
	const nested: (() => void)[] = [];
	// Sections that go, before any line that could set the same thing again ("no member vni 50000" after
	// "member vni 50000 associate-vrf" removed both), and templates before the neighbors that use them.
	const goneSections: (() => void)[] = [];
	const templates: (() => void)[] = [];
	const last: (() => void)[] = [];
	let vrfChanged = false;
	const isAcl = /^(ip|ipv6) access-list /i.test(context.at(-1) ?? '');
	const moved = isAcl ? movedEntries(run, want) : new Set<Node>();
	const nxosAcl = isAcl && platform === 'nxos';

	for (const r of run) {
		if (wantKeys.has(r.key)) continue;
		if (VRF_LINE.test(r.text)) vrfChanged = true;
		if (passiveGone && /^no passive-interface /i.test(r.text)) continue;
		if (LEFT_OFF.test(r.text) || (/^no /i.test(r.text) && !neg(r.text).length)) continue;
		if (platform === 'nxos' && VPC.test(context.at(-1) ?? '') && /^peer-keepalive /i.test(r.text)) {
			out.warnings.add(`The intended configuration has no peer-keepalive under ${context.at(-1)}. NX-OS takes no command that removes it, so it stays. To be rid of it, remove the vPC domain and configure it again, which stops vPC in between.`);
			continue;
		}
		const passive = passiveChange(r.text, context, out);
		if (passive) {
			removals.push(...passive);
			if (passive.length) count(out, section, 'removed');
			continue;
		}
		if (ALWAYS.test(r.text)) {
			nested.push(() => diffChildren(r.children, [], [...context, r.text], out, phase, section));
			continue;
		}
		if (r.children.length || /^af-interface /i.test(r.text)) {
			// A BGP template goes after the neighbors that use it.
			const remove = () => emit(out, phase, section, context, removeSection(r, false));
			// An interface that is an exception to a passive default goes after the default has changed.
			if (/^template |^af-interface (?!default$)/i.test(r.text)) last.push(remove);
			else goneSections.unshift(remove);
			count(out, section, 'removed', 1);
		} else {
			// Cisco's guide moves a rule on NX-OS by adding it at its new place first, so that its
			// traffic always has a rule. IOS takes no second copy of an entry, so there it goes first.
			// A neighbor without an AS of its own may go with its session template, so that line goes last of all.
			if (/^neighbor \S+ inherit peer-session /i.test(r.text)) last.unshift(() => emit(out, phase, section, context, neg(r.text)));
			else if ((nxosAcl && moved.has(r)) || waits(r, want)) movedLast.push(...neg(r.text));
			else removals.push(...neg(r.text));
			count(out, section, 'removed');
		}
	}
	// IOS: an entry the list still holds elsewhere is not added again, so the old copy goes first.
	if (isAcl && !nxosAcl) for (const r of run) if (moved.has(r) && wantKeys.has(r.key)) removals.push(...neg(r.text));
	const inBgp = /^router bgp /i.test(context[0] ?? '');
	for (const w of inBgp ? byRank(want, bgpRank) : want) {
		const r = runKeys.get(w.key);
		// EIGRP: a default that makes interfaces passive comes after the interfaces that stay active.
		const passiveDefault = /^af-interface default$/i.test(w.text) && w.children.some((c) => /^passive-interface$/i.test(c.text)) && !r?.children.some((c) => /^passive-interface$/i.test(c.text));
		const sections = inBgp && /^template /i.test(w.text) ? templates : passiveDefault ? last : nested;
		if (!r) {
			if (VRF_LINE.test(w.text)) vrfChanged = true;
			if (/^no ip address$/i.test(w.text)) continue;
			if (w.children.length) {
				sections.push(() => addAll(w, out, phase, section, context));
				count(out, section, 'added', 1);
			} else {
				changes.push(...toSet(w.text));
				count(out, section, 'added');
			}
			continue;
		}
		if (r.children.length || w.children.length) {
			if (!sameText(r.text, w.text) && !sameInterface(r, w)) {
				// Same key, different header ("no X" against "X" with children): replace it.
				nested.push(() => {
					emit(out, phase, section, context, removeSection(r, false));
					addAll(w, out, phase, section, context);
				});
				count(out, section, 'changed');
			} else {
				sections.push(() => diffChildren(r.children, w.children, [...context, w.text], out, phase, section));
			}
			continue;
		}
		if (sameText(r.text, w.text) || sameVlans(r.text, w.text)) continue;
		if (VRF_LINE.test(w.text)) vrfChanged = true;
		const goneAlready = isAcl && !nxosAcl && moved.has(r);
		if (platform === 'ios' && REDISTRIBUTE.test(r.text) && REDISTRIBUTE.test(w.text)) changes.push(...redistributeChange(r.text, w.text, context));
		else {
			if (!sameName(r, w)) changes.push(...neg(r.text));
			else if (REDISTRIBUTE.test(r.text) && !/^no /i.test(w.text) && !/ route-map \S+$/i.test(w.text)) changes.push(...neg(r.text));
			else if (!goneAlready && !/^no /i.test(r.text) && !/^no /i.test(w.text)) changes.push(...clearing(r.text, w.text, platform, context));
			changes.push(...changeTo(r.text, w.text));
		}
		count(out, section, 'changed');
	}

	// Changing an interface's VRF removes its layer-3 configuration (addresses, anycast gateway,
	// routing): set its lines again after the VRF line. Setting a line that is there does no harm.
	if (vrfChanged) {
		const keep = /^(no )?(description|shutdown|mtu|switchport|service-policy|channel-group|speed|duplex|negotiation|bandwidth|delay|load-interval|encapsulation|spanning-tree|storm-control|cdp|lldp|logging|snmp)\b/i;
		const again = want.filter((w) => !VRF_LINE.test(w.text) && !w.children.length && !keep.test(w.text) && !changes.some((c) => c.text === w.text));
		changes.push(...again.map((w) => ({ text: w.text })));
		// Sections go with it too: an HSRP group on NX-OS.
		for (const w of want.filter((n) => n.children.length && runKeys.has(n.key))) nested.push(() => addAll(w, out, phase, section, context));
		out.warnings.add(`Changing the VRF of ${context.join(' > ')} removes its layer-3 configuration; the commands set it again after the VRF.`);
	}
	// Groups above 255 go before the version they need.
	const version = removals.filter((l) => /^no (standby|hsrp) version\b/i.test(l.text));
	if (version.length) removals = [...removals.filter((l) => !version.includes(l)), ...version];
	// A port takes "no ip address" only while it is routed.
	const toSwitchPort = removals.filter((l) => /^switchport$/i.test(l.text));
	if (toSwitchPort.length) removals = [...removals.filter((l) => !toSwitchPort.includes(l)), ...toSwitchPort];
	// A route-map entry whose last match goes matches every route, so the new matches are set first.
	if ((/^route-map /i.test(context[0]) && platform === 'ios') || /^vlan access-map /i.test(context[0])) {
		const matches = removals.filter((l) => /^no match /i.test(l.text));
		removals = removals.filter((l) => !matches.includes(l));
		movedLast.push(...matches);
	}
	// A port or neighbor comes up after its other changes: up first, it would run for a moment without its
	// new route-map or in its old VLAN. A neighbor is also shut before them.
	const SHUT = inBgp || /^interface nve/i.test(context[0] ?? '') ? /^(neighbor \S+ )?shutdown$/i : /^$/;
	const UP = /^no (neighbor \S+ )?shutdown$/i;
	// New, or removed and set again.
	const isNew = (l: ScriptLine) => {
		const name = NEIGHBOR.exec(l.text.toLowerCase())?.[1];
		return !!name && (!runAll.some((n) => neighborOf(n) === name) || removals.some((x) => x.text.toLowerCase().startsWith(`no neighbor ${name} `) && / (remote-as|peer-group) \S+$/i.test(x.text)));
	};
	const shut = changes.filter((l) => SHUT.test(l.text) && !isNew(l));
	const up = [...removals, ...changes].filter((l) => UP.test(l.text));
	// A member of a port-channel takes no switchport settings of its own: it leaves first and joins last.
	const inPort = /^interface /i.test(context[0] ?? '') && context.length === 1;
	const leave = [...removals, ...changes].filter((l) => inPort && /^no channel-group\b/i.test(l.text));
	const join = changes.filter((l) => inPort && /^channel-group\b/i.test(l.text));
	const other = (l: ScriptLine) => ![shut, up, leave, join].some((lines) => lines.includes(l));
	// NX-OS changes the source of an NVE interface only while it is shut (Cisco's node utils, vxlan_vtep.rb).
	const isSource = (n: Node) => /^source-interface (?!hold-down-time)/i.test(n.text);
	const [oldSource, newSource] = [runAll.find(isSource), wantAll.find(isSource)];
	if (/^interface nve/i.test(context[0] ?? '') && context.length === 1 && oldSource && oldSource.text !== newSource?.text && runAll.some((n) => /^no shutdown$/i.test(n.text)) && !shut.length) {
		shut.push({ text: 'shutdown', note: { level: 'warning', message: 'The source interface can only be changed while the NVE interface is shut. All VXLAN traffic stops until it is up again.' } });
		if (wantAll.some((n) => /^no shutdown$/i.test(n.text))) up.push({ text: 'no shutdown' });
	}
	// An interface loses its layer-3 lines with its VRF, so those that go are removed before it.
	const vrfOff = removals.filter((l) => VRF_LINE.test(l.text.slice(3)));
	removals = [...removals.filter((l) => !vrfOff.includes(l)), ...vrfOff];
	// A neighbor's other lines in the address family can only be removed while it is active there.
	const deactivate = removals.filter((l) => /^no neighbor \S+ activate$/i.test(l.text));
	removals = [...removals.filter((l) => !deactivate.includes(l)), ...deactivate];
	goneSections.forEach((f) => f());
	templates.forEach((f) => f());
	emit(out, phase, section, context, [...shut, ...leave, ...removals.filter(other), ...inOrderToSet(changes.filter(other), context), ...movedLast, ...join]);
	nested.forEach((f) => f());
	emit(out, phase, section, context, up);
	last.forEach((f) => f());
}

// A passive line that goes, where "no" and the line itself both override the default: EIGRP on an NX-OS
// interface, and under an interface of a named IOS process. No "default" form is known for these. The
// interface ends as the intended default has it, which needs no command where it is that way already.
function passiveChange(text: string, context: string[], out: Out): ScriptLine[] | null {
	const m = out.platform === 'nxos' ? /^(no )?(ip passive-interface eigrp (\S+))$/i.exec(text) : /^af-interface (?!default$)/i.test(context.at(-1) ?? '') ? /^(no )?(passive-interface)$/i.exec(text) : null;
	if (!m) return null;
	const passive = out.passive.has((m[3] ? `router eigrp ${m[3]}` : context.slice(0, -1).join(' > ')).toLowerCase());
	return passive === !m[1] ? [] : [{ text: passive ? m[2] : `no ${m[2]}` }];
}

function passiveDefaults(want: Node[]): Set<string> {
	const out = new Set<string>();
	const walk = (nodes: Node[], path: string[]) => {
		for (const n of nodes) {
			if (n.lower === 'passive-interface default') out.add(path[0]);
			if (n.lower === 'af-interface default' && n.children.some((c) => c.lower === 'passive-interface')) out.add(path.join(' > '));
			walk(n.children, [...path, n.lower]);
		}
	};
	walk(want.filter((n) => n.lower.startsWith('router eigrp ')), []);
	return out;
}

// The lines that turn one ordered list without sequence numbers into another in place, or null:
// entries can be removed, and added at the end, and nothing else. A repeated entry is left out of
// this, as "no" and the entry does not say which one goes. So is an added entry with a number,
// which can be one that the running list uses for another entry.
function inPlace(run: string[], want: string[]): { gone: string[]; added: string[] } | null {
	const [a, b] = [run.map(entryBody), want.map(entryBody)];
	// More at the end, and nothing the device would take for an entry it has.
	const more = want.slice(a.length);
	const isNew = (t: string, i: number) => unnumbered(t) === t.toLowerCase() && (/^remark\b/i.test(t) || !b.slice(0, a.length + i).includes(entryBody(t)));
	if (a.length && more.length && a.every((t, i) => b[i] === t) && more.every(isNew)) return { gone: [], added: more };
	if (new Set(a).size !== a.length || new Set(b).size !== b.length) return null;
	const kept = a.filter((t) => b.includes(t));
	if (!kept.length || kept.some((t, i) => b[i] !== t)) return null;
	const added = want.slice(kept.length);
	if (added.some((t) => unnumbered(t) !== t.toLowerCase())) return null;
	return { gone: run.filter((_, i) => !b.includes(a[i])), added };
}

// NX-OS takes an entry a second time, so there an intended list without numbers is only edited here
// when it is the same or can be changed in place; otherwise its entries are added and the old removed.
function canEditInOrder(r: Node, w: Node, platform: Platform): boolean {
	const [a, b] = [r, w].map((n) => n.children.filter(isEntryLine).map((c) => c.text));
	return platform === 'ios' || a.map(entryBody).join('\n') === b.map(entryBody).join('\n') || !!inPlace(a, b);
}

// An IOS ACL without sequence numbers: entries added at the end, or entries removed, can be done
// in place, as Cisco's document 23602 does; anything else needs the ACL removed and created again.
function orderedAcl(r: Node, w: Node, context: string[], out: Out, phase: number, section: string) {
	const [a, b] = [r, w].map((n) => n.children.filter(isEntryLine).map((c) => c.text));
	// Settings of the list ("statistics per-entry") are lines like any other.
	const settings = (n: Node) => n.children.filter((c) => !isEntryLine(c));
	const neg = (text: string) => negate(text, out.platform);
	const inner = [...context, w.text];
	const others = () => diffChildren(settings(r), settings(w), inner, out, phase, section);
	// Compared without numbers: the running side may show them when the intended one has none.
	if (a.map(entryBody).join('\n') === b.map(entryBody).join('\n')) return others();
	const edit = inPlace(a, b);
	if (edit) {
		emit(out, phase, section, inner, [...edit.gone.flatMap(neg), ...edit.added.map((text) => ({ text }))]);
		if (edit.gone.length) count(out, section, 'removed', edit.gone.length);
		if (edit.added.length) count(out, section, 'added', edit.added.length);
		return others();
	}
	out.warnings.add(`${w.text} has entries reordered or changed and no sequence numbers, so it is removed and created again. While it is being recreated, traffic it filters may be dropped.`);
	emit(out, phase, section, context, [{ text: `no ${r.text}`, note: { level: 'warning', message: 'The ACL is removed and created again.' } }]);
	addAll(w, out, phase, section, context);
	count(out, section, 'changed');
}

// Top-level lines that form one ordered list without sequence numbers: IOS numbered ACLs and
// AS-path and community lists. Only additions at the end can be made in place.
function listId(text: string): string | null {
	const m = /^boot system /i.test(text) ? ['', 'boot system'] : /^(access-list \S+|ip as-path access-list \S+|ip community-list (?:(?:standard|expanded) )?\S+) (permit|deny|remark)\b/i.exec(text);
	return m ? m[1] : null;
}

function diffLists(run: Node[], want: Node[], out: Out) {
	const ids = new Set([...run, ...want].map((n) => listId(n.text)).filter((x): x is string => !!x));
	for (const id of ids) {
		const a = run.filter((n) => listId(n.text) === id).map((n) => n.text);
		const b = want.filter((n) => listId(n.text) === id).map((n) => n.text);
		if (a.map(sameEntry).join('\n') === b.map(sameEntry).join('\n')) continue;
		if (!b.length) {
			emit(out, phaseOf(id, true), id, [], [{ text: `no ${id}` }]);
			count(out, id, 'removed', a.length);
		} else if (b.length > a.length && a.every((t, i) => sameEntry(b[i]) === sameEntry(t))) {
			emit(out, phaseOf(id, false), id, [], b.slice(a.length).map((text) => ({ text })));
			count(out, id, 'added', b.length - a.length);
		} else {
			out.warnings.add(`${id} changes other than at its end, so it is removed and created again. A single "no" line would remove the whole list.`);
			emit(out, phaseOf(id, false), id, [], [{ text: `no ${id}`, note: { level: 'warning', message: 'The list is removed and created again.' } }, ...b.map((text) => ({ text }))]);
			count(out, id, 'changed');
		}
	}
}

// Prefix-lists where some entries have no sequence number: the order written is the order they
// run, and an entry without a number goes to the end of the list. Compared without the numbers,
// as a running configuration shows them and an intended one may not. A list numbered on both sides
// is compared entry by entry, like any other line.
const PREFIX_ENTRY = /^((?:ip|ipv6) prefix-list \S+|ip as-path access-list \S+|ip community-list (?:standard|expanded) \S+) (seq \d+ )?(permit|deny) /i;

function diffPrefixLists(run: Node[], want: Node[], out: Out): Set<Node> {
	const handled = new Set<Node>();
	const idOf = (n: Node) => (n.children.length ? null : (PREFIX_ENTRY.exec(n.text)?.[1] ?? null));
	const numbered = (n: Node) => !!PREFIX_ENTRY.exec(n.text)?.[2];
	for (const id of new Set([...run, ...want].map(idOf).filter((x): x is string => !!x))) {
		const [a, b] = [run, want].map((nodes) => nodes.filter((n) => idOf(n) === id));
		if (!a.length || !b.length || (a.every(numbered) && b.every(numbered))) continue;
		// Lists that never show a number are compared by diffLists.
		if (!/ prefix-list /i.test(` ${id} `) && ![...a, ...b].some(numbered)) continue;
		for (const n of [...a, ...b]) handled.add(n);
		const [from, to] = [a, b].map((nodes) => nodes.map((n) => n.text));
		if (from.map(entryBody).join('\n') === to.map(entryBody).join('\n')) continue;
		const edit = inPlace(from, to);
		const phase = phaseOf(id, false);
		if (edit) {
			emit(out, phase, id, [], [...edit.gone.map((t) => ({ text: `no ${t}` })), ...edit.added.map((text) => ({ text }))]);
			if (edit.gone.length) count(out, id, 'removed', edit.gone.length);
			if (edit.added.length) count(out, id, 'added', edit.added.length);
			continue;
		}
		const description = want.filter((n) => n.text.toLowerCase().startsWith(`${id.toLowerCase()} description `)).map((n) => n.text);
		out.warnings.add(`${id} changes other than at its end and has entries without a sequence number, so it is removed and created again. Until it is back, what uses it does not filter as intended.`);
		emit(out, phase, id, [], [{ text: `no ${id}`, note: { level: 'warning', message: 'The list is removed and created again.' } }, ...[...description, ...to].map((text) => ({ text }))]);
		count(out, id, 'changed');
	}
	return handled;
}

// VLAN ranges ("vlan 1,10-12"): create the new VLANs and remove the old ones.
function vlanSet(nodes: Node[]): Set<number> {
	return new Set(nodes.flatMap((n) => [...vlanIds(/^vlan ([\d,-]+)$/i.exec(n.text)?.[1] ?? '')]));
}

// "1,10-12" as numbers.
function vlanIds(text: string): Set<number> {
	const out = new Set<number>();
	for (const part of text.split(',').filter(Boolean)) {
		const [lo, hi] = part.split('-').map(Number);
		for (let v = lo; v <= Math.min(hi || lo, MAX_VLAN); v++) out.add(v);
	}
	return out;
}

const ranges = (ids: number[]) => {
	const sorted = [...ids].sort((a, b) => a - b);
	const parts: string[] = [];
	for (let i = 0; i < sorted.length; i++) {
		let j = i;
		while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
		parts.push(i === j ? String(sorted[i]) : `${sorted[i]}-${sorted[j]}`);
		i = j;
	}
	return parts.join(',');
};

// The commands as lines, indented like a configuration, each with its note. A block prints the
// section lines it sits under, except those it shares with what was just printed: the device is
// still in that mode.
export function rows(blocks: Block[], platform: Platform): ScriptLine[] {
	const indent = platform === 'nxos' ? '  ' : ' ';
	const out: ScriptLine[] = [];
	// The section the device is in: the lines that opened it, in order.
	let open: string[] = [];
	const enter = (context: string[]) => {
		let same = 0;
		while (same < context.length && same < open.length && context[same] === open[same]) same++;
		// A line for the section above is taken there only when the current one does not know it.
		// "address-family" under an NX-OS neighbor is the neighbor's, so the way in is given again.
		if (open.slice(same).some((_, i) => opensMode(open.slice(0, same + i), open[same + i]))) same = 0;
		for (let i = same; i < context.length; i++) out.push({ text: indent.repeat(i) + context[i] });
		open = [...context];
	};
	for (const b of blocks) {
		const depth = b.context.length;
		b.lines.forEach((l, i) => {
			if (i === 0 || opensMode(b.context, b.lines[i - 1].text)) enter(b.context);
			out.push({ ...l, text: l.text.split('\n').map((t, k) => (k ? t : indent.repeat(depth) + t)).join('\n') });
			open = [...b.context, l.text];
		});
	}
	return out;
}

// Whether a line under these sections opens one whose commands can also be meant for the section above.
export const opensMode = (context: string[], text: string) => /^(router|vrf) /i.test(context[0] ?? '') && /^(address-family .+|neighbor \S+|vrf \S+|template .+)$/i.test(text);

export const render = (blocks: Block[], platform: Platform) =>
	rows(blocks, platform)
		.map((r) => r.text)
		.join('\n');

// --- IOS BGP neighbors

// "neighbor X ..." and "no neighbor X activate": the neighbor or peer group a line is about.
const NEIGHBOR = /^(?:no )?neighbor (\S+) /;
const neighborOf = (n: Node) => NEIGHBOR.exec(n.lower)?.[1];
// A VRF's neighbors are its own; the other address families add to the ones above them.
const OWN_NEIGHBORS = /^(address-family|scope)\b.* vrf \S+/;

// Some lines take a neighbor away with everything set for it, also under its address families:
// "no neighbor X remote-as" and "no neighbor X peer-group G", and "no neighbor G peer-group" takes
// the group and all its members (Cisco IOS BGP command reference: neighbor remote-as, neighbor
// peer-group). This gives the running lines as they are once such a line is sent, plus that line
// itself: the comparison then removes nothing that has gone already, and sets again what the
// intended configuration keeps. What "no neighbor G remote-as" does to a group is not in the
// reference, so a group goes only with its own line.
// `takers` collects those lines.
function withoutGoneNeighbors(run: Node[], want: Node[], context: string[], warnings: Set<string>, takers: Set<Node>): Node[] {
	const wanted = new Set(want.map((n) => n.key));
	const lines = (re: RegExp) => run.flatMap((node) => {
		const m = re.exec(node.lower);
		return m ? [{ node, name: m[1], group: m[2], gone: !wanted.has(node.key) }] : [];
	});
	const groups = lines(/^neighbor (\S+) peer-group$/);
	const members = lines(/^neighbor (\S+) peer-group (\S+)$/);
	const isGroup = new Set(groups.map((g) => g.name));

	// Each neighbor that goes, with the line that takes it away: its own, or its group's.
	const goneBy = new Map<string, Node>();
	for (const g of groups.filter((x) => x.gone)) {
		goneBy.set(g.name, g.node);
		for (const m of members) if (m.group === g.name) goneBy.set(m.name, g.node);
	}
	for (const l of [...lines(/^neighbor (\S+) remote-as /), ...members]) if (l.gone && !isGroup.has(l.name) && !goneBy.has(l.name)) goneBy.set(l.name, l.node);

	for (const by of goneBy.values()) takers.add(by);

	const strip = (nodes: Node[]): Node[] =>
		nodes
			.filter((n) => {
				const by = goneBy.get(neighborOf(n) ?? '');
				return !by || by === n;
			})
			.map((n) => (n.children.length && !OWN_NEIGHBORS.test(n.lower) ? { ...n, children: strip(n.children) } : n));

	for (const [name, by] of goneBy) {
		if (want.some((n) => neighborOf(n) === name)) warnings.add(`In ${context.join(' > ')}, "no ${by.text}" removes all the configuration of neighbor ${name}; the commands set it again after. Its BGP session goes down in between.`);
	}

	const wantByKey = new Map(want.map((n) => [n.key, n]));
	return (goneBy.size ? strip(run) : run).map((n) => {
		const w = OWN_NEIGHBORS.test(n.lower) && wantByKey.get(n.key);
		return w ? { ...n, children: withoutGoneNeighbors(n.children, w.children, [...context, n.text], warnings, takers) } : n;
	});
}

// "no neighbor X activate" can take more than the address family. The command reference (neighbor
// activate) says it removes "all configurations associated with the neighbor both inside and outside
// address family configuration mode". Its example shows that for a neighbor of a VRF, and that
// "neighbor X activate" brings back remote-as and version but not the weight and the prefix-list. The
// same example has a neighbor outside a VRF that stays with "no neighbor 10.0.0.1 activate" under
// IPv4. So the line is marked and nothing is set again, as what is left is not known. A neighbor the
// commands create, or remove and set again, has nothing to lose there and gets no warning.
function warnDeactivated(blocks: Block[], run: Node[], takers: Set<Node>, warnings: Set<string>) {
	for (const b of blocks) {
		if (!/^router bgp /i.test(b.context[0] ?? '')) continue;
		// The running lines whose neighbors this section shares: the VRF's own, or all outside VRFs.
		let scope: Node[] = [];
		let level = run;
		let vrf = false;
		b.context.forEach((text, i) => {
			level = level.find((n) => n.key === keyOf(text, b.context[i - 1]))?.children ?? [];
			const own = OWN_NEIGHBORS.test(text.toLowerCase());
			if (i === 0 || own) scope = level;
			vrf ||= own;
		});
		const flat = (nodes: Node[]): Node[] => nodes.flatMap((n) => (OWN_NEIGHBORS.test(n.lower) ? [] : [n, ...flat(n.children)]));
		const there = new Set(flat(scope).filter((n) => !takers.has(n)).map(neighborOf));
		const names: string[] = [];
		for (const l of b.lines) {
			const name = /^no neighbor (\S+) activate$/i.exec(l.text)?.[1];
			if (!name || !there.has(name.toLowerCase())) continue;
			names.push(name);
			l.note = { level: 'warning', message: `This may remove other configuration of neighbor ${name} too.` };
		}
		if (!names.length) continue;
		const which = `neighbor${names.length > 1 ? 's' : ''} ${names.join(', ')}`;
		const example = vrf
			? 'Its example shows this for a neighbor of a VRF, and activating the neighbor again, as reversing this change does, did not bring back its weight and prefix-list.'
			: 'Its example shows this for a neighbor of a VRF, but also has one outside a VRF that stays, so it is not clear what happens here.';
		warnings.add(`In ${b.context.join(' > ')}, "no neighbor … activate" may remove all the configuration of ${which}, also outside this address family, as Cisco’s command reference says. ${example} Save the running configuration first and check the neighbor after.`);
	}
}

// Policy-maps, class-maps and object-groups can hold one another: the ones used come first.
function byUse(nodes: Node[]): Node[] {
	const kinds: [RegExp, RegExp][] = [
		[/^policy-map (?:type \S+ )?(\S+)$/i, /^service-policy (?:type \S+ )?(?:input |output )?(\S+)$/i],
		[/^class-map (?:type \S+ )?(?:match-(?:any|all) )?(\S+)$/i, /^match (?:not )?class-map (\S+)$/i],
		[/^object-group \S+ (\S+)$/i, /^group-object (\S+)$/i],
	];
	let out = nodes;
	for (const [header, use] of kinds) {
		const mine = out.filter((n) => header.test(n.text));
		const named = new Map(mine.map((n) => [header.exec(n.text)![1], n]));
		const uses = (n: Node): string[] => n.children.flatMap((c) => [use.exec(c.text)?.[1] ?? '', ...uses(c)]);
		const done: Node[] = [];
		const visit = (n: Node, seen: Node[]) => {
			if (done.includes(n) || seen.includes(n)) return;
			for (const name of uses(n)) if (named.has(name)) visit(named.get(name)!, [...seen, n]);
			done.push(n);
		};
		mine.forEach((n) => visit(n, []));
		let next = 0;
		out = out.map((n) => (mine.includes(n) ? done[next++] : n));
	}
	return out;
}

// An IP SLA operation cannot be changed once it is scheduled (IP SLAs command reference, "ip sla"):
// it is removed, which takes its schedule and reactions too, and configured again. Gives the
// running lines without the operations that go this way.
function rebuildSla(run: Node[], want: Node[], out: Out): Node[] {
	const flat = (n: Node): string => [n.text, ...n.children.map(flat)].join('\n');
	const about = (n: Node) => /^ip sla (?:(?:schedule|reaction-configuration|reaction-trigger) )?(\d+)\b/i.exec(n.text)?.[1];
	const isOperation = (n: Node) => /^ip sla \d+$/i.test(n.text);
	const wanted = new Map(want.filter(isOperation).map((n) => [n.key, n]));
	const again = new Set<string>();
	const removed = new Set<string>();
	for (const n of run.filter(isOperation)) {
		const w = wanted.get(n.key);
		if (!w) removed.add(about(n)!);
		else if (flat(w) !== flat(n) && run.some((x) => /^ip sla schedule /i.test(x.text) && about(x) === about(n))) again.add(about(n)!);
	}
	for (const id of again) {
		emit(out, phaseOf('ip sla', false), `ip sla ${id}`, [], [{ text: `no ip sla ${id}`, note: { level: 'warning', message: 'A scheduled operation cannot be changed, so it is removed and configured again. A track that follows it goes down in between.' } }]);
	}
	return run.filter((n) => {
		const id = about(n);
		return !id || (!again.has(id) && (isOperation(n) || !removed.has(id)));
	});
}

const isInterface = (n: Node) => n.key.startsWith('interface ');
// "ip address 10.0.0.1 255.255.255.0" and "10.0.0.1/24" as the first and last address of the subnet.
const subnet = (n: Node): [number, number] | null => {
	const m = /^ip address (\d+\.\d+\.\d+\.\d+)(?:\/(\d+)| (\d+\.\d+\.\d+\.\d+))/i.exec(n.text);
	if (!m) return null;
	const number = (t: string) => t.split('.').reduce((sum, part) => sum * 256 + Number(part), 0);
	const size = m[2] ? 2 ** (32 - Number(m[2])) : 2 ** 32 - number(m[3]);
	const first = number(m[1]) - (number(m[1]) % size);
	return [first, first + size - 1];
};
const overlap = (a: Node, b: Node) => {
	const [x, y] = [subnet(a), subnet(b)];
	return x && y ? x[0] <= y[1] && y[0] <= x[1] : /^ipv6 address /i.test(a.text) && a.lower === b.lower && !/ (fe80\S*|autoconfig|dhcp)\b/.test(a.lower);
};
const isAddress = (n: Node) => /^(ip|ipv6) address \S/i.test(n.text);

// A VNI belongs to one VLAN, or to one VRF for layer 3. One that moves is taken off its old place before
// anything is set, also when that VLAN or VRF is removed at the end. Gives the running configuration as it
// is after that.
function freeVnis(run: Node[], want: Node[], out: Out): Node[] {
	// A layer 3 VNI is on its VLAN and on its VRF at once, so the two are kept apart.
	const vniOf = (n: Node) => /^((?:vn-segment|vni) \d+)\b/i.exec(n.text)?.[1].toLowerCase();
	const holds = (n: Node) => /^(vlan \d+|vrf context \S+)$/i.test(n.text);
	const holder = new Map(want.filter(holds).flatMap((n) => n.children.flatMap((c) => (vniOf(c) ? [[vniOf(c)!, n] as const] : []))));
	return run.map((r) => {
		if (!holds(r)) return r;
		const lost = r.children.filter((c) => vniOf(c) && holder.has(vniOf(c)!) && holder.get(vniOf(c)!)!.key !== r.key);
		if (!lost.length) return r;
		emit(out, 9, r.text, [r.text], lost.map((c) => ({ text: `no ${c.text}`, note: { level: 'warning', message: `This VNI moves to ${holder.get(vniOf(c)!)!.text}. Its traffic stops in between.` } })));
		count(out, r.text, 'removed', lost.length);
		return { ...r, children: r.children.filter((c) => !lost.includes(c)) };
	});
}

// A vPC number, or the peer link, belongs to one port-channel: one that moves is given up before it is set
// on the other. "no vpc domain" takes the vPC configuration with it, so with another domain number the
// lines of every port-channel are set again.
function freeVpcs(run: Node[], want: Node[], out: Out): Node[] {
	const isVpc = (n: Node) => /^vpc (\d+|peer-link)$/i.test(n.text);
	const [was, is] = [run, want].map((nodes) => nodes.find((n) => VPC.test(n.text)));
	const newDomain = !!was && !!is && was.key !== is.key;
	if (newDomain) out.warnings.add(`Changing ${was.text} to ${is.text} removes the vPC domain and stops vPC until all of it is set again. NX-OS can still be removing the old domain when the new one is entered: if it says so, wait and enter "${is.text}" again before the rest.`);
	const holder = new Map(want.filter(isInterface).flatMap((n) => n.children.filter(isVpc).map((c) => [c.lower, n.key] as const)));
	return run.map((r) => {
		const mine = isInterface(r) ? r.children.filter(isVpc) : [];
		const lost = mine.filter((c) => holder.get(c.lower) !== r.key && (newDomain || holder.has(c.lower)));
		if (lost.length) {
			emit(out, 9, r.text, [r.text], lost.map((c) => ({ text: `no ${c.text}`, note: { level: 'warning', message: 'This stops vPC on the port-channel until its new lines are set.' } })));
			count(out, r.text, 'removed', lost.length);
		}
		return { ...r, children: r.children.filter((c) => !(newDomain ? mine : lost).includes(c)) };
	});
}

// "no ip msdp peer X" is assumed to take the peer's other lines with it, so with another line for the
// peer they are all removed first and set again after.
function rebuildMsdp(run: Node[], want: Node[], out: Out): Node[] {
	const peerOf = (n: Node) => /^ip msdp peer (\S+)/i.exec(n.text)?.[1];
	const again = run.filter((r) => peerOf(r) && !want.some((w) => w.key === r.key) && want.some((w) => peerOf(w) === peerOf(r)));
	let left = run;
	for (const r of again) {
		const about = left.filter((n) => n !== r && /^ip msdp /i.test(n.text) && n.source.words.includes(peerOf(r)!));
		const lines = [...about, r].map((n) => ({ text: `no ${n.text}` }));
		emit(out, 49, r.text, [], lines.map((l, i) => (i < lines.length - 1 ? l : { ...l, note: { level: 'warning', message: 'The peer is removed and configured again, so its MSDP session goes down in between.' } })));
		count(out, r.text, 'changed');
		left = left.filter((n) => n !== r && !about.includes(n));
	}
	return left;
}

// An address that moves from one interface to another: the device refuses an address that overlaps
// one of another interface, so the old interface gives it up before any is set. Gives the running
// configuration as it is after that.
function freeAddresses(run: Node[], want: Node[], out: Out): Node[] {
	const vrfOf = (n: Node) => (/ (\S+)$/.exec(n.children.find((c) => VRF_LINE.test(c.text))?.text ?? '')?.[1] ?? '').toLowerCase();
	const runByKey = new Map(run.map((n) => [n.key, n]));
	const gained = want.filter(isInterface).flatMap((w) => {
		const known = new Set(runByKey.get(w.key)?.children.map((c) => c.lower));
		return w.children.filter((c) => isAddress(c) && !known.has(c.lower)).map((address) => ({ key: w.key, name: w.text, vrf: vrfOf(w), address }));
	});
	return run.map((r) => {
		const w = isInterface(r) && want.find((n) => n.key === r.key);
		if (!w) return r;
		const kept = new Set(w.children.map((c) => c.lower));
		const lost = r.children.filter((c) => isAddress(c) && !kept.has(c.lower) && gained.some((g) => g.key !== r.key && g.vrf === vrfOf(r) && overlap(g.address, c)));
		if (!lost.length) return r;
		// "no ip address" takes the secondary addresses too: those that stay are set again after.
		const primary = lost.some((c) => /^ip address /i.test(c.text) && !/ secondary\b/i.test(c.text));
		const gone = r.children.filter((c) => lost.includes(c) || (primary && /^ip address /i.test(c.text)));
		const lines = [...(primary ? ['no ip address'] : []), ...gone.filter((c) => !primary || !/^ip address /i.test(c.text)).map((c) => `no ${c.text}`)];
		const to = [...new Set(gained.filter((g) => lost.some((c) => overlap(g.address, c)) && g.key !== r.key).map((g) => g.name))].join(', ');
		emit(out, 49, w.text, [w.text], lines.map((text) => ({ text, note: { level: 'warning', message: `The address moves to ${to}, which cannot take it while it is here. A session through this address drops.` } })));
		count(out, w.text, 'removed', lost.length);
		return { ...r, children: r.children.filter((c) => !gone.includes(c)) };
	});
}

export function remediate(runningText: string, intendedText: string, platformChoice: PlatformChoice = 'auto'): Remediation {
	const platform = platformChoice === 'auto' ? detectPlatform(`${runningText}\n${intendedText}`) : platformChoice;
	const trees = [parseTree(runningText), parseTree(intendedText)];
	const read = readBoth(trees[0], trees[1], platform);
	const want = toNodes(read.want);
	const out: Out = { platform, blocks: [], summary: new Map(), warnings: new Set(read.warnings), passive: passiveDefaults(want) };
	const takers = new Set<Node>();
	const read1 = rebuildMsdp(toNodes(read.run), want, out);
	const run = freeAddresses(platform === 'nxos' ? freeVpcs(freeVnis(read1, want, out), want, out) : read1, want, out).map((n) => {
		const w = platform === 'ios' && n.lower.startsWith('router bgp ') && want.find((x) => x.key === n.key);
		return w ? { ...n, children: withoutGoneNeighbors(n.children, w.children, [n.text], out.warnings, takers) } : n;
	});

	const inOrder = diffPrefixLists(run, want, out);
	const isList = (n: Node) => !n.children.length && !inOrder.has(n) && !!listId(n.text) && (platform === 'ios' || !/^boot /i.test(n.text));
	const isVlanLine = (n: Node) => /^vlan [\d,-]+$/i.test(n.text);
	diffLists(run.filter(isList), want.filter(isList), out);

	// VLANs: one set, whether written as ranges or sections.
	const vRun = vlanSet(run.filter(isVlanLine));
	const vWant = vlanSet(want.filter(isVlanLine));
	const added = [...vWant].filter((v) => !vRun.has(v));
	// The default VLANs cannot be removed, and one of them in the line makes the device refuse all of it.
	const gone = [...vRun].filter((v) => !vWant.has(v) && v !== 1 && !(v >= 1002 && v <= 1005));
	if (added.length) {
		emit(out, phaseOf('vlan', false), 'vlan', [], [{ text: `vlan ${ranges(added)}` }]);
		count(out, 'vlan', 'added', added.length);
	}
	if (gone.length) {
		emit(out, phaseOf('vlan', true), 'vlan', [], [{ text: `no vlan ${ranges(gone)}` }]);
		count(out, 'vlan', 'removed', gone.length);
	}
	const rest = (nodes: Node[]) => nodes.filter((n) => !isList(n) && !isVlanLine(n) && !inOrder.has(n));
	const vlanSection = (n: Node) => isVlanLine(n) && n.children.length > 0 && vWant.has(Number(n.text.slice(5))) && vRun.has(Number(n.text.slice(5)));
	// VLAN sections present on both sides are compared like any section; new ones get their lines.
	for (const w of want.filter((n) => isVlanLine(n) && n.children.length && !vRun.has(Number(n.text.slice(5))))) {
		diffChildren([], w.children, [w.text], out, phaseOf(w.text, false), w.text);
	}
	const runSections = run.filter(vlanSection);
	const wantSections = want.filter(vlanSection);
	// A VLAN that stays but has nothing under it any more is only on a list of VLANs.
	for (const r of runSections) if (!wantSections.some((w) => w.key === r.key)) wantSections.push({ ...r, children: [] });
	const wantRest = byUse(rest(want).concat(wantSections));
	const runRest = rebuildSla(byUse(rest(run).concat(runSections)), wantRest, out);

	// Top-level sections, each at its phase.
	const runKeys = new Map(runRest.map((n) => [n.key, n]));
	const wantKeys = new Map(wantRest.map((n) => [n.key, n]));
	// A prefix-list entry that gets another number: the old copy goes first, as in an IOS ACL.
	const isEntry = (n: Node) => PREFIX_ENTRY.test(n.text);
	const moved = movedEntries(runRest.filter(isEntry), wantRest.filter(isEntry));
	// Cisco's NX-OS guide: "An empty prefix list permits all the routes."
	const listOf = (n: Node) => /^(?:ip|ipv6) prefix-list \S+(?= seq )/i.exec(n.text)?.[0];
	for (const id of new Set(runRest.flatMap((n) => listOf(n) ?? []))) {
		const [a, b] = [runRest, wantRest].map((nodes) => nodes.filter((n) => listOf(n) === id));
		if (b.length && !a.some((r) => wantKeys.get(r.key)?.text === r.text)) out.warnings.add(`Every entry of ${id} changes, and a prefix-list without entries permits every route. Until the new entries are in, what uses it lets every route through.`);
	}
	for (const r of moved) emit(out, phaseOf(r.text, false), r.text, [], negate(r.text, platform));
	// Objects whose header changes: one object to the device, though two different lines.
	const newByIdentity = new Map(wantRest.filter((w) => !runKeys.has(w.key)).map((w) => [identityOf(w.text), w]));
	newByIdentity.delete(null);
	const wantAddresses = wantRest.filter(isInterface).flatMap((n) => n.children.filter(isAddress));
	const inPlaceOf = new Map<Node, Node>();
	const replaced = new Set<Node>();
	for (const r of runRest) {
		if (wantKeys.has(r.key)) continue;
		const successor = newByIdentity.get(identityOf(r.text));
		if (successor) {
			count(out, successor.text, 'changed');
			replaced.add(successor);
			if (/^(class-map|crypto ipsec transform-set)\b/i.test(r.text)) {
				inPlaceOf.set(successor, r);
				continue;
			}
			if (VPC.test(r.text)) {
				emit(out, phaseOf(successor.text, false), r.text, [], [{ text: `no ${r.text}`, note: { level: 'warning', message: 'This stops vPC. The commands below set all of it again.' } }]);
				continue;
			}
			const vrf = /^(ip vrf|vrf definition)\b/i.test(r.text);
			const message = vrf
				? 'IOS holds one VRF by this name, so the old form is removed first. This takes the addresses off all its interfaces until the commands below set them again.'
				: 'The device holds one object by this name and number, so the old one is removed before the new one is set. What uses it is without it in between.';
			emit(out, phaseOf(successor.text, false), r.text, [], [{ text: removeSection(r, true)[0].text, note: { level: 'warning', message } }]);
			continue;
		}
		if (FIXED_LINE.test(r.lower)) {
			out.warnings.add(`The intended configuration has no "${r.text}". The device always has these lines, so the commands leave them as they are.`);
			continue;
		}
		if (platform === 'nxos' && /^vdc \S+ id \d+$/i.test(r.text)) {
			out.warnings.add(`The intended configuration has no "${r.text}". NX-OS writes this section itself, so the commands leave it as it is.`);
			continue;
		}
		if (ALWAYS.test(r.text)) {
			diffChildren(r.children, [], [r.text], out, 50, r.text);
			continue;
		}
		if (LEFT_OFF.test(r.text)) {
			out.warnings.add(`The running configuration has "${r.text}" and the intended one does not mention it. The commands leave it off.`);
			continue;
		}
		if (!r.children.length && /^no /i.test(r.text) && !negate(r.text, platform).length) continue;
		if (moved.has(r)) {
			count(out, r.text, 'removed');
			continue;
		}
		// A section with nothing under it (an empty route-map sequence) is still removed as one.
		const asSection = removeSection(r, true);
		const known = !asSection.some((l) => l.note?.level === 'check');
		// An interface that can be removed goes after what uses it (members of a port-channel, a neighbor's
		// update-source), unless its address is needed elsewhere.
		const lateInterface = isInterface(r) && !PHYSICAL.test(r.key.slice(10)) && !r.children.some((c) => isAddress(c) && wantAddresses.some((a) => overlap(a, c)));
		const phase = lateInterface || waits(r, wantRest) ? 60 : phaseOf(r.text, true, r.children.length > 0);
		emit(out, phase, r.text, [], r.children.length || known ? asSection : negate(r.text, platform));
		count(out, r.text, 'removed');
	}
	for (const w of wantRest) {
		const r = runKeys.get(w.key);
		const phase = phaseOf(w.text, false, w.children.length > 0);
		const old = inPlaceOf.get(w);
		if (old) {
			const message = 'This name is in use with another type. Whether the device takes the new type over the old one is not known here: if it refuses, take the name out of what uses it, remove it, and add it again.';
			emit(out, phase, w.text, [], [{ text: w.text, note: { level: 'warning', message } }]);
			diffChildren(old.children, w.children, [w.text], out, phase, w.text);
			continue;
		}
		if (!r) {
			addAll(w, out, phase, w.text, []);
			if (!replaced.has(w)) count(out, w.text, 'added');
			continue;
		}
		if (!r.children.length && !w.children.length) {
			if (sameText(r.text, w.text)) continue;
			// Two names that differ in case only, as in an SNMP community: the old one has to go.
			const first = !sameName(r, w) ? negate(r.text, platform) : moved.has(r) || /^no /i.test(r.text) || /^no /i.test(w.text) ? [] : clearing(r.text, w.text, platform, []);
			const lines: ScriptLine[] = CREDENTIAL.test(w.text) && CREDENTIAL.test(r.text) ? userChange(r.text, w.text, platform) : [...first, { text: w.text }];
			emit(out, phase, w.text, [], lines);
			count(out, w.text, 'changed');
			continue;
		}
		if (!sameText(r.text, w.text) && !sameInterface(r, w)) {
			emit(out, phaseOf(r.text, true), r.text, [], removeSection(r, true));
			addAll(w, out, phase, w.text, []);
			count(out, w.text, 'changed');
		} else if ((isOrderedAcl(r) || isOrderedAcl(w)) && canEditInOrder(r, w, platform)) {
			orderedAcl(r, w, [], out, phase, w.text);
		} else {
			diffChildren(r.children, w.children, [w.text], out, phase, w.text);
		}
	}

	// In phase order; within a phase, as found, but what is removed at the end goes the other way
	// round, users before what they use. Consecutive blocks with the same context merge.
	const sorted = out.blocks.map((b, i) => ({ b, i })).sort((x, y) => x.b.phase - y.b.phase || (x.b.phase >= 80 ? y.i - x.i : x.i - y.i)).map((x) => x.b);
	const blocks: Block[] = [];
	for (const b of sorted) {
		const last = blocks.at(-1);
		if (last && last.context.join('\n') === b.context.join('\n')) last.lines.push(...b.lines);
		else blocks.push({ context: b.context, lines: [...b.lines] });
	}

	if (platform === 'ios') warnDeactivated(blocks, run, takers, out.warnings);

	const MANAGEMENT = /^(?:no |default )?(line (vty|con)|interface mgmt|aaa |username |ip ssh|ssh |tacacs|radius|vrf context management|ip http)/i;
	if (blocks.some((b) => MANAGEMENT.test(b.context[0] ?? '') || b.lines.some((l) => MANAGEMENT.test(l.text)))) {
		out.warnings.add('These commands change management access (lines, the management interface, AAA or SSH). Keep a second session open while you apply them.');
	}

	if (blocks.some((b) => b.lines.some((l) => /^(no )?aaa new-model$/i.test(l.text)))) {
		out.warnings.add('"aaa new-model" changes how every line logs in as soon as it is entered. Check that a local user works before you turn it on or off.');
	}

	if (platform === 'ios' && blocks.some((b) => /^router isis\b/i.test(b.context[0] ?? '') && b.lines.some((l) => /^(no )?passive-interface /i.test(l.text)))) {
		out.warnings.add('IOS may add or remove "ip router isis" on an interface by itself when "passive-interface" under router isis changes. Check that line on those interfaces after.');
	}

	const parts = runningText.trim() === intendedText.trim() ? [] : untestedParts(platform, ...trees);
	if (parts.length) out.warnings.add(untestedWarning(parts));

	const text = render(blocks, platform);

	// Faults the intended configuration would bring.
	const before = new Set(audit(runningText, platform).findings.filter((f) => f.level === 'bad').map((f) => `${f.type} ${f.kind} ${f.name}`));
	const intendedFindings = audit(intendedText, platform).findings.filter((f) => f.level === 'bad' && !before.has(`${f.type} ${f.kind} ${f.name}`));

	return {
		platform,
		blocks,
		text,
		warnings: [...out.warnings],
		checks: blocks.reduce((n, b) => n + b.lines.filter((l) => l.note?.level === 'check').length, 0),
		summary: [...out.summary.values()],
		intendedFindings,
	};
}
