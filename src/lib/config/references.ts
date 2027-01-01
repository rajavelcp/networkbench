// Finds the named objects a Cisco IOS-XE or NX-OS configuration defines (ACLs, prefix-lists,
// route-maps, class-maps, VRFs, VNIs...) and every line that refers to one, then reports the links
// that do not hold: a reference to something not defined, a name that differs only in case, a name
// that exists as another kind of object, objects nothing uses, and VXLAN EVPN mappings that do not
// line up.
//
// Only the commands listed here are read; every other line is left alone. What the router does
// with a missing object is not stated, because it differs by command and platform: the finding
// says that the object is missing, nothing more.
import { capital, listed } from '../format';
import { type ConfigLine, ancestor, parseTree, walk } from './tree';

import { type Platform, type PlatformChoice, detectPlatform } from '../platform';

export type { Platform };

export type Kind =
	| 'acl4'
	| 'acl6'
	| 'prefix4'
	| 'prefix6'
	| 'route-map'
	| 'as-path'
	| 'community-list'
	| 'object-group'
	| 'class-map'
	| 'policy-map'
	| 'vrf'
	| 'key-chain'
	| 'track'
	| 'ip-sla'
	| 'interface'
	| 'vlan'
	| 'vni'
	| 'ospf'
	| 'peer-group'
	| 'peer-template'
	| 'peer-session'
	| 'peer-policy'
	| 'aaa-group'
	| 'tacacs-server'
	| 'radius-server'
	| 'login-list'
	| 'ikev2-proposal'
	| 'ikev2-keyring'
	| 'ikev2-profile'
	| 'isakmp-profile'
	| 'crypto-keyring'
	| 'transform-set'
	| 'ipsec-profile'
	| 'crypto-map'
	| 'dynamic-map'
	| 'flow-record'
	| 'flow-exporter'
	| 'flow-monitor'
	| 'sampler'
	| 'time-range'
	| 'template';

export const KIND_NAMES: Record<Kind, string> = {
	acl4: 'IPv4 ACL',
	acl6: 'IPv6 ACL',
	prefix4: 'IPv4 prefix-list',
	prefix6: 'IPv6 prefix-list',
	'route-map': 'route-map',
	'as-path': 'AS-path list',
	'community-list': 'community list',
	'object-group': 'object-group',
	'class-map': 'class-map',
	'policy-map': 'policy-map',
	vrf: 'VRF',
	'key-chain': 'key chain',
	track: 'track object',
	'ip-sla': 'IP SLA operation',
	interface: 'interface',
	vlan: 'VLAN',
	vni: 'VNI',
	ospf: 'OSPF process',
	'peer-group': 'BGP peer-group',
	'peer-template': 'BGP peer template',
	'peer-session': 'BGP peer-session template',
	'peer-policy': 'BGP peer-policy template',
	'aaa-group': 'AAA server group',
	'tacacs-server': 'TACACS+ server',
	'radius-server': 'RADIUS server',
	'login-list': 'login method list',
	'ikev2-proposal': 'IKEv2 proposal',
	'ikev2-keyring': 'IKEv2 keyring',
	'ikev2-profile': 'IKEv2 profile',
	'isakmp-profile': 'ISAKMP profile',
	'crypto-keyring': 'crypto keyring',
	'transform-set': 'IPsec transform set',
	'ipsec-profile': 'IPsec profile',
	'crypto-map': 'crypto map',
	'dynamic-map': 'dynamic crypto map',
	'flow-record': 'flow record',
	'flow-exporter': 'flow exporter',
	'flow-monitor': 'flow monitor',
	sampler: 'flow sampler',
	'time-range': 'time range',
	template: 'interface template',
};

// Kinds whose definitions are reported when nothing uses them. Interfaces, VLANs and OSPF
// processes are left out: they are in use without any line naming them. So are AAA servers ("group
// radius" means all of them), IKE profiles and keyrings (a peer's identity picks one) and interface
// templates (a RADIUS server can send one).
export const REPORT_UNUSED = new Set<Kind>(['acl4', 'acl6', 'prefix4', 'prefix6', 'route-map', 'as-path', 'community-list', 'object-group', 'class-map', 'policy-map', 'vrf', 'key-chain', 'track', 'ip-sla', 'peer-group', 'peer-template', 'peer-session', 'peer-policy', 'aaa-group', 'login-list', 'ikev2-proposal', 'transform-set', 'ipsec-profile', 'crypto-map', 'dynamic-map', 'flow-record', 'flow-exporter', 'flow-monitor', 'sampler', 'time-range']);

// Kinds whose names Cisco's documents call case-sensitive; for the others the finding only asks to
// check the capitals.
const CASE_CHECKED = new Set<Kind>(['acl4', 'acl6', 'prefix4', 'prefix6', 'route-map', 'as-path', 'community-list', 'object-group', 'class-map', 'policy-map', 'vrf', 'key-chain', 'track', 'ip-sla', 'peer-group', 'peer-template', 'peer-session', 'peer-policy']);

// Names that may be used for another kind of list by mistake.
const LIST_KINDS: Kind[] = ['acl4', 'acl6', 'prefix4', 'prefix6', 'as-path', 'community-list'];

export interface Definition {
	kind: Kind;
	name: string;
	line: number;
	text: string;
	// For a VNI: the VLAN it is mapped to.
	vlan?: string;
	// The name as written, when the key differs from it (interfaces: GigabitEthernet0/0/0).
	display?: string;
}

export interface Reference {
	// Any one of these kinds satisfies the reference (IOS class-maps take IPv4 or IPv6 ACLs).
	kinds: Kind[];
	name: string;
	line: number;
	text: string;
	// A missing object here is a warning, not a fault (a VLAN allowed on a trunk but not created).
	soft?: boolean;
	// The line creates the object when it is missing (channel-group creates its port-channel).
	creates?: boolean;
	// For a VRF's L3 VNI: the VRF.
	vrf?: string;
	// The name as written, when it differs from the key.
	display?: string;
	// "vni 50001 l3" in a VRF: the L3 VNI that needs no VLAN.
	noVlan?: boolean;
	// The line lists VNIs in a range or list, and this is one of them.
	inRange?: boolean;
}

export interface Use {
	line: number;
	text: string;
	// The object whose definition holds the line (a prefix-list used inside route-map X), as a key.
	owner?: string;
}

export interface ConfigObject extends Definition {
	// Every line that defines it: each sequence of a route-map, each line of a prefix-list.
	lines: number[];
	uses: Use[];
}

export type FindingKind = 'missing' | 'case' | 'wrong-kind' | 'unused' | 'possibly-used' | 'vxlan';

export interface AuditFinding {
	level: 'bad' | 'warning' | 'note';
	type: FindingKind;
	kind: Kind;
	name: string;
	line: number;
	text: string;
	message: string;
}

export interface Audit {
	platform: Platform;
	objects: ConfigObject[];
	findings: AuditFinding[];
	lines: number;
}

// --- Names

// Interface names are not case-sensitive and may be abbreviated: Lo0, loopback0 and Loopback0 are
// the same interface.
const INTERFACE_ABBREVIATIONS: Record<string, string> = {
	lo: 'loopback',
	po: 'port-channel',
	vl: 'vlan',
	gi: 'gigabitethernet',
	te: 'tengigabitethernet',
	tw: 'twogigabitethernet',
	twe: 'twentyfivegige',
	fo: 'fortygigabitethernet',
	hu: 'hundredgige',
	fa: 'fastethernet',
	tu: 'tunnel',
	e: 'ethernet',
	eth: 'ethernet',
};

export function interfaceName(text: string): string {
	const lower = text.toLowerCase().replace(/\s+/g, '');
	const m = /^([a-z-]+)(.*)$/.exec(lower);
	if (!m) return lower;
	return `${INTERFACE_ABBREVIATIONS[m[1]] ?? m[1]}${m[2]}`;
}

// "1,10-12,30" as VLAN numbers, or null when it is not a list of numbers.
export function vlanList(text: string): string[] | null {
	const out: string[] = [];
	for (const part of text.split(',')) {
		const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
		if (!m) return null;
		const [lo, hi] = [Number(m[1]), Number(m[2] ?? m[1])];
		if (hi < lo || hi > 4094) return null;
		for (let v = lo; v <= hi; v++) out.push(String(v));
	}
	return out;
}

// The interface named at words[i], written as one word or two ("Ethernet1/1", "serial 0"); undefined
// when it has no number, as every interface name does.
function interfaceAt(words: string[], i: number): string | undefined {
	const [name, next] = [words[i], words[i + 1]];
	if (!name || /^\d/.test(name)) return undefined;
	if (/\d/.test(name)) return name;
	return next && /^\d/.test(next) && /^[a-z-]+$/i.test(name) ? `${name}${next}` : undefined;
}

// "2001001,2001007-2001010" as pairs of first and last, or null when it is not a list of numbers.
function vniRanges(text: string): [number, number][] | null {
	const parts = text.split(',').map((part) => /^(\d+)(?:-(\d+))?$/.exec(part));
	return parts.every((m) => m !== null) ? parts.map((m) => [Number(m[1]), Number(m[2] ?? m[1])]) : null;
}

const isAddress = (s: string | undefined) => !!s && (/^\d+\.\d+\.\d+\.\d+$/.test(s) || s.includes(':'));

// --- Reading

interface Scan {
	defs: Definition[];
	refs: Reference[];
}

function scanLine(node: ConfigLine, out: Scan) {
	const { words, lower, line, text } = node;
	const top = !node.parent;
	const def = (kind: Kind, name: string | undefined, extra: Partial<Definition> = {}) => {
		if (name) out.defs.push({ kind, name, line, text, ...extra });
	};
	const ref = (kinds: Kind | Kind[], name: string | undefined, extra: Partial<Reference> = {}) => {
		if (name) out.refs.push({ kinds: Array.isArray(kinds) ? kinds : [kinds], name, line, text, ...extra });
	};
	const after = (word: string, from = 0) => {
		const i = lower.indexOf(word, from);
		return i < 0 ? undefined : words[i + 1];
	};
	const refInterface = (name: string | undefined) => {
		if (name) ref('interface', interfaceName(name), { display: name });
	};
	// Free text, whose words name nothing.
	if (lower[0] === 'description' || lower[0] === 'remark' || (lower[0] === 'name' && node.parent?.lower[0] === 'vlan')) return;
	const v6 = lower[0] === 'ipv6' || !!ancestor(node, 'address-family', 'ipv6');

	// Definitions at the top level.
	if (top) {
		if (lower[0] === 'ip' && lower[1] === 'access-list') {
			if ((lower[2] === 'standard' || lower[2] === 'extended') && words.length === 4) return def('acl4', words[3]);
			if (words.length === 3) return def('acl4', words[2]);
			return;
		}
		if (lower[0] === 'access-list' && /^\d+$/.test(words[1] ?? '')) {
			for (const g of ['object-group', 'addrgroup', 'portgroup']) for (let i = lower.indexOf(g); i >= 0; i = lower.indexOf(g, i + 1)) ref('object-group', words[i + 1]);
			if (lower[2] !== 'remark') ref('time-range', after('time-range'));
			return def('acl4', words[1]);
		}
		if (lower[0] === 'ipv6' && lower[1] === 'access-list' && words.length === 3) return def('acl6', words[2]);
		if ((lower[0] === 'ip' || lower[0] === 'ipv6') && lower[1] === 'prefix-list' && words.length >= 4) return def(lower[0] === 'ip' ? 'prefix4' : 'prefix6', words[2]);
		if (lower[0] === 'route-map' && words.length >= 2) return def('route-map', words[1]);
		if (lower[0] === 'ip' && lower[1] === 'as-path' && lower[2] === 'access-list') return def('as-path', words[3]);
		if (lower[0] === 'ip' && lower[1] === 'community-list') return def('community-list', lower[2] === 'standard' || lower[2] === 'expanded' ? words[3] : words[2]);
		if (lower[0] === 'object-group' && words.length >= 3) return def('object-group', words.at(-1));
		if (lower[0] === 'class-map' && words.length >= 2) return def('class-map', words.at(-1));
		if (lower[0] === 'policy-map' && words.length >= 2) return def('policy-map', words.at(-1));
		if ((lower[0] === 'vrf' && (lower[1] === 'definition' || lower[1] === 'context')) || (lower[0] === 'ip' && lower[1] === 'vrf' && words.length === 3)) return def('vrf', words[2]);
		if (lower[0] === 'key' && lower[1] === 'chain') return def('key-chain', words[2]);
		if (lower[0] === 'track' && /^\d+$/.test(words[1] ?? '')) {
			if (lower[2] === 'ip' && lower[3] === 'sla') ref('ip-sla', words[4]);
			if (lower[2] === 'interface') refInterface(interfaceAt(words, 3));
			return def('track', words[1]);
		}
		if (lower[0] === 'ip' && lower[1] === 'sla' && /^\d+$/.test(words[2] ?? '') && words.length === 3) return def('ip-sla', words[2]);
		if (lower[0] === 'ip' && lower[1] === 'sla' && lower[2] === 'schedule') return ref('ip-sla', words[3]);
		if (lower[0] === 'interface' && words.length >= 2) {
			// "interface Serial0/1.20 point-to-point", "interface Virtual-Template1 type tunnel": the words
			// after the name are not part of it.
			const display = interfaceAt(words, 1) ?? words.slice(1).join('');
			const name = interfaceName(display);
			def('interface', name, { display });
			const svi = /^vlan(\d+)$/.exec(name);
			if (svi) ref('vlan', svi[1], { soft: true });
			return;
		}
		if (lower[0] === 'vlan' && words.length === 2) {
			for (const v of vlanList(words[1]) ?? []) def('vlan', v);
			return;
		}
		if (lower[0] === 'router' && lower[1] === 'ospf' && words[2]) {
			ref('vrf', after('vrf'));
			return def('ospf', words[2]);
		}
		if (lower[0] === 'time-range' && words.length === 2) return def('time-range', words[1]);
		if (lower[0] === 'template' && words.length === 2) return def('template', words[1]);
		if (lower[0] === 'sampler' && words.length === 2) return def('sampler', words[1]);
		if (lower[0] === 'flow' && words.length === 3 && ['record', 'exporter', 'monitor'].includes(lower[1])) return def(`flow-${lower[1]}` as Kind, words[2]);
		if ((lower[0] === 'tacacs' || lower[0] === 'radius') && lower[1] === 'server' && words.length === 3) return def(`${lower[0]}-server` as Kind, words[2]);
		if (lower[0] === 'aaa') {
			if (lower[1] === 'group' && lower[2] === 'server') return def('aaa-group', words[4]);
			if (lower[1] === 'authentication' && lower[2] === 'login' && words.length > 4 && lower[3] !== 'default') def('login-list', words[3]);
			return serverGroups();
		}
		if (lower[0] === 'crypto') return cryptoLine();
	}

	// The server groups a method list names; "group radius" and the like are built in.
	function serverGroups() {
		for (let i = lower.indexOf('group'); i >= 0; i = lower.indexOf('group', i + 1)) if (!['radius', 'tacacs+', 'ldap'].includes(lower[i + 1])) ref('aaa-group', words[i + 1]);
	}

	// A crypto line at the top level.
	function cryptoLine() {
		const [, a, b] = lower;
		if (a === 'ikev2' && ['proposal', 'keyring', 'profile'].includes(b) && words.length === 4) return def(`ikev2-${b}` as Kind, words[3]);
		if (a === 'isakmp' && b === 'profile') return def('isakmp-profile', words[3]);
		if (a === 'keyring') {
			ref('vrf', after('vrf', 3));
			return def('crypto-keyring', words[2]);
		}
		if (a === 'ipsec' && b === 'transform-set') return def('transform-set', words[3]);
		if (a === 'ipsec' && b === 'profile') return def('ipsec-profile', words[3]);
		if (a === 'dynamic-map') return def('dynamic-map', words[2]);
		// "crypto map NAME 10 ipsec-isakmp"; "crypto map NAME local-address Lo0" only sets an option.
		if (a === 'map' && lower[3] === 'local-address') return refInterface(interfaceAt(words, 4));
		if (a === 'map' && /^\d+$/.test(words[3] ?? '')) {
			ref('dynamic-map', after('dynamic'));
			return def('crypto-map', words[2]);
		}
	}

	// Lines inside a definition.
	const parent = node.parent;
	const p0 = parent?.lower[0];
	if (parent && p0 === 'vlan' && lower[0] === 'vn-segment') {
		for (const v of vlanList(parent.words[1]) ?? []) def('vni', words[1], { vlan: v });
		return;
	}
	if (parent && p0 === 'vrf' && parent.lower[1] === 'context' && lower[0] === 'vni') return ref('vni', words[1], { vrf: parent.words[2], noVlan: lower[2] === 'l3' });
	if (parent && p0 === 'interface' && parent.lower[1]?.startsWith('nve') && lower[0] === 'member' && lower[1] === 'vni') return ref('vni', words[2]);
	if (ancestor(node, 'evpn') && lower[0] === 'vni' && lower[2] === 'l2') return ref('vni', words[1]);
	if (parent && p0 === 'object-group' && lower[0] === 'group-object') return ref('object-group', words[1]);
	if (parent && p0 === 'track' && lower[0] === 'object') return ref('track', words[1]);
	if (parent && (p0 === 'ip' || p0 === 'ipv6') && parent.lower[1] === 'access-list') {
		for (const g of ['object-group', 'addrgroup', 'portgroup']) for (let i = lower.indexOf(g); i >= 0; i = lower.indexOf(g, i + 1)) ref('object-group', words[i + 1]);
		if (!lower.includes('remark')) ref('time-range', after('time-range'));
		return;
	}
	if (parent && p0 === 'aaa') {
		if (parent.lower[1] === 'group' && lower[0] === 'server' && lower[1] === 'name') return ref(parent.lower[3] === 'radius' ? 'radius-server' : 'tacacs-server', words[2]);
		if (parent.lower[1] === 'accounting') return serverGroups();
	}
	if (parent && p0 === 'flow' && parent.lower[1] === 'monitor') {
		if (lower[0] === 'exporter') return ref('flow-exporter', words[1]);
		// Longer forms, and names such as netflow-original, are records the device comes with.
		if (lower[0] === 'record' && words.length === 2 && !/^(netflow|default)/.test(lower[1])) return ref('flow-record', words[1]);
	}
	if (parent && p0 === 'crypto') {
		const [, a, b] = parent.lower;
		const entry = a === 'map' || a === 'dynamic-map';
		if (a === 'ikev2' && b === 'policy' && lower[0] === 'proposal') return ref('ikev2-proposal', words[1]);
		if (a === 'ikev2' && b === 'profile' && lower[0] === 'keyring') return lower[1] === 'aaa' ? undefined : ref('ikev2-keyring', lower[1] === 'local' ? words[2] : words[1]);
		if (a === 'isakmp' && b === 'profile' && lower[0] === 'keyring') return ref('crypto-keyring', words[1]);
		if (a === 'ikev2' && b === 'authorization') {
			const v6Route = lower[3] === 'ipv6';
			if (lower.slice(0, 3).join(' ') === 'route set access-list') return ref(v6Route ? 'acl6' : 'acl4', words[v6Route ? 4 : 3]);
			if (lower[0] === 'ipv6' && lower[1] === 'subnet-acl') return ref('acl6', words[2]);
		}
		if (lower[0] === 'match' && lower[1] === 'fvrf' && lower[2] !== 'any') return ref('vrf', words[2]);
		if (entry && lower[0] === 'match' && lower[1] === 'address' && words.length === 3) return ref(parent.lower[2] === 'ipv6' ? 'acl6' : 'acl4', words[2]);
		if (lower[0] === 'set' && (entry || (a === 'ipsec' && b === 'profile'))) {
			if (lower[1] === 'transform-set') return words.slice(2).forEach((n) => ref('transform-set', n));
			if (lower[1] === 'ikev2-profile') return ref('ikev2-profile', words[2]);
			if (lower[1] === 'isakmp-profile') return ref('isakmp-profile', words[2]);
		}
	}
	if (p0 === 'line' && lower[0] === 'login' && lower[1] === 'authentication') return ref('login-list', words[2]);
	if (lower[0] === 'ip' && lower[1] === 'http' && lower.includes('login-authentication')) return ref('login-list', after('login-authentication'));
	if (parent && p0 === 'policy-map' && lower[0] === 'class') {
		// "class NAME", "class type inspect http NAME", and options after the name.
		const option = lower.findIndex((w, i) => i > 1 && ['fragment', 'service-fragment', 'insert-before'].includes(w));
		const name = words.at(option < 0 ? -1 : option - 1);
		if (name && name.toLowerCase() !== 'class-default') ref('class-map', name);
		return;
	}
	if (parent && p0 === 'class' && ancestor(node, 'policy-map') && lower[0] === 'service-policy') return ref('policy-map', words.at(-1));
	// The class-maps of a color-aware policer.
	if (ancestor(node, 'policy-map') && (lower.includes('conform-color') || lower.includes('exceed-color'))) {
		ref('class-map', after('conform-color'));
		return ref('class-map', after('exceed-color'));
	}
	if (parent && p0 === 'class-map' && lower[0] === 'match') {
		const at = lower[1] === 'not' ? 2 : 1;
		if (lower[at] === 'access-group') return lower[at + 1] === 'name' ? ref(['acl4', 'acl6'], words[at + 2]) : ref('acl4', words[at + 1]);
		// Cisco's guides write it both ways.
		if (lower[at] === 'class-map' || lower[at] === 'class') return ref('class-map', words[at + 1]);
	}

	// route-map match and set lines.
	if (parent && p0 === 'route-map' && (lower[0] === 'match' || lower[0] === 'set')) {
		const rest = (from: number) => words.slice(from).filter((w) => w.toLowerCase() !== 'exact-match');
		const interfaces = (from: number) => words.forEach((_, i) => i >= from && refInterface(interfaceAt(words, i)));
		const head = lower.slice(1, 4).join(' ');
		if (lower[0] === 'match') {
			for (const [prefix, kind] of [
				['ip address prefix-list', 'prefix4'],
				['ipv6 address prefix-list', 'prefix6'],
				['ip next-hop prefix-list', 'prefix4'],
				['ipv6 next-hop prefix-list', 'prefix6'],
				['ip route-source prefix-list', 'prefix4'],
				['ipv6 route-source prefix-list', 'prefix6'],
			] as const) {
				if (head === prefix) return rest(4).forEach((n) => ref(kind, n));
			}
			if (lower[1] === 'ip' && (lower[2] === 'address' || lower[2] === 'next-hop')) return rest(3).forEach((n) => ref('acl4', n));
			if (lower[1] === 'ipv6' && (lower[2] === 'address' || lower[2] === 'next-hop')) return rest(3).forEach((n) => ref('acl6', n));
			if (lower[1] === 'as-path') return rest(2).forEach((n) => ref('as-path', n));
			if (lower[1] === 'community') return rest(2).filter((n, i) => !(i > 0 && n.toLowerCase() === 'exact')).forEach((n) => ref('community-list', n));
			if (lower[1] === 'interface') return interfaces(2);
			if (lower[1] === 'track') return ref('track', words[2]);
			return;
		}
		if (lower[1] === 'comm-list') return ref('community-list', words[2]);
		if (lower[1] === 'interface') return interfaces(2);
		// "set vrf NAME", "set ip vrf NAME next-hop verify-availability ADDRESS 1 track 1".
		if (['vrf', 'ip', 'ipv6'].includes(lower[1])) {
			ref('vrf', after('vrf'));
			if (lower.includes('verify-availability')) ref('track', after('track'));
		}
		return;
	}

	// Interface lines.
	if (['ip', 'ipv6', 'datalink'].includes(lower[0]) && lower[1] === 'flow' && lower[2] === 'monitor') {
		ref('sampler', after('sampler'));
		return ref('flow-monitor', words[3]);
	}
	if (p0 === 'interface' && lower[0] === 'crypto' && lower[1] === 'map') return ref('crypto-map', words[2]);
	if (p0 === 'interface' && lower[0] === 'source' && lower[1] === 'template') return ref('template', words[2]);
	if (lower[0] === 'tunnel' && lower[1] === 'protection' && lower[2] === 'ipsec' && lower[3] === 'profile') return ref('ipsec-profile', words[4]);
	if (lower[0] === 'tunnel' && lower[1] === 'protection' && lower[2] === 'ipsec' && lower[3] === 'policy') return ref(lower[4] === 'ipv6' ? 'acl6' : 'acl4', words[5]);
	if (lower[0] === 'tunnel' && lower[1] === 'source' && lower[2] !== 'dynamic' && !isAddress(words[2])) {
		const name = words.slice(2).join('');
		return ref('interface', interfaceName(name), { display: name });
	}
	if (lower[0] === 'ip' && (lower[1] === 'access-group' || (lower[1] === 'port' && lower[2] === 'access-group'))) return ref('acl4', after('access-group'));
	if (lower[0] === 'ipv6' && (lower[1] === 'traffic-filter' || (lower[1] === 'port' && lower[2] === 'traffic-filter'))) return ref('acl6', after('traffic-filter'));
	if ((lower[0] === 'access-class' || (lower[0] === 'ip' && lower[1] === 'access-class')) && words.length >= 2) return ref('acl4', after('access-class'));
	if (lower[0] === 'ipv6' && lower[1] === 'access-class') return ref('acl6', words[2]);
	if (lower[0] === 'service-policy') return ref('policy-map', words.at(-1));
	if (lower[0] === 'snmp-server' && lower[1] === 'community') {
		for (const [key, kind] of [['use-acl', 'acl4'], ['use-ipv4acl', 'acl4'], ['use-ipv6acl', 'acl6'], ['ipv6', 'acl6']] as const) if (lower.includes(key)) ref(kind, after(key));
		const mode = lower.findIndex((w) => w === 'ro' || w === 'rw');
		if (mode > 0 && words[mode + 1] && lower[mode + 1] !== 'ipv6') ref('acl4', words[mode + 1]);
		return;
	}
	if (lower[0] === 'ntp' && lower[1] === 'access-group') return ref(lower[2] === 'ipv6' ? 'acl6' : 'acl4', words.at(-1));
	if (lower[0] === 'ip' && lower[1] === 'nat' && lower.includes('list')) ref('acl4', after('list'));
	if (lower[0] === 'channel-group' && /^\d+$/.test(words[1] ?? '')) return ref('interface', `port-channel${words[1]}`, { creates: true });
	if (lower[0] === 'switchport') {
		const vlans = (list: string | undefined) => vlanList(list ?? '')?.forEach((v) => ref('vlan', v, { soft: true }));
		if (lower[1] === 'access' || lower[1] === 'voice') return vlans(after('vlan'));
		if (lower[1] === 'trunk' && lower[2] === 'native') return vlans(after('vlan'));
		if (lower[1] === 'trunk' && lower[2] === 'allowed') return vlans(lower[4] === 'add' ? words[5] : words[4]);
		return;
	}
	if (lower[0] === 'ip' && lower[1] === 'router' && lower[2] === 'ospf') ref('ospf', words[3]);
	else if (lower[0] === 'ip' && lower[1] === 'ospf' && /^\d+$/.test(words[2] ?? '') && lower[3] === 'area') ref('ospf', words[2]);

	// BGP neighbors and templates.
	if (ancestor(node, 'router', 'bgp') || (lower[0] === 'router' && lower[1] === 'bgp')) {
		if (lower[0] === 'neighbor' && words.length === 3 && lower[2] === 'peer-group' && !isAddress(words[1])) return def('peer-group', words[1]);
		if (lower[0] === 'neighbor' && lower[2] === 'peer-group' && words[3]) ref('peer-group', words[3]);
		if (lower[0] === 'template' && lower[1] === 'peer') return def('peer-template', words[2]);
		if (lower[0] === 'template' && lower[1] === 'peer-session') return def('peer-session', words[2]);
		if (lower[0] === 'template' && lower[1] === 'peer-policy') return def('peer-policy', words[2]);
		if (lower[0] === 'bgp' && lower[1] === 'listen') return ref('peer-group', after('peer-group'));
		// "inherit peer-session NAME", or "neighbor ADDRESS inherit peer-session NAME" on IOS-XE.
		const inherit = lower[0] === 'neighbor' ? 2 : 0;
		if (lower[inherit] === 'inherit') {
			const kind = ({ peer: 'peer-template', 'peer-session': 'peer-session', 'peer-policy': 'peer-policy' } as const)[lower[inherit + 1]];
			if (kind) return ref(kind, words[inherit + 2]);
		}
	}

	// Anywhere else: references by keyword.
	const leak = lower[0] === 'import' || lower[0] === 'export';
	for (let i = 0; i < lower.length - 1; i++) {
		const w = lower[i];
		const next = words[i + 1];
		// "neighbor ADDRESS description ...": the rest is free text.
		if (w === 'description') return;
		if (w === 'route-map') {
			// "bgp route-map priority" is an option, not a name.
			if (lower[0] !== 'bgp' || next.toLowerCase() !== 'priority') ref('route-map', next);
		} else if (['advertise-map', 'exist-map', 'non-exist-map', 'suppress-map', 'unsuppress-map', 'inject-map', 'attribute-map', 'table-map'].includes(w)) {
			// At the top level, "table-map NAME" defines a QoS table map.
			if (!top) ref('route-map', next);
		} else if (w === 'map' && leak) ref('route-map', next);
		else if (w === 'prefix-list') ref(v6 ? 'prefix6' : 'prefix4', next);
		else if ((w === 'prefix' || w === 'gateway') && lower.slice(0, i).includes('distribute-list')) ref(v6 ? 'prefix6' : 'prefix4', next);
		else if (w === 'filter-list') {
			// "area 1 filter-list route-map NAME in" on NX-OS: the next word is read on its own.
			if (next.toLowerCase() === 'route-map') continue;
			if (next.toLowerCase() === 'prefix') ref(v6 ? 'prefix6' : 'prefix4', words[i + 2]);
			else ref('as-path', next);
			i++;
		} else if (w === 'distribute-list' && !['prefix', 'prefix-list', 'route-map', 'gateway', 'eigrp'].includes(next.toLowerCase())) ref(v6 ? 'acl6' : 'acl4', next);
		else if (w === 'service-policy') return ref('policy-map', words.at(-1));
		else if (w === 'use-vrf') ref('vrf', next);
		else if (w === 'vrf' && lower[i - 1] !== 'limit-resource') {
			const n = next.toLowerCase();
			// Words that stand for the global table, or for every VRF, on these lines.
			const keyword = (n === 'global' && ['redistribute', 'route-replicate'].includes(lower[0])) || (leak && ['map', 'advertise-vpn', 'allow-vpn'].includes(n));
			if (keyword) continue;
			if (n === 'forwarding' || n === 'member' || n === 'receive') ref('vrf', words[i + 2]);
			else if (!['definition', 'context', 'select', 'auto', 'upgrade-cli', 'mgmt', 'all'].includes(n)) ref('vrf', next);
			i++;
		} else if (w === 'source-interface' || w === 'update-source' || w === 'unnumbered') {
			refInterface(interfaceAt(words, ['traps', 'informs'].includes(next.toLowerCase()) ? i + 2 : i + 1));
		} else if (w === 'interface' && i > 0 && lower[0] !== 'match') refInterface(interfaceAt(words, i + 1));
		else if (w === 'key-chain') ref('key-chain', lower[i + 1] === 'eigrp' ? words[i + 3] : next);
		else if ((w === 'track' && (i > 0 || !top)) || w === 'object-track' || w === 'track-object') {
			if (/^\d+$/.test(next)) ref('track', next);
		}
	}
}

// Every place a line defines or uses a named object, for the config sanitizer, which gives each name
// another one. Numbered objects, interfaces and VLANs have no name to hide.
export function namesIn(tree: ConfigLine[]): { kind: Kind; name: string; line: number }[] {
	const scan: Scan = { defs: [], refs: [] };
	for (const node of walk(tree)) scanLine(node, scan);
	return [...scan.defs, ...scan.refs.map((r) => ({ kind: r.kinds[0], name: r.name, line: r.line }))]
		.filter(({ kind, name }) => !['interface', 'vlan', 'vni', 'track', 'ip-sla'].includes(kind) && !/^\d+$/.test(name))
		.map(({ kind, name, line }) => ({ kind, name, line }));
}

// --- Checking

// Catalyst switches come with interface templates that the running configuration does not show, such
// as IP_PHONE_INTERFACE_TEMPLATE.
const BUILTIN_TEMPLATE = /_INTERFACE_TEMPLATE$/;

export const keyOf = (kind: Kind, name: string) => `${kind}\u0000${name}`;

// The line numbers of these lines and everything indented under them.
export function blockLines(tree: ConfigLine[], lines: Iterable<number>): Set<number> {
	const want = new Set(lines);
	const out = new Set<number>();
	const add = (n: ConfigLine) => {
		out.add(n.line);
		n.children.forEach(add);
	};
	for (const n of walk(tree)) if (want.has(n.line)) add(n);
	return out;
}

// Words before a number that make it a reference to a numbered object of each kind: "track 10",
// "access-group 10", "ip sla schedule 5". A bare number elsewhere ("seq 10") is not one.
const ACL_WORDS = ['access-list', 'access-group', 'access-class', 'list', 'acl', 'use-acl', 'use-ipv4acl', 'use-ipv6acl', 'ro', 'rw', 'peer', 'serve', 'serve-only', 'query-only', 'address', 'distribute-list', 'ipv4', 'ipv6'];
const NUMBER_CONTEXT: Partial<Record<Kind, Set<string>>> = {
	acl4: new Set(ACL_WORDS),
	acl6: new Set(ACL_WORDS),
	track: new Set(['track', 'object', 'object-track', 'track-object']),
	'ip-sla': new Set(['sla', 'schedule']),
	'as-path': new Set(['filter-list', 'as-path']),
	'community-list': new Set(['community', 'community-list']),
};
const ANY_NUMBER_CONTEXT = new Set(Object.values(NUMBER_CONTEXT).flatMap((s) => [...s!]));

// The first line outside `skip` that names this object: the name as a whole word, or a number
// after one of the words above. It may be a use the tool does not read.
export function mentions(tree: ConfigLine[], name: string, skip: Set<number>, kind?: Kind): ConfigLine | null {
	const numeric = /^\d+$/.test(name);
	const context = (kind && NUMBER_CONTEXT[kind]) ?? ANY_NUMBER_CONTEXT;
	for (const n of walk(tree)) {
		if (skip.has(n.line)) continue;
		for (let i = 0; i < n.words.length; i++) {
			if (n.words[i].replace(/^["']|["']$/g, '') !== name) continue;
			if (!numeric || (i > 0 && context.has(n.lower[i - 1]))) return n;
		}
	}
	return null;
}

export function audit(text: string, platformChoice: PlatformChoice = 'auto'): Audit {
	const platform = platformChoice === 'auto' ? detectPlatform(text) : platformChoice;
	const tree = parseTree(text);
	const scan: Scan = { defs: [], refs: [] };
	const refNodes = new Map<Reference, ConfigLine>();
	let lines = 0;
	for (const node of walk(tree)) {
		lines++;
		const r0 = scan.refs.length;
		scanLine(node, scan);
		for (const r of scan.refs.slice(r0)) refNodes.set(r, node);
	}

	// Things that exist without a line defining them.
	const builtin = new Set<string>([keyOf('vlan', '1'), keyOf('interface', 'null0')]);
	for (const kind of ['login-list', 'ikev2-proposal', 'ikev2-profile', 'transform-set', 'ipsec-profile'] as const) builtin.add(keyOf(kind, 'default'));
	if (platform === 'nxos') {
		for (const v of ['default', 'management']) builtin.add(keyOf('vrf', v));
		// "aaa authentication login console" is the console's own list there; on IOS-XE it is a name.
		builtin.add(keyOf('login-list', 'console'));
	}

	const objects = new Map<string, ConfigObject>();
	const vniDefs = new Map<string, Definition[]>();
	for (const d of scan.defs) {
		if (d.kind === 'vni') {
			vniDefs.set(d.name, [...(vniDefs.get(d.name) ?? []), d]);
			continue;
		}
		const key = keyOf(d.kind, d.name);
		const existing = objects.get(key);
		if (existing) existing.lines.push(d.line);
		else objects.set(key, { ...d, lines: [d.line], uses: [] });
	}

	// Which objects each line defines, to find the object a reference sits in.
	const definedAt = new Map<number, string[]>();
	for (const [key, o] of objects) for (const l of o.lines) definedAt.set(l, [...(definedAt.get(l) ?? []), key]);
	const ownerOf = (r: Reference, target?: string) => {
		for (let n: ConfigLine | null = refNodes.get(r) ?? null; n; n = n.parent) {
			const key = definedAt.get(n.line)?.find((k) => k !== target);
			if (key) return key;
		}
		return undefined;
	};
	const use = (o: ConfigObject, r: Reference) => o.uses.push({ line: r.line, text: r.text, owner: ownerOf(r, keyOf(o.kind, o.name)) });

	const findings: AuditFinding[] = [];
	const byLowerName = new Map<string, ConfigObject[]>();
	for (const o of objects.values()) {
		const k = `${o.kind}\u0000${o.name.toLowerCase()}`;
		byLowerName.set(k, [...(byLowerName.get(k) ?? []), o]);
	}

	const vniRefs: Reference[] = [];
	const vniNames = new Set([...vniDefs.keys(), ...scan.refs.filter((r) => r.kinds[0] === 'vni').map((r) => r.name)]);
	for (const r of scan.refs) {
		if (r.kinds[0] === 'vni') {
			// A range or list of VNIs is a reference to each VNI in it that the configuration names.
			const ranges = /[-,]/.test(r.name) ? vniRanges(r.name) : null;
			if (!ranges) {
				vniRefs.push(r);
				continue;
			}
			const named = [...vniNames].filter((n) => /^\d+$/.test(n) && ranges.some(([lo, hi]) => Number(n) >= lo && Number(n) <= hi));
			vniRefs.push(...named.map((name) => ({ ...r, name, inRange: true })));
			const vrfs = scan.refs.filter((x) => x.noVlan && named.includes(x.name));
			if (!named.some((n) => vniDefs.has(n)) && !vrfs.length)
				findings.push({ level: 'warning', type: 'vxlan', kind: 'vni', name: r.name, line: r.line, text: r.text, message: `No VLAN is mapped to any of the VNIs ${r.name} with vn-segment.` });
			continue;
		}
		const found = r.kinds.map((k) => objects.get(keyOf(k, r.name))).find(Boolean);
		if (found) {
			use(found, r);
			continue;
		}
		if (r.creates || (r.kinds[0] === 'template' && BUILTIN_TEMPLATE.test(r.name)) || r.kinds.some((k) => builtin.has(keyOf(k, r.name)))) continue;
		const what = r.kinds.map((k) => KIND_NAMES[k]).join(' or ');
		const near = r.kinds.flatMap((k) => byLowerName.get(`${k}\u0000${r.name.toLowerCase()}`) ?? []);
		if (near.length) {
			use(near[0], r);
			findings.push({ level: 'bad', type: 'case', kind: r.kinds[0], name: r.name, line: r.line, text: r.text, message: `${capital(what)} ${r.name} is not defined, but ${near[0].name} is (line ${near[0].line}). ${CASE_CHECKED.has(near[0].kind) ? 'Names are case-sensitive.' : 'Check the capitals.'}` });
			continue;
		}
		const other = r.kinds.every((k) => LIST_KINDS.includes(k)) ? LIST_KINDS.filter((k) => !r.kinds.includes(k)).map((k) => objects.get(keyOf(k, r.name))).find(Boolean) : undefined;
		if (other) {
			use(other, r);
			findings.push({ level: 'bad', type: 'wrong-kind', kind: r.kinds[0], name: r.name, line: r.line, text: r.text, message: `This line needs ${article(what)} ${what}, but ${r.name} is ${article(KIND_NAMES[other.kind])} ${KIND_NAMES[other.kind]} (line ${other.line}).` });
			continue;
		}
		const shown = r.display ?? r.name;
		findings.push({ level: r.soft ? 'warning' : 'bad', type: 'missing', kind: r.kinds[0], name: shown, line: r.line, text: r.text, message: `${capital(what)} ${shown} is not defined in this configuration.` });
	}

	// VXLAN first: an L3 VNI in nve is what uses its VRF.
	findings.push(...vxlan(tree, vniDefs, vniRefs, objects));
	// Unused: unless the name appears on a line this tool does not read, which may use it.
	for (const o of objects.values()) {
		if (!REPORT_UNUSED.has(o.kind) || o.uses.length || builtin.has(keyOf(o.kind, o.name))) continue;
		const seen = mentions(tree, o.name, blockLines(tree, o.lines), o.kind);
		if (seen) {
			findings.push({ level: 'note', type: 'possibly-used', kind: o.kind, name: o.name, line: o.line, text: o.text, message: `No line this tool reads uses ${KIND_NAMES[o.kind]} ${o.name}, but its name appears on line ${seen.line} (${seen.text}), which may use it.` });
		} else {
			findings.push({ level: 'note', type: 'unused', kind: o.kind, name: o.name, line: o.line, text: o.text, message: `Nothing in this configuration uses ${KIND_NAMES[o.kind]} ${o.name}.` });
		}
	}

	findings.sort((a, b) => a.line - b.line);

	// VNIs are listed as objects too, with the lines that use them.
	const all = [...objects.values()];
	for (const [vni, defs] of vniDefs) {
		all.push({ ...defs[0], lines: defs.map((d) => d.line), uses: vniRefs.filter((r) => r.name === vni).map((r) => ({ line: r.line, text: r.text })) });
	}
	all.sort((a, b) => a.line - b.line);
	return { platform, objects: all, findings, lines };
}

// VXLAN EVPN on NX-OS: a VLAN maps to a VNI with vn-segment; a VRF names its L3 VNI with vni,
// which also needs a VLAN mapped to it unless the line ends in l3; nve1 lists each VNI as a member,
// the L3 VNIs with associate-vrf, one at a time or as a range; evpn lists the L2 VNIs. Of a range,
// only the VNIs named elsewhere are checked, as a range may leave room for VNIs to come.
function vxlan(tree: ConfigLine[], defs: Map<string, Definition[]>, refs: Reference[], objects: Map<string, ConfigObject>): AuditFinding[] {
	const out: AuditFinding[] = [];
	const add = (level: AuditFinding['level'], name: string, line: number, text: string, message: string) => out.push({ level, type: 'vxlan', kind: 'vni', name, line, text, message });
	const l3 = new Set(refs.filter((r) => /^vni\s/i.test(r.text) && !/\sl2$/i.test(r.text)).map((r) => r.name));
	const noVlan = new Set(refs.filter((r) => r.noVlan).map((r) => r.name));
	const inNve = new Set<string>();
	const inEvpn = new Set<string>();
	let hasEvpnVnis = false;

	for (const [vni, list] of defs) {
		if (list.length > 1) add('bad', vni, list[1].line, list[1].text, `VNI ${vni} is mapped to VLANs ${listed(list.map((d) => String(d.vlan)))}; a VNI maps to one VLAN.`);
	}
	for (const r of refs) {
		const vlan = defs.get(r.name)?.[0];
		const lower = r.text.toLowerCase();
		if (lower.startsWith('member vni')) {
			inNve.add(r.name);
			const associate = /\sassociate-vrf\b/.test(lower);
			if (!vlan && !r.inRange && !noVlan.has(r.name)) add('bad', r.name, r.line, r.text, `No VLAN is mapped to VNI ${r.name} with vn-segment.`);
			const owner = refs.find((x) => x.vrf && x.name === r.name)?.vrf;
			if (associate && owner) objects.get(keyOf('vrf', owner))?.uses.push({ line: r.line, text: r.text, owner: undefined });
			if (associate && !l3.has(r.name)) add('bad', r.name, r.line, r.text, `VNI ${r.name} is a member with associate-vrf, but no VRF uses it as its L3 VNI (vrf context … vni ${r.name}).`);
			if (!associate && l3.has(r.name)) add('bad', r.name, r.line, r.text, `VNI ${r.name} is a VRF's L3 VNI, so its nve member line needs associate-vrf.`);
		} else if (/\sl2$/.test(lower)) {
			inEvpn.add(r.name);
			hasEvpnVnis = true;
			if (!vlan) add('bad', r.name, r.line, r.text, `No VLAN is mapped to VNI ${r.name} with vn-segment.`);
			if (l3.has(r.name)) add('bad', r.name, r.line, r.text, `VNI ${r.name} is a VRF's L3 VNI, not an L2 VNI.`);
		} else if (!vlan && !r.noVlan) {
			add('bad', r.name, r.line, r.text, `The VRF's L3 VNI ${r.name} needs a VLAN mapped to it with vn-segment.`);
		}
	}
	const hasNve = [...walk(tree)].some((n) => !n.parent && /^interface\s+nve/i.test(n.text));
	for (const [vni, list] of defs) {
		const d = list[0];
		if (hasNve && !inNve.has(vni)) add('warning', vni, d.line, d.text, `VLAN ${d.vlan} maps to VNI ${vni}, but VNI ${vni} is not a member of the nve interface.`);
		if (hasEvpnVnis && !l3.has(vni) && !inEvpn.has(vni)) add('warning', vni, d.line, d.text, `VLAN ${d.vlan} maps to VNI ${vni}, but evpn has no "vni ${vni} l2" entry for it.`);
		if (l3.has(vni) && !objects.has(keyOf('interface', `vlan${d.vlan}`))) add('warning', vni, d.line, d.text, `VLAN ${d.vlan} carries the L3 VNI ${vni}, but there is no interface Vlan${d.vlan}.`);
	}
	return out;
}

const article = (s: string) => (/^(IP|AS|OSPF)/.test(s) || /^[aeiou]/.test(s) ? 'an' : 'a');

export { parseTree };
