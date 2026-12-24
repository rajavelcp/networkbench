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

function toNodes(lines: ConfigLine[], top = true): Node[] {
	return lines
		.filter((l) => !(top && NOISE.test(l.text)))
		.map((l) => {
			const text = squash(l.text);
			return { text, key: keyOf(text), lower: text.toLowerCase(), children: joinVlanLists(toNodes(l.children, false)), source: l };
		});
}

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
	// "no" plus these first words removes the setting ("no description"); otherwise "no" plus the
	// whole line.
	negateWords?: number;
	// The old line must be removed before the new one is set.
	removeFirst?: boolean;
	// What the line sets, when that is not the matched text itself (an ACL's direction, not its name).
	slot?: (m: RegExpExecArray) => string;
}

// A user's line with a password or secret. A user can have other lines too (autocommand, a second
// role, an SSH key), which stay lines of their own.
const CREDENTIAL = /^username \S+(?= (?:.* )?(?:password|secret|nopassword)\b)/i;

// Lines that set one value: the matched text is the key, so a new value replaces the old one.
const REPLACE: Replace[] = [
	{ re: /^description\b/i, negateWords: 1 },
	{ re: /^hostname\b/i },
	{ re: /^mtu\b/i, negateWords: 1 },
	{ re: /^bandwidth\b/i, negateWords: 1 },
	{ re: /^speed\b/i, negateWords: 1 },
	{ re: /^duplex\b/i, negateWords: 1 },
	{ re: /^ip address (?!.*\bsecondary\b)/i, negateWords: 2 },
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
	{ re: /^ip router ospf \S+ area\b/i },
	{ re: /^ip ospf network\b/i, negateWords: 3 },
	{ re: /^ip ospf cost\b/i, negateWords: 3 },
	{ re: /^router-id\b/i, negateWords: 1 },
	{ re: /^remote-as\b/i },
	// IOS: a new remote-as is set over the old one. "no neighbor X remote-as" would delete the
	// neighbor and everything configured for it (description, password, route-maps, activate).
	{ re: /^neighbor \S+ remote-as\b/i },
	{ re: /^update-source\b/i, negateWords: 1 },
	{ re: /^ebgp-multihop\b/i, negateWords: 1 },
	{ re: /^service-policy (type \S+ )?input\b/i },
	{ re: /^service-policy (type \S+ )?output\b/i },
	{ re: /^ip access-group \S+ (?=in$)/i },
	{ re: /^ip access-group \S+ (?=out$)/i },
	// How people log in to the device. The new value is set over the old one, never "no" first: a
	// session that drops between the two lines could not be opened again. From Cisco's command
	// references, Ansible's ios_user and nxos_user modules, and hier_config's NX-OS rules (exec-timeout,
	// transport input, access-class, username), not from a device.
	{ re: CREDENTIAL, negateWords: 2 },
	{ re: /^enable (secret|password)( level \d+)?(?= )/i },
	{ re: /^aaa (authentication|authorization|accounting) (commands \d+|(?!commands\b)\S+) \S+(?= (?!fallback\b))/i },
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
	{ re: /^vn-segment\b/i, negateWords: 1 },
	{ re: /^name\b/i, negateWords: 1 },
	{ re: /^rd\b/i, negateWords: 1 },
	{ re: /^vni \d+$/i },
	{ re: /^source-interface\b/i, negateWords: 1 },
	{ re: /^ip domain[- ]name\b/i },
	{ re: /^clock timezone\b/i },
	{ re: /^banner \S+/i, negateWords: 2 },
	// Entries numbered by sequence: NX-OS ACL lines, prefix-list and list entries with "seq".
	{ re: /^\d+(?= )/, removeFirst: true },
	{ re: /^(ip|ipv6) prefix-list \S+ seq \d+(?= )/i, removeFirst: true },
	{ re: /^ip (as-path access-list|community-list (standard|expanded)) \S+ seq \d+(?= )/i, removeFirst: true },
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
	/^ip access-group\b/i,
	/^ipv6 traffic-filter\b/i,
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
	/^route-map \S+ (in|out)$/i,
	/^prefix-list \S+ (in|out)$/i,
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
	/^vrrp\b/i,
	/^hsrp\b/i,
	/^police\b/i,
	/^priority\b/i,
	/^class\b/i,
	/^remote-as\b/i,
	/^inherit\b/i,
	/^password\b/i,
	/^address-family\b/i,
];

const WARN_ON: [RegExp, string][] = [
	[/^switchport$/i, 'Removing "switchport" turns the port into a routed port.'],
	[/^feature\b/i, 'Removing a feature removes all the configuration that depends on it.'],
	[/^no shutdown$/i, 'This shuts the interface down.'],
];

export function keyOf(text: string): string {
	const lower = text.toLowerCase();
	// "no X" and "X" are two states of one setting.
	if (lower.startsWith('no ')) return keyOf(text.slice(3));
	if (lower === 'shutdown') return 'shutdown';
	if (/^interface\s/i.test(text)) return `interface ${interfaceName(text.slice(10))}`;
	for (const rule of REPLACE) {
		const m = rule.re.exec(text);
		if (m) return `=${(rule.slot?.(m) ?? m[0]).toLowerCase().trim()}`;
	}
	// IOS IPv6 ACL entries end with their sequence number.
	const seq = /\bsequence (\d+)$/i.exec(text);
	if (seq) return `=sequence ${seq[1]}`;
	return lower;
}

const ruleOf = (text: string) => REPLACE.find((r) => r.re.test(text));

// The command that removes a line, and whether a rule covers it.
function negate(text: string): ScriptLine[] {
	const warn = WARN_ON.find(([re]) => re.test(text));
	const note = (line: string, known: boolean): ScriptLine => ({
		text: line,
		note: warn ? { level: 'warning', message: warn[1] } : known ? undefined : { level: 'check', message: 'No rule is known for removing this command, so the tool put "no" before the whole line, the usual form. Check it.' },
	});
	if (/^no\s/i.test(text)) return [note(text.slice(3), true)];
	if (/^shutdown$/i.test(text)) return [note('no shutdown', true)];
	const seq = /^(\d+) /.exec(text);
	if (seq) return [note(`no ${seq[1]}`, true)];
	const rule = ruleOf(text);
	if (rule?.negateWords) return [note(`no ${text.split(' ').slice(0, rule.negateWords).join(' ')}`, true)];
	return [note(`no ${text}`, FULL_NEGATION.some((re) => re.test(text)))];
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

const PHYSICAL = /^(ethernet|gigabitethernet|tengigabitethernet|fastethernet|twentyfivegige|fortygigabitethernet|hundredgige|twogigabitethernet|mgmt)\d[\d/]*$/;

const NESTED_REMOVE = [/^neighbor\b/i, /^address-family\b/i, /^template\b/i, /^class\b/i, /^vni \d+/i, /^member vni\b/i, /^vrf\b/i, /^key \d+$/i];

function removeSection(n: Node, top: boolean): ScriptLine[] {
	const text = n.text;
	const lower = n.lower;
	if (top) {
		if (lower.startsWith('interface ')) {
			const name = interfaceName(text.slice(10));
			if (PHYSICAL.test(name)) return [{ text: `default ${text}`, note: { level: 'warning', message: 'A physical interface cannot be removed; this resets it to its defaults.' } }];
			return [{ text: `no ${text}` }];
		}
		if (/^route-map \S+ (permit|deny) \d+$/i.test(text) || /^(ip|ipv6) access-list\b/i.test(text) || /^object-group\b/i.test(text) || /^(vrf (definition|context)|ip vrf|key chain)\b/i.test(text)) return [{ text: `no ${text}` }];
		if (/^route-map \S+$/i.test(text)) return [{ text: `no ${text}` }];
		if (/^vlan [\d,-]+$/i.test(text)) return [{ text: `no ${text}` }];
		if (/^router \S+ \S+$/i.test(text)) return [{ text: `no ${text}` }];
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
	if (/^(vrf (definition|context)|ip vrf|vlan)\b/.test(t)) return 0;
	if (/^(object-group|key chain|ip sla)\b/.test(t)) return 1;
	if (/^(track|ip access-list|ipv6 access-list|access-list)\b/.test(t)) return 2;
	if (/^((ip|ipv6) prefix-list|ip as-path|ip community-list)\b/.test(t)) return 3;
	if (/^class-map\b/.test(t)) return 4;
	if (/^route-map\b/.test(t)) return 5;
	if (/^policy-map\b/.test(t)) return 6;
	return null;
}

// Users, AAA servers and the groups of them: added before the method lists and lines that use
// them, with the users before "aaa new-model", which sends logins to them. Removed after every
// other change, in the reverse order, so a login works at each step.
const LOGIN_ORDER = [/^(username|enable)\b/i, /^aaa new-model$/i, /^(tacacs|radius)(-server)?\b/i, /^aaa group\b/i, /^aaa\b/i];

function phaseOf(text: string, removing: boolean): number {
	const login = LOGIN_ORDER.findIndex((re) => re.test(text));
	if (login >= 0) return removing ? 70 - login : login === 4 ? 50 : 20 + login;
	if (/^feature\b/i.test(text) || /^nv overlay\b/i.test(text)) return removing ? 95 : 0;
	const rank = rankOf(text);
	if (rank === null) return 50;
	return removing ? 90 - rank : 10 + rank;
}

// --- Comparing

interface Out {
	platform: Platform;
	blocks: (Block & { phase: number; section: string })[];
	summary: Map<string, SectionSummary>;
	warnings: Set<string>;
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
	for (const c of n.children) addAll(c, out, phase, section, [...context, n.text]);
}

const sameInterface = (a: Node, b: Node) => /^interface\s/i.test(a.text) && a.key === b.key;

const VRF_LINE = /^(vrf member|vrf forwarding|ip vrf forwarding)\b/i;

// IOS named ACLs show no sequence numbers: their entries are in order.
const isOrderedAcl = (n: Node) => /^ip access-list (standard|extended) /i.test(n.text) && n.children.length > 0 && n.children.every((c) => !/^\d+ /.test(c.text) && !/\bsequence \d+$/i.test(c.text));

// An entry without its sequence number: what makes two entries the same to the device.
const entryBody = (text: string) =>
	text
		.replace(/^(\d+|sequence \d+) /i, '')
		.replace(/ sequence \d+$/i, '')
		.replace(/^((?:ip|ipv6) prefix-list \S+|ip as-path access-list \S+|ip community-list (?:(?:standard|expanded) )?\S+) seq \d+ /i, '$1 ')
		.toLowerCase();

// The running entries that leave their place while the same entry is set at another one.
function movedEntries(run: Node[], want: Node[]): Set<Node> {
	const wantByKey = new Map(want.map((n) => [n.key, n]));
	const runByKey = new Map(run.map((n) => [n.key, n]));
	const set = new Set(want.filter((w) => runByKey.get(w.key)?.text !== w.text).map((w) => entryBody(w.text)));
	return new Set(run.filter((r) => wantByKey.get(r.key)?.text !== r.text && set.has(entryBody(r.text))));
}

function diffChildren(run: Node[], want: Node[], context: string[], out: Out, phase: number, section: string) {
	const { platform } = out;
	const runKeys = new Map(run.map((n) => [n.key, n]));
	const wantKeys = new Map(want.map((n) => [n.key, n]));
	const removals: ScriptLine[] = [];
	const changes: ScriptLine[] = [];
	const movedLast: ScriptLine[] = [];
	const nested: (() => void)[] = [];
	let vrfChanged = false;
	const isAcl = /^(ip|ipv6) access-list /i.test(context.at(-1) ?? '');
	const moved = isAcl ? movedEntries(run, want) : new Set<Node>();
	const nxosAcl = isAcl && platform === 'nxos';

	for (const r of run) {
		if (wantKeys.has(r.key)) continue;
		if (VRF_LINE.test(r.text)) vrfChanged = true;
		if (r.children.length) {
			nested.unshift(() => emit(out, phase, section, context, removeSection(r, false)));
			count(out, section, 'removed', 1);
		} else {
			// Cisco's guide moves a rule on NX-OS by adding it at its new place first, so that its
			// traffic always has a rule. IOS takes no second copy of an entry, so there it goes first.
			if (nxosAcl && moved.has(r)) movedLast.push(...negate(r.text));
			else removals.push(...negate(r.text));
			count(out, section, 'removed');
		}
	}
	// IOS: an entry the list still holds elsewhere is not added again, so the old copy goes first.
	if (isAcl && !nxosAcl) for (const r of run) if (moved.has(r) && wantKeys.has(r.key)) removals.push(...negate(r.text));
	for (const w of want) {
		const r = runKeys.get(w.key);
		if (!r) {
			if (VRF_LINE.test(w.text)) vrfChanged = true;
			if (w.children.length) {
				nested.push(() => addAll(w, out, phase, section, context));
				count(out, section, 'added', 1);
			} else {
				changes.push(...toSet(w.text));
				count(out, section, 'added');
			}
			continue;
		}
		if (r.children.length || w.children.length) {
			if (r.text !== w.text && !sameInterface(r, w)) {
				// Same key, different header ("no X" against "X" with children): replace it.
				nested.push(() => {
					emit(out, phase, section, context, removeSection(r, false));
					addAll(w, out, phase, section, context);
				});
				count(out, section, 'changed');
			} else if (isOrderedAcl(r) || isOrderedAcl(w)) {
				nested.push(() => orderedAcl(r, w, context, out, phase, section));
			} else {
				nested.push(() => diffChildren(r.children, w.children, [...context, w.text], out, phase, section));
			}
			continue;
		}
		if (r.text === w.text || sameVlans(r.text, w.text)) continue;
		if (VRF_LINE.test(w.text)) vrfChanged = true;
		const goneAlready = isAcl && !nxosAcl && moved.has(r);
		if (!goneAlready && (ruleOf(w.text)?.removeFirst || /\bsequence \d+$/i.test(w.text))) changes.push(...negate(r.text));
		changes.push(...changeTo(r.text, w.text));
		count(out, section, 'changed');
	}

	// Changing an interface's VRF removes its layer-3 configuration (addresses, anycast gateway,
	// routing): set its lines again after the VRF line. Setting a line that is there does no harm.
	if (vrfChanged) {
		const keep = /^(description|shutdown|no shutdown|mtu|switchport)\b/i;
		const again = want.filter((w) => !VRF_LINE.test(w.text) && !w.children.length && !keep.test(w.text) && !changes.some((c) => c.text === w.text));
		changes.push(...again.map((w) => ({ text: w.text })));
		out.warnings.add(`Changing the VRF of ${context.join(' > ')} removes its layer-3 configuration; the commands set it again after the VRF.`);
	}
	emit(out, phase, section, context, [...removals, ...changes, ...movedLast]);
	nested.forEach((f) => f());
}

// The lines that turn one ordered list without sequence numbers into another in place, or null:
// entries can be removed, and added at the end, and nothing else. A repeated entry is left out of
// this, as "no" and the entry does not say which one goes. So is an added entry with a number,
// which can be one that the running list uses for another entry.
function inPlace(run: string[], want: string[]): { gone: string[]; added: string[] } | null {
	const [a, b] = [run.map(entryBody), want.map(entryBody)];
	if (new Set(a).size !== a.length || new Set(b).size !== b.length) return null;
	const kept = a.filter((t) => b.includes(t));
	if (!kept.length || kept.some((t, i) => b[i] !== t)) return null;
	const added = want.slice(kept.length);
	if (added.some((t) => entryBody(t) !== t.toLowerCase())) return null;
	return { gone: run.filter((_, i) => !b.includes(a[i])), added };
}

// An IOS ACL without sequence numbers: entries added at the end, or entries removed, can be done
// in place, as Cisco's document 23602 does; anything else needs the ACL removed and created again.
function orderedAcl(r: Node, w: Node, context: string[], out: Out, phase: number, section: string) {
	const a = r.children.map((c) => c.text);
	const b = w.children.map((c) => c.text);
	// Compared without numbers: the running side may show them when the intended one has none.
	if (a.map(entryBody).join('\n') === b.map(entryBody).join('\n')) return;
	const inner = [...context, w.text];
	const edit = inPlace(a, b);
	if (edit) {
		emit(out, phase, section, inner, [...edit.gone.flatMap(negate), ...edit.added.map((text) => ({ text }))]);
		if (edit.gone.length) count(out, section, 'removed', edit.gone.length);
		if (edit.added.length) count(out, section, 'added', edit.added.length);
		return;
	}
	out.warnings.add(`${w.text} has entries reordered or changed and no sequence numbers, so it is removed and created again. While it is being recreated, traffic it filters may be dropped.`);
	emit(out, phase, section, context, [{ text: `no ${r.text}`, note: { level: 'warning', message: 'The ACL is removed and created again.' } }]);
	addAll(w, out, phase, section, context);
	count(out, section, 'changed');
}

// Top-level lines that form one ordered list without sequence numbers: IOS numbered ACLs and
// AS-path and community lists. Only additions at the end can be made in place.
function listId(text: string): string | null {
	const m = /^(access-list \S+|ip as-path access-list \S+|ip community-list (?:(?:standard|expanded) )?\S+) (permit|deny|remark)\b/i.exec(text);
	return m ? m[1] : null;
}

function diffLists(run: Node[], want: Node[], out: Out) {
	const ids = new Set([...run, ...want].map((n) => listId(n.text)).filter((x): x is string => !!x));
	for (const id of ids) {
		const a = run.filter((n) => listId(n.text) === id).map((n) => n.text);
		const b = want.filter((n) => listId(n.text) === id).map((n) => n.text);
		if (a.join('\n') === b.join('\n')) continue;
		if (!b.length) {
			emit(out, phaseOf(id, true), id, [], [{ text: `no ${id}` }]);
			count(out, id, 'removed', a.length);
		} else if (b.length > a.length && a.every((t, i) => b[i] === t)) {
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
const PREFIX_ENTRY = /^((?:ip|ipv6) prefix-list \S+) (seq \d+ )?(permit|deny) /i;

function diffPrefixLists(run: Node[], want: Node[], out: Out): Set<Node> {
	const handled = new Set<Node>();
	const idOf = (n: Node) => (n.children.length ? null : (PREFIX_ENTRY.exec(n.text)?.[1] ?? null));
	const numbered = (n: Node) => !!PREFIX_ENTRY.exec(n.text)?.[2];
	for (const id of new Set([...run, ...want].map(idOf).filter((x): x is string => !!x))) {
		const [a, b] = [run, want].map((nodes) => nodes.filter((n) => idOf(n) === id));
		if (!a.length || !b.length || (a.every(numbered) && b.every(numbered))) continue;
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
	let open: string[] = [];
	for (const b of blocks) {
		let same = 0;
		while (same < b.context.length && same < open.length && b.context[same] === open[same]) same++;
		for (let i = same; i < b.context.length; i++) out.push({ text: indent.repeat(i) + b.context[i] });
		for (const l of b.lines) out.push({ ...l, text: l.text.split('\n').map((t, k) => (k ? t : indent.repeat(b.context.length) + t)).join('\n') });
		open = [...b.context, b.lines.at(-1)?.text ?? ''];
	}
	return out;
}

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
			level = level.find((n) => n.key === keyOf(text))?.children ?? [];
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

export function remediate(runningText: string, intendedText: string, platformChoice: PlatformChoice = 'auto'): Remediation {
	const platform = platformChoice === 'auto' ? detectPlatform(`${runningText}\n${intendedText}`) : platformChoice;
	const want = toNodes(parseTree(intendedText));
	const out: Out = { platform, blocks: [], summary: new Map(), warnings: new Set() };
	const takers = new Set<Node>();
	const run = toNodes(parseTree(runningText)).map((n) => {
		const w = platform === 'ios' && n.lower.startsWith('router bgp ') && want.find((x) => x.key === n.key);
		return w ? { ...n, children: withoutGoneNeighbors(n.children, w.children, [n.text], out.warnings, takers) } : n;
	});

	const isList = (n: Node) => !n.children.length && !!listId(n.text);
	const isVlanLine = (n: Node) => /^vlan [\d,-]+$/i.test(n.text);
	diffLists(run.filter(isList), want.filter(isList), out);
	const inOrder = diffPrefixLists(run, want, out);

	// VLANs: one set, whether written as ranges or sections.
	const vRun = vlanSet(run.filter(isVlanLine));
	const vWant = vlanSet(want.filter(isVlanLine));
	const added = [...vWant].filter((v) => !vRun.has(v));
	const gone = [...vRun].filter((v) => !vWant.has(v));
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
	const runRest = rest(run).concat(run.filter(vlanSection));
	const wantRest = rest(want).concat(want.filter(vlanSection));

	// Top-level sections, each at its phase.
	const runKeys = new Map(runRest.map((n) => [n.key, n]));
	const wantKeys = new Map(wantRest.map((n) => [n.key, n]));
	// A prefix-list entry that gets another number: the old copy goes first, as in an IOS ACL.
	const isEntry = (n: Node) => PREFIX_ENTRY.test(n.text);
	const moved = movedEntries(runRest.filter(isEntry), wantRest.filter(isEntry));
	for (const r of moved) emit(out, phaseOf(r.text, false), r.text, [], negate(r.text));
	for (const r of runRest) {
		if (wantKeys.has(r.key)) continue;
		if (moved.has(r)) {
			count(out, r.text, 'removed');
			continue;
		}
		// A section with nothing under it (an empty route-map sequence) is still removed as one.
		const asSection = removeSection(r, true);
		const known = !asSection.some((l) => l.note?.level === 'check');
		emit(out, phaseOf(r.text, true), r.text, [], r.children.length || known ? asSection : negate(r.text));
		count(out, r.text, 'removed');
	}
	for (const w of wantRest) {
		const r = runKeys.get(w.key);
		const phase = phaseOf(w.text, false);
		if (!r) {
			addAll(w, out, phase, w.text, []);
			count(out, w.text, 'added');
			continue;
		}
		if (!r.children.length && !w.children.length) {
			if (r.text === w.text) continue;
			const lines: ScriptLine[] = CREDENTIAL.test(w.text) && CREDENTIAL.test(r.text) ? userChange(r.text, w.text, platform) : ruleOf(w.text)?.removeFirst && !moved.has(r) ? [...negate(r.text), { text: w.text }] : [{ text: w.text }];
			emit(out, phase, w.text, [], lines);
			count(out, w.text, 'changed');
			continue;
		}
		if (r.text !== w.text && !sameInterface(r, w)) {
			emit(out, phaseOf(r.text, true), r.text, [], removeSection(r, true));
			addAll(w, out, phase, w.text, []);
			count(out, w.text, 'changed');
		} else if (isOrderedAcl(r) || isOrderedAcl(w)) {
			orderedAcl(r, w, [], out, phase, w.text);
		} else {
			diffChildren(r.children, w.children, [w.text], out, phase, w.text);
		}
	}

	// In phase order; within a phase, as found. Consecutive blocks with the same context merge.
	const sorted = out.blocks.map((b, i) => ({ b, i })).sort((x, y) => x.b.phase - y.b.phase || x.i - y.i).map((x) => x.b);
	const blocks: Block[] = [];
	for (const b of sorted) {
		const last = blocks.at(-1);
		if (last && last.context.join('\n') === b.context.join('\n')) last.lines.push(...b.lines);
		else blocks.push({ context: b.context, lines: [...b.lines] });
	}

	if (platform === 'ios') warnDeactivated(blocks, run, takers, out.warnings);

	const MANAGEMENT = /^(line (vty|con)|interface mgmt|aaa |username |ip ssh|ssh |tacacs|radius|vrf context management|ip http)/i;
	if (blocks.some((b) => MANAGEMENT.test(b.context[0] ?? '') || b.lines.some((l) => MANAGEMENT.test(l.text)))) {
		out.warnings.add('These commands change management access (lines, the management interface, AAA or SSH). Keep a second session open while you apply them.');
	}

	if (blocks.some((b) => b.lines.some((l) => /^(no )?aaa new-model$/i.test(l.text)))) {
		out.warnings.add('"aaa new-model" changes how every line logs in as soon as it is entered. Check that a local user works before you turn it on or off.');
	}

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
