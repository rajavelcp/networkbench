// Reads Cisco IOS-XE MQC and NX-OS "type qos" classification from pasted configuration:
// class-maps, policy-maps and the access lists they use. Queuing, network-qos, control-plane and
// inspect types are skipped and named, as they are not classification.
//
// Sources, and the readings taken from them:
//
//   IOS-XE: QoS Configuration Guide, Cisco IOS XE 17.x, "Applying QoS Features Using the MQC";
//   Cisco IOS Quality of Service Solutions Command Reference, "match access-group through mls ip
//   pbr"; QoS Configuration Guide, Cisco IOS XE 17 (Catalyst 9000); QoS Configuration Guide, IOS
//   XE Everest 16.6.x (Catalyst 9400).
//   - A class-map with neither match-any nor match-all is match-all ("the behavior of the
//     match-all keyword is used").
//   - "A packet can match only one traffic class within a traffic policy": classes are tried in
//     order, and packets that match none are in class-default.
//   - "match [ip] dscp": up to eight values on one line, any of which matches; with "ip", IPv4
//     packets only, without it IPv4 and IPv6. "match [ip] precedence" the same way, except that
//     no document says what precedence means for an IPv6 packet, so that is "cannot tell".
//   - "match not" makes its one criterion "an unsuccessful match criterion".
//   - "match class-map" nests one class in another. The MQC guide's and the Catalyst 9300 guide's
//     examples write it "match class NAME", read the same way.
//   - "match access-group {number | name NAME}". What a deny line means differs between the
//     documents: the Catalyst 9000 guide (17) says deny-based classification is not supported,
//     the Catalyst 9400 guide (16.6) that a matched deny skips to the next ACL. So an ACL with a
//     deny line is not modelled. Lines with "log" are not supported in match criteria.
//   - "match cos" takes 0 to 7. No document says what an untagged frame matches.
//
//   NX-OS: Cisco Nexus 9000 Series NX-OS Quality of Service Configuration Guide, Release 10.4(x),
//   "Configuring QoS Classification".
//   - "class-map [type qos] [match-any | match-all] class-name"; match-any is the default, and
//     "the match-all option in the class-map type qos match-all command is not supported. The
//     match criteria of this command becomes the same as in the class-map type qos match-any
//     command." So match-all is read as match-any, and the result says so.
//   - "The permit and deny ACL keywords are ignored in the matching": every line of an ACL is a
//     match, and an explicit deny-all makes the ACL match all traffic.
//   - "match [not] dscp", "match [not] precedence", "match [not] cos": comma lists, with ranges
//     shown for precedence and CoS ("match cos 4,5-6"). "match access-group name", and "match
//     access-list NAME" as the guide writes it for an ACL with a DSCP mask, name an ACL. No document shows a DSCP range, "match
//     class-map", "match any", or "not" on an access-group, so those are not modelled.
//
// The rule throughout, as in the ACL analyzer: never guess. A match line that is not understood,
// or whose meaning the documents do not give, is kept and "not modelled", with the reason; a
// packet then gets "cannot tell" from it, never a match or a miss made up for it.
import { type Acl, parseConfig } from '../acl/cisco';
import { DSCP, PRECEDENCE } from '../acl/names';
import { type ConfigLine, parseTree } from '../config/tree';
import { type Platform, type PlatformChoice, detectPlatform } from '../platform';
import { type PolicyAction, readAction } from './actions';

export type Criterion =
	| { kind: 'dscp'; values: number[]; ipv4Only: boolean }
	| { kind: 'precedence'; values: number[]; ipv4Only: boolean }
	| { kind: 'cos'; values: number[] }
	// A numbered IPv4 ACL, or a named one of either family.
	| { kind: 'acl'; name: string; numbered: boolean }
	| { kind: 'class'; name: string }
	| { kind: 'any' }
	| { kind: 'unknown'; reason: string };

export interface MatchLine {
	line: number;
	text: string;
	not: boolean;
	criterion: Criterion;
}

export interface ClassMap {
	name: string;
	line: number;
	text: string;
	// How the lines combine on the device.
	mode: 'any' | 'all';
	// As written in the class-map line, or null when it names neither (NX-OS reads match-all as
	// match-any, so the two can differ).
	written: 'any' | 'all' | null;
	matches: MatchLine[];
	notes: string[];
}

export interface PolicyClass {
	name: string;
	line: number;
	// A child policy-map under the class ("service-policy CHILD").
	child?: string;
	// The lines under the class (priority, bandwidth, set...), each read by actions.ts.
	actions: PolicyAction[];
}

export interface PolicyMap {
	name: string;
	line: number;
	// In order, class-default last; added when the paste does not show it.
	classes: PolicyClass[];
}

export interface Skipped {
	line: number;
	text: string;
	reason: string;
}

// "service-policy [type qos] input|output NAME" under an interface.
export interface Attachment {
	line: number;
	text: string;
	interface: string;
	direction: 'input' | 'output';
	policy: string;
}

export interface QosConfig {
	platform: Platform;
	attachments: Attachment[];
	classMaps: Map<string, ClassMap>;
	// Class-maps of other types, by name, so a policy that names one can say so.
	otherClassMaps: Map<string, string>;
	policyMaps: Map<string, PolicyMap>;
	acls: Acl[];
	skipped: Skipped[];
}

export const CLASS_DEFAULT = 'class-default';

const isNumber = (s: string) => /^\d+$/.test(s);

// The values of a dscp, precedence or cos line: IOS-XE separates them with spaces, NX-OS with
// commas, and NX-OS writes ranges for precedence and CoS. The reason, instead, when one is not read.
function readValues(kind: 'dscp' | 'precedence' | 'cos', words: string[], platform: Platform): number[] | string {
	const max = kind === 'dscp' ? 63 : 7;
	const names: Record<string, number> = kind === 'dscp' ? DSCP : kind === 'precedence' ? PRECEDENCE : {};
	const parts = words.join(' ').split(/[\s,]+/).filter(Boolean);
	if (!parts.length) return `"match ${kind}" needs at least one value.`;
	const values = new Set<number>();
	const one = (p: string) => {
		const lower = p.toLowerCase();
		if (isNumber(lower) && Number(lower) <= max) return Number(lower);
		if (Object.hasOwn(names, lower)) return names[lower];
		return null;
	};
	for (const part of parts) {
		const range = /^(\w+)-(\w+)$/.exec(part);
		if (range && !Object.hasOwn(names, part.toLowerCase())) {
			if (platform !== 'nxos' || kind === 'dscp')
				return `"${part}" is a range, which Cisco’s documents show only for NX-OS precedence and CoS, so the line is not modelled.`;
			const lo = one(range[1]);
			const hi = one(range[2]);
			if (lo === null || hi === null || lo > hi) return `"${part}" is not a ${kind} range from 0 to ${max}.`;
			for (let v = lo; v <= hi; v++) values.add(v);
			continue;
		}
		const v = one(part);
		if (v === null) return `"${part}" is not a ${kind === 'cos' ? 'CoS' : kind === 'dscp' ? 'DSCP' : 'precedence'} value: it takes 0 to ${max}${kind === 'cos' ? '' : ' or a name'}.`;
		values.add(v);
	}
	if (platform === 'ios' && kind === 'dscp' && parts.length > 8) return 'IOS-XE takes up to eight DSCP values on one match line.';
	return [...values].sort((a, b) => a - b);
}

const NOT_MODELLED: Record<string, string> = {
	protocol: 'It matches by NBAR protocol (or, on NX-OS, a layer 2 protocol), which this tool does not model.',
	'qos-group': 'The QoS group is set inside the device by another policy, not carried in the packet.',
	'discard-class': 'The discard class is set inside the device by another policy, not carried in the packet.',
	packet: 'Matching by packet length is not modelled.',
	'input-interface': 'It matches by interface, which a packet does not carry.',
	vlan: 'It matches by VLAN, which this tool does not model.',
	mpls: 'It matches by MPLS EXP, which this tool does not model.',
	'source-address': 'It matches by MAC address, which this tool does not model.',
	'destination-address': 'It matches by MAC address, which this tool does not model.',
};

export function readMatch(node: ConfigLine, platform: Platform): MatchLine {
	let rest = node.words.slice(1);
	let not = false;
	if (rest[0]?.toLowerCase() === 'not') {
		not = true;
		rest = rest.slice(1);
	}
	const lower = rest.map((w) => w.toLowerCase());
	const line = { line: node.line, text: node.text, not };
	const unknown = (reason: string): MatchLine => ({ ...line, criterion: { kind: 'unknown', reason } });
	const nx = platform === 'nxos';

	let ipv4Only = false;
	let at = 0;
	if (lower[0] === 'ip' && (lower[1] === 'dscp' || lower[1] === 'precedence')) {
		if (nx) return unknown(`NX-OS writes “match ${lower[1]}”, without “ip”.`);
		ipv4Only = true;
		at = 1;
	}
	const keyword = lower[at];
	if (keyword === 'dscp' || keyword === 'precedence' || keyword === 'cos') {
		if (keyword === 'cos' && lower[at + 1] === 'inner') return unknown('“match cos inner” matches the inner tag of a double-tagged frame, which this tool does not model.');
		const values = readValues(keyword, rest.slice(at + 1), platform);
		if (typeof values === 'string') return unknown(values);
		return { ...line, criterion: keyword === 'cos' ? { kind: 'cos', values } : { kind: keyword, values, ipv4Only } };
	}
	if (keyword === 'access-group') {
		if (not && nx) return unknown('NX-OS shows no “not” for an access-group match, so the line is not modelled.');
		if (lower[1] === 'name' && rest[2] && rest.length === 3) return { ...line, criterion: { kind: 'acl', name: rest[2], numbered: false } };
		if (!nx && rest.length === 2 && isNumber(rest[1])) return { ...line, criterion: { kind: 'acl', name: rest[1], numbered: true } };
		return unknown(`“${node.text}” is not an access-group match this tool reads: it takes “match access-group name NAME”${nx ? '' : ' or a number'}.`);
	}
	if (nx && keyword === 'access-list' && rest.length === 2 && !not) return { ...line, criterion: { kind: 'acl', name: rest[1], numbered: false } };
	if (keyword === 'class-map' || keyword === 'class') {
		if (nx) return unknown(`Cisco’s NX-OS QoS guide shows no “match ${keyword}”, so the line is not modelled.`);
		if (rest.length !== 2) return unknown(`“match ${keyword}” takes one class-map name.`);
		return { ...line, criterion: { kind: 'class', name: rest[1] } };
	}
	if (keyword === 'any' && rest.length === 1) {
		if (nx) return unknown('Cisco’s NX-OS QoS guide shows no “match any”, so the line is not modelled.');
		return { ...line, criterion: { kind: 'any' } };
	}
	const reason = keyword && Object.hasOwn(NOT_MODELLED, keyword) ? NOT_MODELLED[keyword] : `“${node.text}” is not a match this tool models.`;
	return unknown(reason);
}

// "class-map [type T] [match-any | match-all] NAME" and "policy-map [type T] NAME".
function readHeader(words: string[]): { type: string; mode: 'any' | 'all' | null; name: string } | null {
	const lower = words.map((w) => w.toLowerCase());
	let i = 1;
	let type = 'qos';
	if (lower[i] === 'type' && words[i + 1]) {
		type = lower[i + 1];
		i += 2;
	}
	let mode: 'any' | 'all' | null = null;
	if (lower[i] === 'match-any' || lower[i] === 'match-all') {
		mode = lower[i] === 'match-any' ? 'any' : 'all';
		i++;
	}
	const name = words[i];
	if (!name || words.length !== i + 1) return null;
	return { type, mode, name };
}

export function parseQos(text: string, choice: PlatformChoice = 'auto'): QosConfig {
	const platform = choice === 'auto' ? detectPlatform(text) : choice;
	const config: QosConfig = {
		platform,
		attachments: [],
		classMaps: new Map(),
		otherClassMaps: new Map(),
		policyMaps: new Map(),
		acls: parseConfig(text, platform).lists.filter((l): l is Acl => l.kind === 'acl'),
		skipped: [],
	};
	for (const node of parseTree(text)) {
		const first = node.lower[0];
		if (first === 'interface') {
			for (const child of node.children) {
				if (child.lower[0] !== 'service-policy') continue;
				// IOS-XE: "service-policy input NAME"; NX-OS: "service-policy type qos input NAME".
				// Other types (queuing on NX-OS) are not this tool's.
				let rest = child.words.slice(1);
				if (rest[0]?.toLowerCase() === 'type') {
					if (rest[1]?.toLowerCase() !== 'qos') continue;
					rest = rest.slice(2);
				}
				// "in" and "out" as Cisco's guides shorten them.
				const word = rest[0]?.toLowerCase();
				const direction = word === 'in' || word === 'input' ? 'input' : word === 'out' || word === 'output' ? 'output' : null;
				if (direction && rest.length === 2)
					config.attachments.push({ line: child.line, text: child.text, interface: node.words.slice(1).join(' '), direction, policy: rest[1] });
			}
			continue;
		}
		if (first !== 'class-map' && first !== 'policy-map') continue;
		const header = readHeader(node.words);
		if (!header) {
			config.skipped.push({ line: node.line, text: node.text, reason: 'This line is not read.' });
			continue;
		}
		if (header.type !== 'qos') {
			if (first === 'class-map') config.otherClassMaps.set(header.name, header.type);
			config.skipped.push({ line: node.line, text: node.text, reason: `A “type ${header.type}” ${first} is not classification, so it is not read.` });
			continue;
		}
		if (first === 'class-map') {
			if (header.name.toLowerCase() === CLASS_DEFAULT) continue;
			// Entering a class-map again adds to it, as on the device.
			let map = config.classMaps.get(header.name);
			if (!map) {
				const written = header.mode;
				const mode = written ?? (platform === 'nxos' ? 'any' : 'all');
				const notes: string[] = [];
				if (platform === 'nxos' && written === 'all')
					notes.push('Cisco’s Nexus 9000 QoS guide says match-all is not supported on a type qos class-map and works as match-any: a packet matching any one line is in this class.');
				map = { name: header.name, line: node.line, text: node.text, mode: platform === 'nxos' ? 'any' : mode, written, matches: [], notes };
				config.classMaps.set(header.name, map);
			}
			for (const child of node.children) {
				if (child.lower[0] === 'match') map.matches.push(readMatch(child, platform));
				else if (!['description', 'exit', 'end'].includes(child.lower[0])) config.skipped.push({ line: child.line, text: child.text, reason: 'Only match lines are read in a class-map.' });
			}
			continue;
		}
		let policy = config.policyMaps.get(header.name);
		if (!policy) {
			policy = { name: header.name, line: node.line, classes: [] };
			config.policyMaps.set(header.name, policy);
		}
		for (const child of node.children) {
			if (child.lower[0] !== 'class') continue;
			// "class NAME", or "class type qos NAME" on NX-OS.
			const name = child.lower[1] === 'type' ? child.words[3] : child.words[1];
			if (!name) continue;
			// Entering a class again edits it where it stands, as on the device.
			let entry = policy.classes.find((c) => c.name === name);
			if (!entry) {
				entry = { name, line: child.line, actions: [] };
				policy.classes.push(entry);
			}
			for (const line of child.children) {
				if (line.lower[0] === 'exit' || line.lower[0] === 'end') continue;
				if (line.lower[0] === 'service-policy') entry.child = line.words[line.words.length - 1];
				else entry.actions.push(readAction(line, platform));
			}
		}
	}
	// class-default is where every packet that matches no other class goes: always last.
	for (const policy of config.policyMaps.values()) {
		const index = policy.classes.findIndex((c) => c.name.toLowerCase() === CLASS_DEFAULT);
		const found = index >= 0 ? policy.classes.splice(index, 1)[0] : { name: CLASS_DEFAULT, line: 0, actions: [] };
		policy.classes.push({ ...found, name: CLASS_DEFAULT });
	}
	return config;
}
