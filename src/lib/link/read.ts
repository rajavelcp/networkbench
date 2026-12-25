// Reads one end of a link for the link config checker: the interfaces of a pasted IOS-XE or NX-OS
// configuration, how each one switches or routes, its addresses and its MTU.
//
// The defaults come from Cisco's guides, linked on the page (src/data/sources.ts):
// - IOS-XE switch ports are "dynamic auto" and NX-OS ones "access"; VLAN 1 is the access and native
//   VLAN, and a trunk allows every VLAN (Catalyst 9300 VLAN guide, Nexus 9000 interfaces guide).
// - Whether a Nexus port with no switchport line switches or routes depends on the model, so it is
//   only read from the port's own lines or "system default switchport", never assumed.
// - The MTU is 1500; "system mtu" sets it for a whole Catalyst 9000, and a port's own "mtu" wins.

import { type Subnet, formatAddress, parseAddress, parseSubnet } from '../ip';
import { type Platform, type PlatformChoice, readPlatform } from '../platform';
import { interfaceName, vlanList } from '../config/references';
import { type ConfigLine, parseTree, walk } from '../config/tree';

export type Side = 'a' | 'b';
export type InterfaceKind = 'physical' | 'channel' | 'svi' | 'sub' | 'loopback' | 'other';

// A value and the line that sets it; no line when it is the platform's default.
export interface Value<T> {
	value: T;
	line?: number;
}

export interface Address {
	subnet: Subnet;
	line: number;
}

export interface Interface {
	// The name in one spelling, to match "Gi0/0/1" with "GigabitEthernet0/0/1".
	id: string;
	name: string;
	line: number;
	kind: InterfaceKind;
	lines: ConfigLine[];
	vrf: string;
	// Interface templates and port profiles it takes lines from that the paste does not hold.
	missing: string[];
}

export interface Device {
	side: Side;
	// "SW1", or "End A" when the paste has no hostname.
	name: string;
	hostname: string;
	platform: Platform;
	sure: boolean;
	tree: ConfigLine[];
	interfaces: Map<string, Interface>;
}

const kindOf = (id: string): InterfaceKind => {
	if (/^port-channel\d+$/.test(id)) return 'channel';
	if (/^vlan\d+$/.test(id)) return 'svi';
	if (/^loopback/.test(id)) return 'loopback';
	if (/^[a-z-]+[\d/]*\.\d+$/.test(id)) return 'sub';
	return /ethernet|gige|^mgmt/.test(id) ? 'physical' : 'other';
};

// The interfaces an "interface" line names: one, or the ports of "range Gi1/0/1 - 4, Gi1/0/7" and
// NX-OS's "Ethernet1/1-4".
export function namesOf(node: ConfigLine): string[] {
	const range = node.lower[1] === 'range';
	const words = node.words.slice(range ? 2 : 1).filter((w) => !/^(point-to-point|multipoint|l2transport)$/i.test(w));
	return words
		.join('')
		.split(',')
		.flatMap((part) => {
			const m = /^([a-z-]+[\d/.]*?)(\d+)-(?:[a-z\d/]*[a-z/])?(\d+)$/i.exec(part);
			if (!m) return part ? [part] : [];
			const [lo, hi] = [Number(m[2]), Number(m[3])];
			return hi < lo || hi - lo > 1000 ? [part] : Array.from({ length: hi - lo + 1 }, (_, n) => `${m[1]}${lo + n}`);
		});
}

// The lines that hold once each has been typed: "no mtu" takes "mtu 9216" back, and "switchport"
// takes "no switchport" back.
export function settled(lines: ConfigLine[]): ConfigLine[] {
	let out: ConfigLine[] = [];
	for (const node of lines) {
		const command = node.lower.join(' ');
		const undone = command.startsWith('no ') ? command.slice(3) : null;
		out = out.filter((o) => {
			const earlier = o.lower.join(' ');
			return undone === null ? earlier !== `no ${command}` : earlier !== undone && !earlier.startsWith(`${undone} `);
		});
		out.push(node);
	}
	return out;
}

const TEMPLATE = /^(?:source template|inherit port-profile) (\S+)/i;

// The lines of an interface with those of its templates and port profiles before them, as its own
// lines win.
function withTemplates(lines: ConfigLine[], templates: Map<string, ConfigLine>, missing: string[], seen = new Set<string>()): ConfigLine[] {
	const from = lines.flatMap((node) => {
		const name = TEMPLATE.exec(node.words.join(' '))?.[1];
		if (!name || seen.has(name)) return [];
		seen.add(name);
		const template = templates.get(name);
		if (!template) missing.push(name);
		return template ? withTemplates(template.children, templates, missing, seen) : [];
	});
	return [...from, ...lines];
}

// Commands typed short, which "show running-config" never prints and the rules below do not read.
const FULL = ['switchport mode', 'switchport access vlan', 'switchport trunk native vlan', 'switchport trunk allowed vlan', 'switchport nonegotiate', 'ip address', 'encapsulation dot1q', 'channel-group', 'shutdown'].map((c) => c.split(' '));
function isShort(words: string[]): boolean {
	const typed = words[0] === 'no' ? words.slice(1) : words;
	return FULL.some((full) => {
		const common = full.slice(0, typed.length);
		return typed[0].length > 1 && common.every((w, n) => w.startsWith(typed[n])) && common.some((w, n) => w !== typed[n]);
	});
}

export interface Broken {
	line: number;
	text: string;
	why: 'margin' | 'more' | 'wrapped' | 'short';
}

// What each message says after the line it names.
export const WHY_BROKEN: Record<Broken['why'], string> = {
	margin: 'without the spaces that put it under the line it belongs to, so this tool cannot tell which lines belong together. Paste the output of “show running-config” as the device prints it.',
	more: 'from a terminal that stopped at each page, which breaks the lines around it. Enter “terminal length 0”, then “show running-config” again, and paste that.',
	wrapped: 'where a line was cut in two, so this tool cannot read the whole list. Join the two parts, or paste the output of “show running-config” from a wider window.',
	short: 'in short form, which this tool does not read. Paste the output of “show running-config”, which has every command in full.',
};

// The first sign that the lines cannot be given to their interfaces, or that some were cut: lost
// indentation, the prompts of a session, the "--More--" of a paged terminal, a line the terminal
// wrapped, commands typed short. Every setting lost that way would read as a default, and fit.
export function brokenLine(text: string): Broken | null {
	const more = text.split(/\r?\n/).findIndex((l) => /^\W*--\s?more\s?--/i.test(l));
	if (more >= 0) return { line: more + 1, text: '--More--', why: 'more' };
	let after = false;
	for (const node of walk(parseTree(text))) {
		const command = node.words.join(' ').replace(/^\S+\(config[^)]*\)#\s*/i, '');
		const at = (why: Broken['why']): Broken => ({ line: node.line, text: command, why });
		const list = /^switchport trunk allowed vlan (?:(?:add|remove|except) )?(\d.*)$/i.exec(command);
		// A certificate has lines of digits too, but under a line of its own.
		if ((/^\d+([,-]\d+)*,?$/.test(command) && (!node.parent || /[,-]/.test(command))) || (list && !vlanList(list[1].replace(/\s+/g, '')))) return at('wrapped');
		if (node.parent) {
			const owner = node.parent.lower[0];
			if (/^interface \S/i.test(command) && owner === 'interface') return at('margin');
			if (/^(no )?(switchport\b|channel-group \d)/i.test(command) && !/^(interface|template|port-profile)$/.test(owner)) return at(/^int?/.test(owner) && 'interface'.startsWith(owner) ? 'short' : 'margin');
			if (owner === 'interface' && isShort(node.lower)) return at('short');
			continue;
		}
		if (/^interface \S/i.test(command)) after = true;
		else if (after && /^(no )?(switchport|ip address|ipv6 address|channel-group \d|encapsulation dot1q|shutdown$|ip (router )?ospf \S+ area|vrf member|mtu \d)\b/i.test(command)) return at('margin');
		else if (/^(neighbor \S+ (remote-as|peer-group)|network [\d./ ]+ area) /i.test(command)) return at('margin');
	}
	return null;
}

export function readDevice(text: string, choice: PlatformChoice, side: Side): Device {
	const tree = parseTree(text);
	const read = readPlatform(text);
	const interfaces = new Map<string, Interface>();
	const templates = new Map<string, ConfigLine>();
	for (const node of walk(tree)) {
		const template = /^(?:template|port-profile(?: type \S+)?) (\S+)$/i.exec(node.words.join(' '));
		if (template && !node.parent) templates.set(template[1], node);
		if (node.lower[0] !== 'interface' || node.words.length < 2 || node.parent) continue;
		for (const name of namesOf(node)) {
			const id = interfaceName(name);
			const known = interfaces.get(id);
			if (known) known.lines.push(...node.children);
			else interfaces.set(id, { id, name, line: node.line, kind: kindOf(id), lines: [...node.children], vrf: 'default', missing: [] });
		}
	}
	for (const i of interfaces.values()) i.lines = settled(withTemplates(i.lines, templates, i.missing));
	for (const i of interfaces.values()) i.vrf = find(i.lines, /^(?:(?:ip )?vrf forwarding|vrf member) (\S+)$/i)?.m[1] ?? 'default';
	const hostname = find(tree, /^(?:hostname|switchname) (\S+)$/i)?.m[1] ?? '';
	return { side, name: hostname || `End ${side.toUpperCase()}`, hostname, platform: choice === 'auto' ? read.platform : choice, sure: choice !== 'auto' || read.sure, tree, interfaces };
}

// The last line that matches, as a later line replaces an earlier one.
export function find(lines: ConfigLine[], pattern: RegExp): { m: RegExpExecArray; line: number } | null {
	for (let i = lines.length - 1; i >= 0; i--) {
		const m = pattern.exec(lines[i].words.join(' '));
		if (m) return { m, line: lines[i].line };
	}
	return null;
}

// Whether "X" or "no X" comes last, or null with neither.
export function flag(lines: ConfigLine[], command: string): Value<boolean> | null {
	const found = find(lines, new RegExp(`^(no )?${command}$`, 'i'));
	return found && { value: !found.m[1], line: found.line };
}

const number = (lines: ConfigLine[], pattern: RegExp): Value<number> | null => {
	const found = find(lines, pattern);
	return found && { value: Number(found.m[1]), line: found.line };
};

// --- Port-channels

export type BundleProtocol = 'LACP' | 'PAgP' | 'none';
export interface Bundle {
	group: number;
	mode: string;
	protocol: BundleProtocol;
	line: number;
}

export function bundleOf(i: Interface): Bundle | null {
	const found = find(i.lines, /^channel-group (\d+)(?: force)?(?: mode (\S+))?/i);
	if (!found) return null;
	const mode = (found.m[2] ?? 'on').toLowerCase();
	const protocol = mode === 'active' || mode === 'passive' ? 'LACP' : mode === 'desirable' || mode === 'auto' ? 'PAgP' : 'none';
	return { group: Number(found.m[1]), mode, protocol, line: found.line };
}

export const membersOf = (d: Device, channel: Interface) => [...d.interfaces.values()].filter((i) => i.kind === 'physical' && `port-channel${bundleOf(i)?.group}` === channel.id);

// The interface that carries the port's VLANs and addresses: its port-channel, or itself.
export function logicalOf(d: Device, i: Interface): { logical: Interface; missing: boolean } {
	const bundle = i.kind === 'physical' ? bundleOf(i) : null;
	if (!bundle) return { logical: i, missing: false };
	const channel = d.interfaces.get(`port-channel${bundle.group}`);
	return { logical: channel ?? i, missing: !channel };
}

// --- Switching or routing

export type Layer = 'switched' | 'routed' | 'unknown';

const ROUTED = /^(no switchport|no ip address|ip address .+|ipv6 (address .+|enable)|ip unnumbered .+|encapsulation dot1q .+|(ip )?vrf forwarding .+|vrf member .+|ip ospf \d+ area .+|ip router ospf .+|ipv6 (ospf|router ospfv3) .+|ospfv3 .+)$/i;

export const subinterfacesOf = (d: Device, i: Interface) => [...d.interfaces.values()].filter((s) => s.kind === 'sub' && s.id.startsWith(`${i.id}.`));

export function layerOf(d: Device, i: Interface): Value<Layer> {
	const none = find(i.lines, /^no switchport$/i);
	if (none) return { value: 'routed', line: none.line };
	const switched = find(i.lines, /^switchport( .+)?$/i);
	if (switched) return { value: 'switched', line: switched.line };
	const routed = find(i.lines, ROUTED);
	if (routed) return { value: 'routed', line: routed.line };
	const sub = subinterfacesOf(d, i)[0];
	if (sub) return { value: 'routed', line: sub.line };
	if (d.platform === 'nxos') {
		const system = flag(d.tree, 'system default switchport');
		return system ? { value: system.value ? 'switched' : 'routed', line: system.line } : { value: 'unknown' };
	}
	// A Catalyst switch port that was never touched shows no line at all; a router shows "no ip address".
	const catalyst = find(d.tree, /^(spanning-tree mode|system mtu|vlan \d|vtp |switch \d+ provision)/i) || [...d.interfaces.values()].some((o) => find(o.lines, /^switchport /i));
	return { value: catalyst ? 'switched' : 'unknown' };
}

// --- VLANs

export const ALL_VLANS = 4094;
const everyVlan = () => new Set(Array.from({ length: ALL_VLANS }, (_, n) => n + 1));

export interface Switching {
	mode: Value<string>;
	access: Value<number>;
	native: Value<number>;
	allowed: Value<Set<number>>;
	// Whether the port sends DTP, which is what a port in a dynamic mode listens for.
	dtp: boolean;
	tagsNative: Value<boolean>;
	voice: Value<number> | null;
}

function allowedVlans(i: Interface): Value<Set<number>> {
	let set = everyVlan();
	let line: number | undefined;
	for (const node of i.lines) {
		const m = /^switchport trunk allowed vlan (?:(add|remove|except) )?(.+)$/i.exec(node.words.join(' '));
		if (!m) continue;
		line = node.line;
		const [, how, text] = m;
		const word = text.toLowerCase();
		if (word === 'all' || word === 'none') {
			set = word === 'all' ? everyVlan() : new Set();
			continue;
		}
		const vlans = (vlanList(text.replace(/\s+/g, '')) ?? []).map(Number);
		if (how?.toLowerCase() === 'add') for (const v of vlans) set.add(v);
		else if (how?.toLowerCase() === 'remove') for (const v of vlans) set.delete(v);
		else if (how) {
			set = everyVlan();
			for (const v of vlans) set.delete(v);
		} else set = new Set(vlans);
	}
	return { value: set, line };
}

export function switchingOf(d: Device, i: Interface): Switching {
	const mode = find(i.lines, /^switchport mode (.+)$/i);
	const own = flag(i.lines, 'switchport trunk native vlan tag');
	return {
		mode: mode ? { value: mode.m[1].toLowerCase(), line: mode.line } : { value: d.platform === 'nxos' ? 'access' : 'dynamic auto' },
		access: number(i.lines, /^switchport access vlan (\d+)$/i) ?? { value: 1 },
		native: number(i.lines, /^switchport trunk native vlan (\d+)$/i) ?? { value: 1 },
		allowed: allowedVlans(i),
		dtp: d.platform === 'ios' && !flag(i.lines, 'switchport nonegotiate')?.value,
		tagsNative: own ?? flag(d.tree, 'vlan dot1q tag native(?: exclude control)?') ?? { value: false },
		voice: number(i.lines, /^switchport voice vlan (\d+)$/i),
	};
}

// What a port ends up as, next to the port at the other end: DTP's table in the Catalyst VLAN guide.
export function operating(own: Switching, other: Switching): 'trunk' | 'access' | null {
	const mode = own.mode.value;
	if (mode === 'trunk' || mode === 'access') return mode;
	if (mode !== 'dynamic auto' && mode !== 'dynamic desirable') return null;
	if (!other.dtp) return 'access';
	const asks = other.mode.value === 'trunk' || other.mode.value === 'dynamic desirable';
	return asks || (mode === 'dynamic desirable' && other.mode.value === 'dynamic auto') ? 'trunk' : 'access';
}

// The VLANs the paste creates, or null when it creates none: a Catalyst in VTP server mode keeps
// them out of its configuration.
export function vlansCreated(d: Device): Set<number> | null {
	const out = new Set<number>([1]);
	for (const node of d.tree) {
		const m = /^vlan ([\d,-]+)$/i.exec(node.words.join(' '));
		for (const v of (m && vlanList(m[1])) || []) out.add(Number(v));
	}
	return out.size > 1 ? out : null;
}

// The VLANs that are suspended or shut down, with the line that does it.
export function vlansOff(d: Device): Map<number, number> {
	const out = new Map<number, number>();
	for (const node of d.tree) {
		const m = /^(?:(shutdown) )?vlan ([\d,-]+)$/i.exec(node.words.join(' '));
		if (!m) continue;
		const suspended = find(node.children, /^state (active|suspend)$/i);
		const off = m[1] ? node.line : suspended?.m[1].toLowerCase() === 'suspend' ? suspended.line : flag(node.children, 'shutdown')?.value ? flag(node.children, 'shutdown')!.line : undefined;
		if (off !== undefined) for (const v of vlanList(m[2]) ?? []) out.set(Number(v), off);
	}
	return out;
}

// The tag of a routed subinterface; "native" ones send their packets untagged.
export function tagOf(i: Interface): { vlan: number; native: boolean; double: boolean; line: number } | null {
	const found = find(i.lines, /^encapsulation dot1q (\d+)( native)?( second-dot1q .+)?$/i);
	return found && { vlan: Number(found.m[1]), native: !!found.m[2], double: !!found.m[3], line: found.line };
}

// --- Addresses

export function addressesOf(d: Device, i: Interface, family: 4 | 6): Address[] {
	const lent = family === 4 ? find(i.lines, /^ip unnumbered (.+)$/i) : null;
	if (lent) {
		const lender = d.interfaces.get(interfaceName(lent.m[1]));
		return lender && lender !== i && !find(lender.lines, /^ip unnumbered /i) ? addressesOf(d, lender, 4) : [];
	}
	const out: Address[] = [];
	let primary: Address | null = null;
	for (const node of i.lines) {
		const text = node.words.join(' ');
		const m = family === 4 ? /^ip address ([\d.]+(?:\/\d+| [\d.]+))( secondary)?/i.exec(text) : /^ipv6 address ([\da-f:.]+\/\d+)\b(?! *link-local)/i.exec(text);
		const subnet = m && parseSubnet(m[1]);
		if (!subnet) continue;
		if (family === 4 && !m[2]) primary = { subnet, line: node.line };
		else out.push({ subnet, line: node.line });
	}
	// The primary address first: OSPF and BGP speak from it. A later one replaces an earlier one.
	return primary ? [primary, ...out] : out;
}

// Whether an interface has nothing of its own to route with, such as the "interface Vlan1" with "no
// ip address" of most Catalysts.
export const bare = (d: Device, i: Interface) => !i.missing.length && !addressesOf(d, i, 4).length && !learned(d, i, 4) && !runsIpv6(i);

export const unnumbered = (i: Interface) => !!find(i.lines, /^ip unnumbered /i);
export const runsIpv6 = (i: Interface) => !!find(i.lines, /^ipv6 (enable|address .+|link-local .+)$/i);

// The link-local address a line sets; without one the interface makes its own.
export function linkLocalOf(i: Interface): string | null {
	const found = find(i.lines, /^ipv6 (?:address ([\da-f:.]+)(?:\/\d+)? link-local|link-local ([\da-f:.]+))/i);
	const a = found && parseAddress(found.m[1] ?? found.m[2]);
	return a ? formatAddress(a.value, a.family) : null;
}

// Whether an address comes from somewhere the paste does not show: another device, a prefix
// delegated to the router, or an interface that was not pasted.
export function learned(d: Device, i: Interface, family: 4 | 6): boolean {
	if (family === 6) return !!find(i.lines, /^ipv6 address (?!use-link-local-only)[a-z][\w.-]*( |$)/i) && !find(i.lines, /^ipv6 address [\da-f]*:/i);
	return !!find(i.lines, /^ip address (dhcp|negotiated|pool)\b/i) || (unnumbered(i) && !addressesOf(d, i, 4).length);
}

// --- MTU

export function portMtu(d: Device, i: Interface): Value<number> {
	const own = number(i.lines, /^mtu (\d+)$/i);
	if (own) return own;
	if (d.platform === 'ios') {
		// Catalyst 3750 and the like: "system mtu" is for the 10/100 ports and "jumbo" for the rest.
		const jumbo = /^fastethernet/.test(i.id) ? null : number(d.tree, /^system mtu jumbo (\d+)$/i);
		return jumbo ?? number(d.tree, /^system mtu (\d+)$/i) ?? { value: 1500 };
	}
	return { value: 1500 };
}

// The MTU a Nexus sets for its switch ports in its network-qos policy, or null without one. The Nexus
// 3000 (some models), 5000 and 6000 take it from there and the others from the port ("Configure and
// Verify Maximum Transmission Unit on Cisco Nexus Platforms"), and the paste does not name the model.
export function qosMtu(d: Device): Value<number> | null {
	if (d.platform !== 'nxos') return null;
	const lines = [...walk(d.tree)];
	const used = lines.flatMap((n) => /^service-policy type network-qos (\S+)$/i.exec(n.words.join(' '))?.[1] ?? []);
	const policy = d.tree.find((n) => used.includes(/^policy-map type network-qos (\S+)$/i.exec(n.words.join(' '))?.[1] ?? ''));
	const mtu = policy && number([...walk(policy.children)], /^mtu (\d+)$/i);
	return mtu && mtu.value !== 1500 ? mtu : null;
}

// The largest IP packet an interface sends, or null where the guides read do not say.
export function ipMtu(d: Device, i: Interface, family: 4 | 6): Value<number> | null {
	const own = d.platform === 'ios' ? number(i.lines, family === 4 ? /^ip mtu (\d+)$/i : /^ipv6 mtu (\d+)$/i) : null;
	if (own) return own;
	if (d.platform === 'ios' && !find(i.lines, /^mtu \d+$/i) && find(d.tree, /^system mtu (jumbo|routing) \d+$/i)) return number(d.tree, /^system mtu routing (\d+)$/i) ?? number(d.tree, /^system mtu (\d+)$/i) ?? { value: 1500 };
	if (i.kind !== 'sub' || find(i.lines, /^mtu \d+$/i)) return portMtu(d, i);
	const parent = d.interfaces.get(i.id.replace(/\.\d+$/, ''));
	const above = parent ? portMtu(d, parent) : { value: 1500 };
	return d.platform === 'nxos' && above.line ? null : above;
}

// Whether an interface is switched off, or null when a Nexus port or SVI has neither line: both start
// shut down (Nexus 9000 interfaces guide), and the paste may have left "no shutdown" out.
export function shutdownOf(d: Device, i: Interface): Value<boolean> | null {
	const found = flag(i.lines, 'shutdown');
	if (found) return found;
	if (d.platform === 'ios' || !(i.kind === 'svi' || i.kind === 'physical') || i.id.startsWith('mgmt')) return { value: false };
	const up = i.kind === 'physical' && layerOf(d, i).value === 'switched' ? flag(d.tree, 'system default switchport shutdown') : null;
	return up && !up.value ? up : null;
}
