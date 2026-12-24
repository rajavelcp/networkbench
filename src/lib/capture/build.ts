// Packet capture builder: one description of the traffic, and from it the capture procedure for
// Cisco IOS-XE (Embedded Packet Capture), Cisco NX-OS (ethanalyzer, and a port copied to the
// CPU), tcpdump on Linux, and the Wireshark display filter for reading the file. Every output matches the same packets; the tests check that.
// The exception is fragments after the first, which carry no ports: an IOS access list line with
// ports matches them on their addresses, the other filters never. The IOS-XE output says so.
//
// Commands follow the vendors' documentation; where it is silent, the output says so in a note
// instead of guessing.
//
// IOS-XE, from the Embedded Packet Capture configuration guide (IOS XE 17), the EPC command
// reference and the Catalyst 9300 17.12 guide:
// - monitor capture NAME access-list ACL | interface TYPE NUMBER {in | out | both} |
//   buffer [circular] size MB (1-100, linear unless circular) |
//   limit [duration SECONDS (1-1000000)] [packets NUMBER] | start | stop | export LOCATION/FILE;
//   no monitor capture NAME deletes it. The guide's own example sets them in the order used here.
// - A capture has one filter: an access list, a class map or an inline match, and a later one
//   replaces the earlier. So IPv4 and IPv6 get a capture each. The inline match is not used: the
//   documents do not say whether it also matches the reverse direction.
// - The documents show only an IPv4 access list attached to a capture ("configure the access
//   list using the ip access-list command"), while listing IPv6 capture as supported. An IPv6
//   access list is generated with a note to check it.
// - monitor capture NAME control-plane {in | out | both} attaches to the packets to and from the
//   CPU in place of an interface (EPC guide, IOS XE 17; Catalyst 9300 17.12 and 9400 17.9
//   guides). The guides show either attachment point, never both on one capture, so the tool
//   offers one or the other.
// - Catalyst 9300: physical ports only, one active capture at a time, export only after stop, a
//   capture point cannot be changed once started. Packets the CPU sends are control-plane
//   packets, so an interface capture does not see them going out; control-plane packets are not
//   rate-limited, so the guide asks for a filter; management ports cannot be captured. Capture names of at most 8 letters, digits or
//   underscores are the Catalyst limit, used for every platform as the stricter one.
// NX-OS, from Cisco's "Nexus 9000 Cloud Scale ASIC NX-OS SPAN-to-CPU Procedure", the Nexus
// ethanalyzer document and the Nexus 9000 SPAN configuration guide (10.6):
// - Ethanalyzer captures packets to and from the supervisor, never traffic forwarded in
//   hardware. For that, a monitor session with "destination interface sup-eth0" copies a port to
//   the CPU (50 kbps), and "ethanalyzer local interface inband mirror" shows the copies.
// - Both commands are written exactly as Cisco's examples: display-filter "..." with
//   limit-captured-frames N (0 in Cisco's example for no limit). The display filter is the
//   Wireshark one. Not offered, as no example shows them: a display filter together with write
//   or with a time limit (autostop duration appears only without a packet limit).
// - A filter on the session is not offered: the guide requires a VLAN access map for it, for
//   received traffic only, and shows it neither for IPv6 nor with the CPU as destination.
// tcpdump, from the pcap-filter and tcpdump man pages: "and" and "or" have equal precedence and
// associate to the left, so every group is parenthesized; tcp, udp and icmp6 under ip6 look only
// at the header straight after the IPv6 header.
// Wireshark: display filter fields ip.src, ipv6.dst, tcp.srcport and so on, from its reference.

import type { Packet } from '../acl/analyze';
import { type Family, bitsOf, formatAddress, maskFromPrefix, parseAddress } from '../ip';

export type Protocol = 'ip' | 'tcp' | 'udp' | 'icmp';

export interface EndInput {
	// "any", an address, or a prefix: 192.0.2.10, 2001:db8::/48.
	address: string;
	// Empty for any port; otherwise ports and ranges: "443", "80,443", "1024-65535".
	ports?: string;
}

export interface FlowInput {
	protocol: Protocol;
	a: EndInput;
	b: EndInput;
	// Only packets from a to b; otherwise both directions.
	oneWay?: boolean;
}

export interface CaptureSettings {
	flows: FlowInput[];
	name: string;
	// Where the IOS-XE capture attaches: an interface, or the packets to and from the CPU.
	iosAttach: 'interface' | 'control-plane';
	iosInterface: string;
	nxosInterface: string;
	linuxInterface: string;
	seconds: number | null;
	packets: number | null;
	bufferMb: number;
	circular: boolean;
	// Where IOS-XE writes the file: flash:, bootflash:, tftp://192.0.2.1/ ...
	iosExport: string;
}

export const DEFAULTS: CaptureSettings = {
	flows: [],
	name: 'CAP',
	iosAttach: 'interface',
	iosInterface: 'GigabitEthernet1/0/1',
	nxosInterface: 'Ethernet1/1',
	linuxInterface: 'eth0',
	seconds: 60,
	packets: null,
	bufferMb: 10,
	circular: false,
	iosExport: 'flash:',
};

export const MAX_NAME = 8;
export const MAX_RULES = 64;
// The monitor session in the NX-OS output: an example, like an interface name.
export const NXOS_SESSION = 1;
const BUFFER_MB = [1, 100] as const;
const SECONDS = [1, 1000000] as const;

export interface Net {
	network: bigint;
	prefix: number;
}

export interface PortRange {
	lo: number;
	hi: number;
}

// One direction of a flow, in one address family. null means any.
export interface Rule {
	family: Family;
	// IP protocol number: 6 TCP, 17 UDP, 1 ICMP, 58 ICMPv6.
	protocol: number | null;
	src: Net | null;
	sport: PortRange | null;
	dst: Net | null;
	dport: PortRange | null;
}

export interface Block {
	title: string;
	text: string;
}

export interface PlatformOutput {
	platform: 'Cisco IOS-XE' | 'Cisco NX-OS' | 'Linux tcpdump' | 'Wireshark';
	blocks: Block[];
	notes: string[];
	// The filter expression on its own, for tcpdump and Wireshark.
	filter?: string;
}

// Notes what is wrong, with the fields it is in: a setting's name, or a flow's number and field
// ("0.aPorts").
type Fault = (text: string, ...fields: string[]) => void;

export interface CaptureResult {
	errors: string[];
	// The fields the errors are in.
	wrong: string[];
	rules: Rule[];
	platforms: PlatformOutput[];
}

const block = (title: string, lines: string[]): Block => ({ title, text: lines.join('\n') });

// --- Reading the flows

interface End {
	family: Family | null;
	net: Net | null;
	ports: (PortRange | null)[];
}

function parsePorts(text: string, where: string, field: string, fault: Fault): (PortRange | null)[] {
	const parts = text
		.split(',')
		.map((part) => part.trim())
		.filter(Boolean);
	if (!parts.length) return [null];
	const ranges: (PortRange | null)[] = [];
	for (const part of parts) {
		const found = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/.exec(part);
		const lo = found ? Number(found[1]) : -1;
		const hi = found ? Number(found[2] ?? found[1]) : -1;
		if (!found || hi > 65535 || lo > hi) {
			fault(`${where}: "${part}" is not a port or a range of ports (0 to 65535).`, field);
			continue;
		}
		ranges.push(lo === 0 && hi === 65535 ? null : { lo, hi });
	}
	return ranges;
}

function parseEnd(input: EndInput, where: string, field: string, fault: Fault): End | null {
	const text = input.address.trim().toLowerCase();
	const ports = parsePorts(input.ports ?? '', where, `${field}Ports`, fault);
	if (text === '' || text === 'any') return { family: null, net: null, ports };
	const [addressText, lengthText, extra] = text.split('/');
	const address = parseAddress(addressText);
	const bits = address ? bitsOf(address.family) : 0;
	const prefix = lengthText === undefined ? bits : /^\d{1,3}$/.test(lengthText) ? Number(lengthText) : -1;
	if (!address || extra !== undefined || prefix < 0 || prefix > bits) {
		fault(`${where}: "${input.address.trim()}" is not an address, a prefix or "any".`, field);
		return null;
	}
	const net = prefix === 0 ? null : { network: address.value & maskFromPrefix(prefix, bits), prefix };
	return { family: address.family, net, ports };
}

const PROTOCOL_NUMBER = { tcp: 6, udp: 17 } as const;

function protocolNumber(protocol: Protocol, family: Family): number | null {
	if (protocol === 'ip') return null;
	if (protocol === 'icmp') return family === 4 ? 1 : 58;
	return PROTOCOL_NUMBER[protocol];
}

const netKey = (net: Net | null) => (net ? `${net.network}/${net.prefix}` : '*');
const portKey = (range: PortRange | null) => (range ? `${range.lo}-${range.hi}` : '*');
const ruleKey = (r: Rule) => [r.family, r.protocol ?? '*', netKey(r.src), portKey(r.sport), netKey(r.dst), portKey(r.dport)].join(' ');

// Every flow as one rule per direction, family and pair of ports, without repeats.
function rulesFor(flows: FlowInput[], fault: Fault): Rule[] {
	const rules = new Map<string, Rule>();
	flows.forEach((flow, index) => {
		const where = `Flow ${index + 1}`;
		const a = parseEnd(flow.a, where, `${index}.a`, fault);
		const b = parseEnd(flow.b, where, `${index}.b`, fault);
		if (!a || !b) return;
		if (a.family && b.family && a.family !== b.family) {
			fault(`${where} has an IPv4 address at one end and an IPv6 address at the other.`, `${index}.a`, `${index}.b`);
			return;
		}
		const ported = flow.protocol === 'tcp' || flow.protocol === 'udp';
		if (!ported && [...a.ports, ...b.ports].some(Boolean)) {
			fault(`${where}: ports need TCP or UDP as the protocol.`, `${index}.aPorts`, `${index}.bPorts`);
			return;
		}
		const family = a.family ?? b.family;
		for (const f of family ? [family] : ([4, 6] as const)) {
			const protocol = protocolNumber(flow.protocol, f);
			for (const pa of a.ports) {
				for (const pb of b.ports) {
					const forward: Rule = { family: f, protocol, src: a.net, sport: pa, dst: b.net, dport: pb };
					const back: Rule = { family: f, protocol, src: b.net, sport: pb, dst: a.net, dport: pa };
					for (const rule of flow.oneWay ? [forward] : [forward, back]) rules.set(ruleKey(rule), rule);
				}
			}
		}
	});
	return [...rules.values()].sort((x, y) => x.family - y.family);
}

// --- What the description itself matches: the reference the outputs are tested against.

const inNet = (net: Net | null, address: bigint, family: Family) =>
	!net || (address & maskFromPrefix(net.prefix, bitsOf(family))) === net.network;
const inPorts = (range: PortRange | null, port: number | undefined) => !range || (port !== undefined && port >= range.lo && port <= range.hi);

export const ruleMatches = (rule: Rule, p: Packet) =>
	rule.family === p.family &&
	(rule.protocol === null || rule.protocol === p.protocol) &&
	inNet(rule.src, p.src, p.family) &&
	inNet(rule.dst, p.dst, p.family) &&
	inPorts(rule.sport, p.sport) &&
	inPorts(rule.dport, p.dport);

export const captures = (rules: Rule[], packet: Packet) => rules.some((rule) => ruleMatches(rule, packet));

// --- Cisco IOS-XE

const netText = (net: Net, family: Family) => {
	const address = formatAddress(net.network, family);
	return net.prefix === bitsOf(family) ? address : `${address}/${net.prefix}`;
};

function iosAddress(net: Net | null, family: Family): string {
	if (!net) return 'any';
	if (net.prefix === bitsOf(family)) return `host ${formatAddress(net.network, family)}`;
	if (family === 6) return netText(net, family);
	const wildcard = maskFromPrefix(net.prefix, 32) ^ 0xffffffffn;
	return `${formatAddress(net.network, 4)} ${formatAddress(wildcard, 4)}`;
}

const iosPorts = (range: PortRange | null) => (!range ? [] : range.lo === range.hi ? [`eq ${range.lo}`] : [`range ${range.lo} ${range.hi}`]);

const IOS_PROTOCOL: Record<number, string> = { 6: 'tcp', 17: 'udp', 1: 'icmp', 58: 'icmp' };

export function aclLine(rule: Rule): string {
	const protocol = rule.protocol === null ? (rule.family === 4 ? 'ip' : 'ipv6') : IOS_PROTOCOL[rule.protocol];
	return [
		' permit',
		protocol,
		iosAddress(rule.src, rule.family),
		...iosPorts(rule.sport),
		iosAddress(rule.dst, rule.family),
		...iosPorts(rule.dport),
	].join(' ');
}

export const iosNames = (name: string, family: Family, both: boolean) => {
	const capture = both ? `${name}${family}` : name;
	return { capture, acl: `${capture}-FILTER`, file: `${capture}.pcap` };
};

const aclHeader = (family: Family, name: string) => (family === 4 ? `ip access-list extended ${name}` : `ipv6 access-list ${name}`);

function ios(s: CaptureSettings, rules: Rule[], families: Family[]): PlatformOutput {
	const both = families.length > 1;
	const controlPlane = s.iosAttach === 'control-plane';
	const notes: string[] = [];
	const filter: string[] = ['configure terminal'];
	const cleanup: string[] = [];
	const lists: string[] = [];
	const blocks: Block[] = [];

	for (const family of families) {
		const names = iosNames(s.name, family, both);
		const suffix = both ? ` (IPv${family})` : '';
		filter.push(aclHeader(family, names.acl), ...rules.filter((rule) => rule.family === family).map(aclLine));

		const limit = [s.seconds ? `duration ${s.seconds}` : '', s.packets ? `packets ${s.packets}` : ''].filter(Boolean).join(' ');
		const capture = `monitor capture ${names.capture}`;
		blocks.push(
			block(`Set up and start${suffix}`, [
				`${capture} access-list ${names.acl}`,
				...(limit ? [`${capture} limit ${limit}`] : []),
				`${capture} ${controlPlane ? 'control-plane' : `interface ${s.iosInterface}`} both`,
				`${capture} buffer ${s.circular ? 'circular ' : ''}size ${s.bufferMb}`,
				`${capture} start`,
			]),
			block(`Stop, look and save${suffix}`, [`${capture} stop`, `show ${capture} buffer brief`, `${capture} export ${s.iosExport}${names.file}`]),
		);
		cleanup.push(`no ${capture}`);
		lists.push(`no ${aclHeader(family, names.acl)}`);
	}
	filter.push('end');

	if (both) {
		notes.push(
			'A capture takes one filter, so IPv4 and IPv6 get a capture each. A Catalyst 9000 switch runs one capture at a time: stop the first before starting the second.',
		);
	}
	if (families.includes(6)) {
		notes.push(
			'Cisco lists IPv6 capture as supported, but its documents show only an IPv4 access list attached to a capture. Check that the device accepts the IPv6 access list before relying on this capture.',
		);
	}
	if (rules.some((rule) => rule.sport || rule.dport)) {
		notes.push(
			'Fragments after the first carry no ports. The access list still captures those whose addresses match a line with ports, as Cisco access lists do; tcpdump and Wireshark leave them out.',
		);
	}
	if (!s.seconds && !s.packets && !s.circular) notes.push(`Without a limit, the capture goes on until its ${s.bufferMb} MB buffer is full.`);
	if (s.circular && !s.seconds && !s.packets) notes.push('A circular buffer without a limit keeps overwriting its oldest packets until the capture is stopped.');
	if (controlPlane) {
		notes.push(
			'The control plane is the traffic to and from the device itself, such as routing protocols, SSH and SNMP, not traffic passing through it.',
			'On a Catalyst 9300, control-plane packets are captured without a rate limit, so Cisco asks for a filter: keep the flows narrow on a busy device.',
		);
	} else {
		notes.push(
			'On a Catalyst 9300 a capture attaches to physical ports only, not port channels, SVIs or subinterfaces.',
			'On a Catalyst 9300, packets the switch itself sends are not seen going out of an interface. To capture those, capture on the control plane instead.',
		);
	}
	notes.push('On a Catalyst 9300 the management port, GigabitEthernet0/0, cannot be captured.');
	if (/^flash:/.test(s.iosExport)) notes.push('Routers usually name their storage bootflash: instead of flash:.');

	return {
		platform: 'Cisco IOS-XE',
		blocks: [block('Filter, in configuration mode', filter), ...blocks, block('Clean up', [...cleanup, 'configure terminal', ...lists, 'end'])],
		notes,
	};
}

// --- Filter expressions for tcpdump and Wireshark

interface Dialect {
	and: string;
	or: string;
	family: (family: Family) => string;
	protocol: (protocol: number) => string;
	address: (side: 'src' | 'dst', net: Net, family: Family) => string;
	port: (side: 'src' | 'dst', range: PortRange, protocol: number) => string;
}

const TRANSPORT: Record<number, string> = { 6: 'tcp', 17: 'udp' };

const BPF: Dialect = {
	and: ' and ',
	or: ' or ',
	family: (family) => (family === 4 ? 'ip' : 'ip6'),
	protocol: (protocol) => TRANSPORT[protocol] ?? (protocol === 1 ? 'icmp' : 'icmp6'),
	address: (side, net, family) => `${side} ${net.prefix === bitsOf(family) ? 'host' : 'net'} ${netText(net, family)}`,
	port: (side, range) => (range.lo === range.hi ? `${side} port ${range.lo}` : `${side} portrange ${range.lo}-${range.hi}`),
};

// "and" and "or" rather than && and ||: Wireshark reads them the same, and on the NX-OS command
// line, where this filter goes too, "|" starts an output pipe. Every mix of the two is
// parenthesized, so precedence never decides the meaning.
const WIRESHARK: Dialect = {
	and: ' and ',
	or: ' or ',
	family: (family) => (family === 4 ? 'ip' : 'ipv6'),
	protocol: (protocol) => TRANSPORT[protocol] ?? (protocol === 1 ? 'icmp' : 'icmpv6'),
	address: (side, net, family) => `${family === 4 ? 'ip' : 'ipv6'}.${side} == ${netText(net, family)}`,
	port: (side, range, protocol) => {
		const field = `${TRANSPORT[protocol]}.${side}port`;
		return range.lo === range.hi ? `${field} == ${range.lo}` : `${field} >= ${range.lo}${WIRESHARK.and}${field} <= ${range.hi}`;
	},
};

// Rules of one family and protocol share that part; the rest of each rule is one alternative.
// Every mix of "and" and "or" is parenthesized, as tcpdump gives them the same precedence.
function expression(rules: Rule[], d: Dialect): string {
	const groups = new Map<string, Rule[]>();
	for (const rule of rules) {
		const key = `${rule.family} ${rule.protocol ?? '*'}`;
		groups.set(key, [...(groups.get(key) ?? []), rule]);
	}
	const texts = [...groups.values()].map((group) => {
		const { family, protocol } = group[0];
		const head = [d.family(family), ...(protocol === null ? [] : [d.protocol(protocol)])];
		const alternatives = group.map((rule) => [
			...(rule.src ? [d.address('src', rule.src, family)] : []),
			...(rule.sport && protocol !== null ? [d.port('src', rule.sport, protocol)] : []),
			...(rule.dst ? [d.address('dst', rule.dst, family)] : []),
			...(rule.dport && protocol !== null ? [d.port('dst', rule.dport, protocol)] : []),
		]);
		// A rule with nothing more to say matches the whole group.
		if (alternatives.some((terms) => !terms.length)) return head.join(d.and);
		if (alternatives.length === 1) return [...head, ...alternatives[0]].join(d.and);
		return [...head, `(${alternatives.map((terms) => `(${terms.join(d.and)})`).join(d.or)})`].join(d.and);
	});
	return texts.length === 1 ? texts[0] : texts.map((text) => `(${text})`).join(d.or);
}

const hasV6Protocol = (rules: Rule[]) => rules.some((rule) => rule.family === 6 && rule.protocol !== null);

// --- Cisco NX-OS

function nxos(s: CaptureSettings, rules: Rule[]): PlatformOutput {
	const options = `display-filter "${expression(rules, WIRESHARK)}" limit-captured-frames ${s.packets ?? 0}`;
	const notes = [
		'Ethanalyzer sees only packets to or from the switch itself. Traffic that the switch forwards in hardware needs the monitor session, which Cisco documents for Nexus 9000 Cloud Scale switches.',
		'The inband interface carries the front-panel ports. For traffic on the management port, mgmt0, such as SSH or SNMP to the management address, use "ethanalyzer local interface mgmt" with the same filter.',
		`The monitor session copies everything on the port to the CPU, at no more than 50 kbps, and the filter picks out your flows afterward: on a busy port, packets you want may be dropped. Session ${NXOS_SESSION} is an example; "show monitor" lists the ones in use.`,
		'Packets the switch itself sends do not appear in the transmit direction of the session.',
		'A filter on the session itself is not offered: Cisco requires a VLAN access map for it, for received traffic only, and shows it neither for IPv6 nor with the CPU as the destination.',
	];
	if (s.packets) {
		if (s.seconds) notes.push('The time limit is left out: Cisco shows a time limit only without a packet limit. The capture stops at the packet limit, or with Ctrl+C.');
	} else {
		notes.push(
			`Without a packet limit, the capture runs until Ctrl+C${s.seconds ? '. The time limit is left out, as Cisco shows no example of it together with limit-captured-frames' : ''}.`,
		);
	}
	notes.push('Saving to a file is not offered: Cisco’s examples write a file with a capture filter, not with a display filter. Add "detail" at the end to see each packet in full.');
	return {
		platform: 'Cisco NX-OS',
		blocks: [
			block('Traffic to or from the switch itself', [`ethanalyzer local interface inband ${options}`]),
			block('Traffic through the switch: copy the port to the CPU', [
				'configure terminal',
				`monitor session ${NXOS_SESSION}`,
				` source interface ${s.nxosInterface} both`,
				' destination interface sup-eth0',
				' no shut',
				'end',
			]),
			block('Watch the copied packets', [`ethanalyzer local interface inband mirror ${options}`]),
			block('Clean up', ['configure terminal', `no monitor session ${NXOS_SESSION}`, 'end']),
		],
		notes,
	};
}

function tcpdump(s: CaptureSettings, rules: Rule[]): PlatformOutput {
	const filter = expression(rules, BPF);
	const file = `${s.name}.pcap`;
	const command = [
		'sudo',
		...(s.seconds ? [`timeout ${s.seconds}`] : []),
		`tcpdump -i ${s.linuxInterface} -nn -s 0`,
		...(s.packets ? [`-c ${s.packets}`] : []),
		`-w ${file}`,
		`'${filter}'`,
	].join(' ');
	const notes = [
		'On a link with VLAN tags, Linux usually removes the tag before the filter sees the packet, so the filter works as it is. If tagged packets are missed, repeat the filter after "vlan": FILTER or (vlan and (FILTER)). Putting "vlan and" in front instead would leave out the untagged packets.',
	];
	if (hasV6Protocol(rules)) {
		notes.push('For IPv6, tcpdump looks for TCP, UDP or ICMPv6 straight after the IPv6 header, so packets with extension headers are not captured.');
	}
	if (!s.seconds && !s.packets) notes.push('Without a limit, the capture runs until Ctrl+C.');
	return {
		platform: 'Linux tcpdump',
		blocks: [block('Capture to a file', [command]), block('Read the file', [`tcpdump -nn -r ${file}`])],
		notes,
		filter,
	};
}

function wireshark(rules: Rule[]): PlatformOutput {
	const filter = expression(rules, WIRESHARK);
	return {
		platform: 'Wireshark',
		blocks: [block('Display filter', [filter])],
		notes: [
			'Wireshark also shows ICMP errors that quote a matching packet, since the quoted header has the same addresses and ports.',
			'In tunneled traffic (GRE, VXLAN, IP in IP), each field matches in any of the packet’s headers, so a packet can match on the outer source address and the inner destination. Check such matches by eye.',
		],
		filter,
	};
}

// --- All of it

function checkSettings(s: CaptureSettings, both: boolean, fault: Fault) {
	const longest = MAX_NAME - (both ? 1 : 0);
	if (!/^[A-Za-z0-9_]+$/.test(s.name) || s.name.length > longest) {
		fault(
			both
				? `The capture name can have at most ${longest} letters, digits or underscores here, as IPv4 and IPv6 get a capture each, named with a 4 or 6 at the end.`
				: `The capture name can have at most ${longest} letters, digits or underscores.`,
			'name',
		);
	}
	if (s.iosAttach === 'interface' && !/^[A-Za-z][A-Za-z0-9/.:-]*$/.test(s.iosInterface)) fault('The IOS-XE interface is written without spaces, as in GigabitEthernet1/0/1.', 'iosInterface');
	if (!/^[A-Za-z][A-Za-z0-9/.:-]*$/.test(s.nxosInterface)) fault('The NX-OS interface is written without spaces, as in Ethernet1/1.', 'nxosInterface');
	if (!/^[A-Za-z0-9_.@:-]+$/.test(s.linuxInterface)) fault('The Linux interface is a name such as eth0, or "any".', 'linuxInterface');
	if (!/^[A-Za-z0-9_.@:/-]+[:/]$/.test(s.iosExport)) fault('The IOS-XE file location ends with ":" or "/", as in flash: or tftp://192.0.2.1/.', 'iosExport');
	if (!Number.isInteger(s.bufferMb) || s.bufferMb < BUFFER_MB[0] || s.bufferMb > BUFFER_MB[1]) {
		fault(`The buffer size is ${BUFFER_MB[0]} to ${BUFFER_MB[1]} MB.`, 'bufferMb');
	}
	if (s.seconds !== null && (!Number.isInteger(s.seconds) || s.seconds < SECONDS[0] || s.seconds > SECONDS[1])) {
		fault(`The time limit is ${SECONDS[0]} to ${SECONDS[1]} seconds.`, 'seconds');
	}
	if (s.packets !== null && (!Number.isInteger(s.packets) || s.packets < 1)) fault('The packet limit is a whole number, 1 or more.', 'packets');
}

export function buildCapture(s: CaptureSettings): CaptureResult {
	const errors: string[] = [];
	const wrong: string[] = [];
	const fault: Fault = (text, ...fields) => {
		errors.push(text);
		wrong.push(...fields);
	};
	if (!s.flows.length) fault('Describe at least one flow.');
	const rules = rulesFor(s.flows, fault);
	if (rules.length > MAX_RULES) fault(`These flows need ${rules.length} filter lines; the most this tool writes is ${MAX_RULES}. Use fewer ports, or ranges.`);
	const families = ([4, 6] as const).filter((family) => rules.some((rule) => rule.family === family));
	checkSettings(s, families.length > 1, fault);
	if (errors.length) return { errors, wrong, rules: [], platforms: [] };
	return { errors, wrong, rules, platforms: [ios(s, rules, families), nxos(s, rules), tcpdump(s, rules), wireshark(rules)] };
}
