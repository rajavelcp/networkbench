// Reads one end of a link for the link config checker: the interfaces of a pasted IOS-XE or NX-OS
// configuration, how each one switches or routes, its addresses and its MTU.
//
// The defaults come from Cisco's guides, linked on the page (src/data/sources.ts):
// - IOS-XE switch ports are "dynamic auto" and NX-OS ones "access"; VLAN 1 is the access and native
//   VLAN, and a trunk allows every VLAN (Catalyst 9300 VLAN guide, Nexus 9000 interfaces guide).
// - Whether a Nexus port with no switchport line switches or routes depends on the model, so it is
//   only read from the port's own lines or "system default switchport", never assumed.
// - The MTU is 1500; "system mtu" sets it for a whole Catalyst 9000, and a port's own "mtu" wins.

import { type Subnet, parseSubnet } from '../ip';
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

export function readDevice(text: string, choice: PlatformChoice, side: Side): Device {
	const tree = parseTree(text);
	const read = readPlatform(text);
	const interfaces = new Map<string, Interface>();
	for (const node of walk(tree)) {
		if (node.lower[0] !== 'interface' || node.words.length < 2 || node.lower[1] === 'range') continue;
		if (node.parent) continue;
		const name = node.words.slice(1).filter((w) => !/^(point-to-point|multipoint|l2transport)$/i.test(w)).join('');
		const id = interfaceName(name);
		const known = interfaces.get(id);
		if (known) known.lines.push(...node.children);
		else interfaces.set(id, { id, name, line: node.line, kind: kindOf(id), lines: [...node.children], vrf: 'default' });
	}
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
		tagsNative: own ?? flag(d.tree, 'vlan dot1q tag native') ?? { value: false },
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
	for (const node of i.lines) {
		const text = node.words.join(' ');
		const m = family === 4 ? /^ip address ([\d.]+(?:\/\d+| [\d.]+))( secondary)?/i.exec(text) : /^ipv6 address ([\da-f:.]+\/\d+)(?! *link-local)/i.exec(text);
		const subnet = m && parseSubnet(m[1]);
		if (!subnet) continue;
		// The primary address first: OSPF and BGP speak from it.
		if (family === 4 && !m[2]) out.unshift({ subnet, line: node.line });
		else out.push({ subnet, line: node.line });
	}
	return out;
}

export const unnumbered = (i: Interface) => !!find(i.lines, /^ip unnumbered /i);
export const runsIpv6 = (i: Interface) => !!find(i.lines, /^ipv6 (enable|address .+)$/i);

// --- MTU

export function portMtu(d: Device, i: Interface): Value<number> {
	const own = number(i.lines, /^mtu (\d+)$/i);
	if (own) return own;
	return (d.platform === 'ios' && number(d.tree, /^system mtu (\d+)$/i)) || { value: 1500 };
}

// The largest IP packet an interface sends, or null where the guides read do not say.
export function ipMtu(d: Device, i: Interface, family: 4 | 6): Value<number> | null {
	const own = d.platform === 'ios' ? number(i.lines, family === 4 ? /^ip mtu (\d+)$/i : /^ipv6 mtu (\d+)$/i) : null;
	if (own) return own;
	if (i.kind !== 'sub' || find(i.lines, /^mtu \d+$/i)) return portMtu(d, i);
	const parent = d.interfaces.get(i.id.replace(/\.\d+$/, ''));
	const above = parent ? portMtu(d, parent) : { value: 1500 };
	return d.platform === 'nxos' && above.line ? null : above;
}

// Whether an interface is switched off, or null when a Nexus SVI has neither line: it starts
// shut down, and the paste may have left "no shutdown" out.
export function shutdownOf(d: Device, i: Interface): Value<boolean> | null {
	const found = flag(i.lines, 'shutdown');
	if (found) return found;
	return d.platform === 'nxos' && i.kind === 'svi' ? null : { value: false };
}
