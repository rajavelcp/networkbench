// Reads the tables in show output for the compare tool and the route lookup: routes, BGP and OSPF neighbors,
// interface status and the tables of lan.ts, from Cisco IOS-XE and NX-OS. A text can hold the output of several commands,
// with or without the prompts.
//
// Each line that is read is recorded, and the rest is left for the line by line comparison, so
// nothing in the text goes unseen because this file does not know it.
//
// Formats, from Cisco's own samples (the documents are linked in src/data/sources.ts):
// - IOS "show ip route": code letters, the prefix, then "[distance/metric] via" or "is directly
//   connected". A prefix without a length takes it from the "is subnetted" line above it. A long
//   line can break after the prefix, and further next hops have lines of their own.
// - NX-OS "show ip route": a prefix line with "ubest/mbest", then a "via" line for each next hop.
// - "show ip bgp summary", the same table on both; the last column is a state, or the number of
//   prefixes received once the session is Established.
// - "show ip ospf neighbor": IOS counts the dead time down, NX-OS shows how long it has been up.
// - IOS "show interfaces status" and NX-OS "show interface brief".
// IPv6 routes on IOS, OSPFv3, the "ip interface brief" tables, NX-OS "show interface status" and
// IOS "show interfaces description" follow the forms the open source ntc-templates read, or the
// IPv4 form next to them, as no sample was found in the documents above. So do the headings of
// "show ospfv3 neighbor". "show interface brief" was also read from a capture of a Nexus 7000 that
// a user posted in the Cisco community.
import { isNoise } from '../diff';
import { type Family, formatAddress, parseAddress } from '../ip';
import { type LanLine, lanReader } from './lan';

export type Kind = 'route4' | 'route6' | 'bgp' | 'ospf' | 'ospf3' | 'status' | 'brief' | 'ip' | 'ip6' | 'description' | 'channel' | 'vpc' | 'hsrp' | 'vrrp' | 'cdp' | 'lldp';
export type Format = 'ios' | 'nxos';
export type Field = [label: string, value: string];

export interface Item {
	name: string;
	// What is compared. Ages, timers and message counters are left out here.
	fields: Field[];
	// Whether the neighbor or interface is up, where the output says so.
	up?: boolean;
	// How long it has been up, in seconds and as written.
	uptime?: { seconds: number; text: string };
	// A route with its parts kept apart, for the route lookup.
	route?: RouteEntry;
	run: Run;
}

export interface Hop {
	// The next hop, and the VRF it is looked up in where the line names one ('' for the default).
	address: string | null;
	vrf: string | null;
	port: string | null;
	// "is directly connected" and "is a summary" on IOS.
	form: 'connected' | 'summary' | null;
	// NX-OS marks the unicast next hops in use with one "*"; every one IOS lists is in use.
	best: boolean;
	metric: string | null;
	// The words left: "receive", "ospf-1", "intra".
	words: string[];
	line: number;
}

export interface RouteEntry {
	family: Family;
	value: bigint;
	length: number;
	// The letters before an IOS route: "O E2", "S*".
	code: string | null;
	hops: Hop[];
	// How many unicast next hops an NX-OS prefix line says there are.
	says: number | null;
	line: number;
	lastLine: number;
}

// What a route table says about itself, and its lines that could not be read.
export type RouteFact = { run: Run; line: number } & (
	| { kind: 'heading' }
	// "10.0.0.0/8 is variably subnetted, 9 subnets"; without a network, all routes of the table.
	| { kind: 'count'; network: bigint | null; says: number }
	| { kind: 'gateway'; address: string | null; network: string | null }
	// The output ended at the pager.
	| { kind: 'cut' }
	// `under`: the route the line came after.
	| { kind: 'unread'; text: string; under: RouteEntry | null }
);

// One command and its output. Text before the first command is a run without one.
export interface Run {
	device: string | null;
	command: string | null;
	line: number;
	// Lines of output that no table took, other than blank ones.
	other: number;
	tables: Set<ShowTable>;
}

export interface ShowTable {
	kind: Kind;
	// The VRF, address family or OSPF process; null when the output does not say.
	scope: string | null;
	device: string | null;
	format: Format;
	items: Map<string, Item>;
	runs: Set<Run>;
	// The same command was run again, so its first output was dropped.
	rerun: boolean;
	// Entries whose name came before in the same output. Each is kept, with a number.
	repeated: number;
	facts: RouteFact[];
}

export interface Reading {
	tables: ShowTable[];
	runs: Run[];
	// Line numbers, from 1, that were read into a table or say nothing on their own.
	read: Set<number>;
	// Where a line has text its owner wrote, such as the description of an interface: from and to.
	texts: Map<number, [number, number]>;
	// The lines read by lan.ts, with the names and models in them.
	lan: Map<number, LanLine>;
}

const V4 = String.raw`\d{1,3}(?:\.\d{1,3}){3}`;
const ADDRESS = String.raw`(?:${V4}|[0-9A-Fa-f]*:[0-9A-Fa-f:]*(?:${V4})?)`;

const PROMPT = /^([\w.\-:/@]+(?:\([\w.\-/]+\))?)[#>]\s*(.*)$/;
const SHOW = /^(?:do\s+)?(sh(?:o|ow)?\s+\S.*)$/i;
const MORE = /^\s*(?:-{1,2}\s?more\s?-{1,2}(?:\s*\(\d+%\))?|<-+ more -+>)\s*/i;
// Colors and cursor moves that a terminal log can hold, around the pager for one.
const ESCAPES = /\x1b\[[0-9;?]*[A-Za-z]/g;

// "00:12:33", "2d03h", "5w2d", "never": how long, never what.
const AGE = /^(?:\d+:\d{2}:\d{2}|(?:\d+[ywdhms])+|\d+\.\d+|never)$/;
const UNIT = { y: 31_536_000, w: 604_800, d: 86_400, h: 3600, m: 60, s: 1 };

export function ageSeconds(text: string): number | null {
	const clock = text.match(/^(\d+):(\d{2}):(\d{2})$/);
	if (clock) return Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
	if (!/^(?:\d+[ywdhms])+$/.test(text)) return null;
	return [...text.matchAll(/(\d+)([ywdhms])/g)].reduce((sum, [, n, unit]) => sum + Number(n) * UNIT[unit as keyof typeof UNIT], 0);
}

const uptimeOf = (text: string) => {
	const seconds = ageSeconds(text);
	return seconds === null ? undefined : { seconds, text };
};

// A keyword and its short form: "sh" and "show". What a digit tells apart is another word: "ip" is
// not short for "ipv6", nor "ospf" for "ospfv3".
const sameKeyword = (a: string, b: string) => {
	if (a === b) return true;
	if (a[0]?.toLowerCase() !== b[0]?.toLowerCase()) return false;
	const [short, long] = a.length < b.length ? [a.toLowerCase(), b.toLowerCase()] : [b.toLowerCase(), a.toLowerCase()];
	return (long.startsWith(short) && (long === short || !/\d/.test(long)));
};

const commandWords = new Map<string, string[]>();
function wordsOf(command: string): string[] {
	let words = commandWords.get(command);
	if (!words) commandWords.set(command, (words = command.trim().replace(/\s*\|\s*/g, ' | ').split(/\s+/)));
	return words;
}

// Two ways to type one command: "sh ip ro" and "show ip route". The name of a VRF and the text of a
// filter have no short form: "vrf A" is not "vrf AB".
export function sameCommand(a: string | null, b: string | null): boolean {
	if (a === null || b === null) return a === b;
	const [left, right] = [wordsOf(a), wordsOf(b)];
	if (left.length !== right.length) return false;
	const filter = left.indexOf('|');
	return (
		filter === right.indexOf('|') &&
		left.every((word, i) => {
			const literal = /^vrf$/i.test(left[i - 1] ?? '') || (filter >= 0 && i > filter + 1);
			return literal ? word === right[i] : sameKeyword(word, right[i]);
		})
	);
}

const canonical = (text: string) => {
	const address = parseAddress(text);
	return address && formatAddress(address.value, address.family);
};

const vrfName = (name: string) => (name === 'default' ? '' : `VRF ${name}`);

// "vrf BLUE" in a command, for output that does not repeat it.
const commandVrf = (command: string | null) => {
	const name = command?.match(/\svrf\s+(\S+)/i)?.[1];
	return name && name !== 'all' && name !== '*' ? vrfName(name) : '';
};

// The address family a BGP summary command asks for, as the output of others writes it.
function commandFamily(command: string | null): string | null {
	if (!command || !/\bbgp\b/i.test(command)) return null;
	const words = command.toLowerCase().split(/\s+/);
	const family = words.find((word) => /^(ipv[46]|vpnv[46]|l2vpn)$/.test(word)) ?? 'ipv4';
	const name = { ipv4: 'IPv4', ipv6: 'IPv6', vpnv4: 'VPNv4', vpnv6: 'VPNv6', l2vpn: 'L2VPN' }[family];
	if (family === 'l2vpn') return `${name} ${words.includes('vpls') ? 'VPLS' : 'EVPN'}`;
	return `${name} ${words.some((word) => word.length > 1 && 'multicast'.startsWith(word)) ? 'Multicast' : 'Unicast'}`;
}

// "VPNv4 unicast" and "L2VPN E-VPN" in some versions are "VPNv4 Unicast" and "L2VPN EVPN" in others.
const familyName = (text: string) =>
	text
		.trim()
		.replace(/\be-?vpn\b/i, 'EVPN')
		.replace(/\b(uni|multi)cast\b/i, (word) => word[0].toUpperCase() + word.slice(1).toLowerCase());

const scopeOf = (...parts: string[]) => parts.filter(Boolean).join(', ');

// Text between commas, without the ages.
const parts = (text: string) =>
	text
		.split(',')
		.map((part) => part.trim())
		.filter((part) => part && !AGE.test(part));

const BGP_COUNTERS =
	/^(?:BGP (?:table version|using|activity|attribute|community|AS-path|route-map|extended)|Bitfield cache|Dampening|\d+ (?:network|networks|path|multipath|received|identical|BGP)\b|.*\bbytes of memory$|\d+\/\d+ )/i;

const HEAD = {
	bgp: /^Neighbor\s+V\s+AS\s+MsgRcvd\s+MsgSent\s+TblVer\s+InQ\s+OutQ\s+Up\/Down\s+State\/PfxRcd$/i,
	ospf: /^Neighbor ID\s+Pri\s+State\s+(Dead|Up) Time\s+(Address|Interface ID)\s+Interface$/i,
	status: /^Port\s+Name\s+Status\s+Vlan\s+Duplex\s+Speed\s+Type$/i,
	ip: /^Interface\s+IP-Address\s+OK\?\s+Method\s+Status\s+Protocol$/i,
	ipNx: /^Interface\s+IP Address\s+Interface Status$/i,
	description: /^Interface\s+Status\s+Protocol\s+Description$/i,
	mgmt: /^Port\s+VRF\s+Status\s+IP Address\s+Speed\s+MTU$/i,
	eth: /^(?:Ethernet|Port-channel)\s+VLAN\S*\s+(?:Encap\s+)?Type\s+Mode\s+Status\s+Reason\s+Speed\s+(?:Port|Protocol)$/i,
	svi: /^Interface\s+Secondary VLAN\(Type\)\s+Status\s+Reason$/i,
	loopback: /^Interface\s+Status\s+Description$/i,
};

const IOS_ROUTE = new RegExp(String.raw`^([A-Za-z][A-Za-z0-9*%+& ]{0,12}?)\s+(${ADDRESS})(?:\/(\d{1,3}))?(?:\s+(.*))?$`);
const NX_ROUTE = new RegExp(String.raw`^(${ADDRESS})\/(\d{1,3}), ubest\/mbest: (\d+)\/\d+\b.*$`);
// A line of the route table that starts another route, whether or not it can be read.
const OTHER_ROUTE = new RegExp(String.raw`^(?:[A-Za-z][A-Za-z0-9*%+& ]{0,12}?\s+${ADDRESS}(?:[/\s]|$)|${ADDRESS}\/\d)`);
// The neighbor can be a link-local address with its interface, so any word is taken here.
const BGP_ROW = /^\*?(\S+)\s+\d\s+([\d.]+)\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+(\S+)\s+(\S.*)$/;
const BGP_START = /^\*?\S+(?:\s+\d\s+[\d.]+)?$/;
const OSPF_ROW = new RegExp(String.raw`^(${V4})\s+(\d+)\s+([A-Z0-9]+)\/\s*(\S+)\s+(\S+)\s+(\S+)\s+(\S+)$`);
const STATUS_WORD = 'connected|notconnect|notconnec|disabled|err-disabled|inactive|monitoring|suspended|suspnd|sfpAbsent|xcvrAbsen|noOperMem|channelDo|down|up';
const DUPLEX = /^(?:(?:a-)?(?:full|half)|auto|unknown|n\/a|--)$/i;
// Only these words, as "description [core/edge]" in a configuration has the same form.
const IPV6_BRIEF = /^(\S+)\s+\[(administratively down|up|down|deleted|reset)\/(up|down)\]$/i;

interface Route {
	table: ShowTable;
	key: string;
	name: string;
	sources: Set<string>;
	metrics: Set<string>;
	hops: Set<string>;
	entry: RouteEntry;
}

// The parts of a next hop: "10.0.0.1, 2d03h, Vlan10", "10.0.0.2%default", "Vlan10, receive".
function hopOf(words: string[], line: number): Hop {
	const hop: Hop = { address: null, vrf: null, port: null, form: null, best: true, metric: null, words: [], line };
	words.forEach((word, i) => {
		const address = i === 0 && word.match(/^([\d.]+|[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*)(?:%([^\s:]+)(?::IPv[46])?)?(?:\s+\(([^)\s:]+)[^)]*\))?$/);
		const plain = address && canonical(address[1]);
		if (plain) {
			// NX-OS writes an IPv4 tunnel end point of an IPv6 route as "::ffff:10.0.0.1".
			hop.address = plain.replace(/^::ffff:(?=\d+\.)/, '');
			const vrf = address[2] ?? address[3];
			if (vrf) hop.vrf = vrfName(vrf);
		} else if (!hop.port && /^(?!receive$)[A-Za-z][\w\-./:]*$/.test(word)) hop.port = word;
		else hop.words.push(word);
	});
	return hop;
}

const deviceOf = (prompt: RegExpMatchArray) => prompt[1].replace(/\(.*$/, '');

export const textLines = (text: string) => text.replace(/\r\n?/g, '\n').split('\n');

export function readShow(text: string): Reading {
	const tables = new Map<string, ShowTable>();
	const read = new Set<number>();
	const texts = new Map<number, [number, number]>();
	// The text stands at or after `from`.
	const keepText = (raw: string, text: string | undefined, from = 0) => {
		if (!text || text === '--') return;
		const start = raw.indexOf(text, from);
		texts.set(at, [start, start + text.length]);
	};
	// Output above the first prompt is of the same device as that prompt.
	const firstDevice = textLines(text).flatMap((line) => {
		const prompt = line.trim().match(PROMPT);
		return prompt && (!prompt[2] || SHOW.test(prompt[2])) ? [deviceOf(prompt)] : [];
	})[0];
	let run: Run = { device: firstDevice ?? null, command: null, line: 0, other: 0, tables: new Set() };
	const runs = [run];

	// What the lines being read belong to.
	let section: Kind | 'bgp-head' | null = null;
	let table: ShowTable | null = null;
	let legend = false;
	let vrf = '';
	let vrfNamed = false;
	let family: string | null = null;
	let familyFormat: Format = 'ios';
	let process = '';
	let ospfKind: 'ospf' | 'ospf3' = 'ospf';
	let neighbor: Item | null = null;
	let groupLength: string | null = null;
	let route: Route | null = null;
	// The route table being read, and the line being read.
	let routes: ShowTable | null = null;
	let at = 0;
	let pager = false;
	let ipv6Interface: Item | null = null;
	let half: { line: number; text: string } | null = null;
	let columns: 'mgmt' | 'eth' | 'svi' | 'loopback' = 'eth';
	let statusAt = -1;
	let statusIndent = 0;

	function open(kind: Kind, scope: string | null, format: Format): ShowTable {
		const id = JSON.stringify([run.device, kind, scope]);
		let found = tables.get(id);
		if (!found) tables.set(id, (found = { kind, scope, device: run.device, format, items: new Map(), runs: new Set(), rerun: false, repeated: 0, facts: [] }));
		if (!found.runs.has(run)) {
			found.runs.add(run);
			run.tables.add(found);
			if (run.line) read.add(run.line);
		}
		return found;
	}

	function put(into: ShowTable, key: string, item: Omit<Item, 'run'>): Item {
		// Twice in one output can be two things: the same neighbor address in two VRFs, for one.
		let id = key;
		let n = 1;
		while (into.items.get(id)?.run === run) id = `${key} #${++n}`;
		if (n > 1) into.repeated++;
		const kept = { ...item, name: n > 1 ? `${item.name} (entry ${n})` : item.name, run };
		into.items.set(id, kept);
		return kept;
	}

	const lanLines = new Map<number, LanLine>();
	const lan = lanReader({
		start(kind, format) {
			endRoute();
			half = null;
			routes = null;
			section = kind;
			table = open(kind, '', format);
		},
		put: (key, item) => put(table!, key, item),
		read: (line) => read.add(line),
		command: () => run.command,
		lines: lanLines,
	});
	const LAN = new Set<unknown>(['channel', 'vpc', 'hsrp', 'vrrp', 'cdp', 'lldp']);

	// When a command was run again, its earlier output is out of date, also where the last one has
	// nothing left to show. An error message is not a new output.
	function dropReruns() {
		const filled = runs.filter((each) => each.command !== null && each.tables.size);
		if (!filled.length) return;
		for (const later of runs) {
			if (later.command === null || (!later.tables.size && later.other)) continue;
			for (const earlier of filled) {
				if (earlier.line >= later.line || !earlier.tables.size || earlier.device !== later.device || !sameCommand(earlier.command, later.command)) continue;
				for (const each of earlier.tables) {
					for (const [key, item] of each.items) if (item.run === earlier) each.items.delete(key);
					each.facts = each.facts.filter((fact) => fact.run !== earlier);
					each.runs.delete(earlier);
					each.runs.add(later);
					each.rerun = true;
					later.tables.add(each);
				}
				earlier.tables.clear();
				read.add(later.line);
			}
		}
	}

	// A route is complete when the next one starts, as its next hops can take several lines.
	function endRoute() {
		if (!route) return;
		const { table: into, key, name, sources, metrics, hops, entry } = route;
		const joined = (set: Set<string>, by = ', ') => [...set].sort().join(by);
		const fields: Field[] = [['Source', joined(sources)]];
		if (metrics.size) fields.push(['Distance/metric', joined(metrics)]);
		if (hops.size) fields.push(['Next hop', joined(hops, '; ')]);
		put(into, key, { name, fields, route: entry });
		route = null;
	}

	function startRoute(address: string, length: string, source: string | null, format: Format, says: number | null = null): boolean {
		const plain = canonical(address);
		if (!plain || Number(length) > (plain.includes(':') ? 128 : 32)) return false;
		endRoute();
		const name = `${plain}/${Number(length)}`;
		const kind = plain.includes(':') ? 'route6' : 'route4';
		const { family, value } = parseAddress(plain)!;
		const entry: RouteEntry = { family, value, length: Number(length), code: source, hops: [], says, line: at, lastLine: at };
		routes = open(kind, vrf, format);
		route = { table: routes, key: name, name, sources: new Set(source ? [source] : []), metrics: new Set(), hops: new Set(), entry };
		return true;
	}

	// What follows an IOS prefix, on its line or the next.
	function iosHop(text: string): boolean {
		if (!route) return false;
		const metric = text.match(/^\[(\d+\/\d+)\](?:\s+via\s+|,\s*)?(.*)$/);
		const connected = text.match(/^is (directly connected|a summary)(?:\s+\(([^)]+)\))?(?:,\s*(.*))?$/);
		const via = text.match(/^via\s+(.+)$/);
		if (!metric && !connected && !via) return false;
		if (metric) route.metrics.add(metric[1]);
		const hop = parts(metric?.[2] ?? connected?.[3] ?? via?.[1] ?? '');
		// "[20/0], tag 64512" stands above the next hops of an IPv6 route.
		if (hop.some((word) => !/^tag \d/.test(word)) || connected) {
			const form = connected && (connected[1] === 'a summary' ? 'summary' : 'connected');
			route.entry.hops.push({ ...hopOf(hop, at), form, ...(connected?.[2] && { vrf: vrfName(connected[2]) }), metric: metric?.[1] ?? [...route.metrics][0] ?? null });
		}
		route.entry.lastLine = at;
		if (connected) hop.unshift((connected[1] === 'a summary' ? 'summary' : 'connected') + (connected[2] ? ` (${connected[2]})` : ''));
		if (hop.length) route.hops.add(hop.join(', '));
		return true;
	}

	function nxHop(text: string): boolean {
		const via = text.match(/^(\*{0,2})via\s+(.+)$/);
		if (!route || !via) return false;
		const all = parts(via[2]);
		const split = all.findIndex((part) => /^\[\d+\/\d+\]$/.test(part));
		if (split < 0) return false;
		const metric = all[split].slice(1, -1);
		const words = all.slice(split + 1);
		route.entry.hops.push({ ...hopOf(all.slice(0, split), at), best: via[1] === '*', metric, words });
		route.entry.lastLine = at;
		route.metrics.add(metric);
		route.hops.add(all.slice(0, split).join(', ') + (via[1] ? '' : ' (not best)'));
		const source = words.join(', ');
		if (source) route.sources.add(source);
		return true;
	}

	function routeLine(line: string): boolean {
		const nx = line.match(NX_ROUTE);
		if (nx) {
			section = 'route4';
			return startRoute(nx[1], nx[2], null, 'nxos', Number(nx[3]));
		}
		if (section === 'route4') {
			if (/^'.+' denotes /.test(line) || /^'%<string>'/.test(line)) return true;
			const group = line.match(/^\S+?\/(\d+) is (variably\s+)?subnetted\b/);
			if (group) {
				endRoute();
				groupLength = group[2] ? null : group[1];
				const network = parseAddress(line.split('/')[0]);
				const says = line.match(/, (\d+) subnets?\b/);
				if (network && says) routes?.facts.push({ kind: 'count', run, line: at, network: network.value, says: Number(says[1]) });
				return true;
			}
			// With the mask written out ("ip netmask-format decimal") the line is not read, and the
			// length of the group above does not hold for the routes under it.
			if (/ is (?:variably\s+)?subnetted\b/.test(line)) {
				endRoute();
				groupLength = null;
				return false;
			}
			if (route && (route.table.format === 'nxos' ? nxHop(line) : iosHop(line))) return true;
		}
		const ios = line.match(IOS_ROUTE);
		if (!ios) return false;
		const [, code, address, length = groupLength, tail = ''] = ios;
		// Without a table around it, only a whole route line counts as one.
		if (section !== 'route4' && !(ios[3] && /^(?:\[\d+\/\d+\]|is directly connected|is a summary)/.test(tail))) return false;
		if (length === null || (tail && !/^(?:\[\d+\/\d+\]|is directly connected|is a summary)/.test(tail))) return false;
		if (!startRoute(address, length, code.replace(/\s+/g, ' '), 'ios')) return false;
		section = 'route4';
		if (tail) iosHop(tail);
		return true;
	}

	function bgpRow(line: string): boolean {
		const row = line.match(BGP_ROW);
		if (!row) return false;
		const name = canonical(row[1]) ?? row[1];
		const [, , as, age, last] = row;
		const established = /^\d+$/.test(last);
		const fields: Field[] = [
			['State', established ? 'Established' : last],
			['AS', as],
		];
		if (established) fields.push(['Prefixes received', last]);
		put(table!, name, { name, fields, up: established, uptime: established ? uptimeOf(age) : undefined });
		return true;
	}

	function ospfRow(line: string): boolean {
		const row = line.match(OSPF_ROW);
		if (!row) return false;
		const [, id, priority, state, role, time, address, port] = row;
		const plain = state.replace('TWOWAY', '2WAY');
		const up = plain === 'FULL' || plain === '2WAY';
		const fields: Field[] = [
			['State', role === '-' ? plain : `${plain}/${role}`],
			['Priority', priority],
		];
		// OSPFv3 has the neighbor's interface number here, which says nothing on its own.
		if (section === 'ospf') fields.push(['Address', address]);
		neighbor = put(table!, `${id} ${port}`, { name: `${id} on ${port}`, fields, up, uptime: up && table!.format === 'nxos' ? uptimeOf(time) : undefined });
		return true;
	}

	// "show interfaces status". The name can hold spaces and any word, so the status is taken from
	// its column; a table that lost its spacing falls back to the last status word.
	function statusRow(raw: string): boolean {
		const line = raw.trimStart();
		// Some NX-OS versions leave the port out: the first word is then not one.
		if (raw.length - line.length > statusIndent + 4) return false;
		const at = statusAt - (raw.length - line.length);
		const aligned = statusAt > 0 && /\s/.test(raw[statusAt - 1] ?? '') ? [line.slice(0, at), raw.slice(statusAt)] : null;
		const loose = line.match(new RegExp(String.raw`^(\S+\s+(?:.*\s)?)((?:${STATUS_WORD})\s.*)$`));
		const port = line.match(/^\S+/)?.[0];
		// The duplex column shows whether the split is right.
		const split = [aligned, loose && [loose[1], loose[2]]].flatMap((halves) => {
			const rest = halves?.[1].trim().match(/^([A-Za-z]\S*)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s+(.*))?$/);
			return halves && rest && DUPLEX.test(rest[3]) ? [{ front: halves[0], rest }] : [];
		})[0];
		if (!split || !port || !/\d/.test(port)) return false;
		const { front, rest } = split;
		keepText(raw, front.slice(port.length).trim(), raw.length - line.length + port.length);
		const fields: Field[] = [
			['Status', rest[1]],
			['VLAN', rest[2]],
			['Duplex', rest[3]],
			['Speed', rest[4]],
			['Name', front.slice(port.length).trim()],
			['Type', rest[5]?.trim() ?? ''],
		];
		put(table!, port, { name: port, fields, up: rest[1] === 'connected' });
		return true;
	}

	function ipRow(line: string): boolean {
		const nx = line.match(/^(\S+)\s+(\S+)\s+(protocol-\S+)$/);
		if (nx) {
			put(table!, nx[1], { name: nx[1], fields: [['Status', nx[3]], ['Address', nx[2]]], up: nx[3].startsWith('protocol-up') });
			return true;
		}
		const ios = line.match(/^(\S+)\s+(\S+)\s+(YES|NO)\s+\S+\s+(administratively down|\S+)\s+(\S+)$/i);
		if (!ios) return false;
		const [, name, address, ok, status, protocol] = ios;
		const fields: Field[] = [['Status', status], ['Protocol', protocol], ['Address', address]];
		if (/^no$/i.test(ok)) fields.push(['OK?', 'NO']);
		put(table!, name, { name, fields, up: status === 'up' && protocol === 'up' });
		return true;
	}

	function descriptionRow(raw: string, line: string): boolean {
		const row = line.match(/^(\S+)\s+(admin down|\S+)\s+(up|down)(?:\s+(.*))?$/);
		if (!row) return false;
		keepText(raw, row[4], raw.trimEnd().length - (row[4]?.length ?? 0));
		put(table!, row[1], { name: row[1], fields: [['Status', row[2]], ['Protocol', row[3]], ['Description', row[4] ?? '']], up: row[2] === 'up' && row[3] === 'up' });
		return true;
	}

	// NX-OS "show interface brief": a table for each kind of interface.
	function briefRow(raw: string, line: string): boolean {
		if (/^Interface(?:\s+Ch #)?$/i.test(line)) return true;
		const row = line.match(
			{
				mgmt: /^(\S+)\s+(?<vrf>\S+)\s+(?<status>up|down)\s+(?<address>\S+)\s+(?<speed>\S+)\s+(?<mtu>\d+)$/,
				eth: /^(\S+)\s+(?<vlan>\S+)\s+\S+\s+(?<mode>\S+)\s+(?<status>up|down)\s+(?<reason>\S.*?)\s+(?<speed>\S+)\s+(?<group>\S+)$/,
				svi: /^(\S+)\s+(?<vlan>\S+)\s+(?<status>up|down)\s+(?<reason>\S.*)$/,
				loopback: /^(\S+)\s+(?<status>up|down)\s+(?<description>\S.*)$/,
			}[columns],
		);
		if (!row) return false;
		const labels = { status: 'Status', reason: 'Reason', vlan: 'VLAN', mode: 'Mode', speed: 'Speed', group: /^po/i.test(row[1]) ? 'Protocol' : 'Port channel', vrf: 'VRF', address: 'Address', mtu: 'MTU', description: 'Description' };
		const groups = row.groups!;
		keepText(raw, groups.description, raw.trimEnd().length - (groups.description?.length ?? 0));
		const fields = Object.entries(labels).flatMap(([key, label]): Field[] => (groups[key] === undefined ? [] : [[label, groups[key]]]));
		put(table!, row[1], { name: row[1], fields, up: groups.status === 'up' });
		return true;
	}

	// The lines that say which table follows. True when the line is one.
	function heading(raw: string, line: string): boolean {
		const start = (kind: Kind, scope: string | null, format: Format) => {
			endRoute();
			half = null;
			section = kind;
			table = open(kind, scope, format);
			routes = kind.startsWith('route') ? table : null;
			routes?.facts.push({ kind: 'heading', run, line: at });
			return true;
		};
		const vrfLine = line.match(/^Routing Table:\s+(\S+)$/) ?? line.match(/^IPv6 Routing Table - (?:(\S+) - )?(\d+) entr(?:y|ies)$/);
		if (vrfLine) {
			endRoute();
			vrf = vrfName(vrfLine[1] ?? 'default');
			vrfNamed = true;
			groupLength = null;
			start(line.startsWith('IPv6') ? 'route6' : 'route4', vrf, 'ios');
			section = 'route4';
			if (vrfLine[2]) routes!.facts.push({ kind: 'count', run, line: at, network: null, says: Number(vrfLine[2]) });
			return true;
		}
		if (/^Codes:.*\b(?:connected|local)\b/i.test(line)) {
			endRoute();
			if (!vrfNamed) {
				vrf = commandVrf(run.command);
				start('route4', vrf, 'ios');
			}
			vrfNamed = false;
			groupLength = null;
			section = 'route4';
			legend = true;
			return true;
		}
		// "show ip route | begin Gateway" leaves the legend out. The line itself is not read here.
		if (section !== 'route4' && /^Gateway of last resort is /i.test(line)) {
			start('route4', vrf, 'ios');
			groupLength = null;
			section = 'route4';
			return false;
		}
		const nxRoutes = line.match(/^(IP|IPv6) Rout(?:e|ing) Table for VRF "(.+)"$/);
		if (nxRoutes) {
			endRoute();
			vrf = vrfName(nxRoutes[2]);
			start(nxRoutes[1] === 'IPv6' ? 'route6' : 'route4', vrf, 'nxos');
			section = 'route4';
			return true;
		}

		const nxBgp = line.match(/^BGP summary information for VRF (\S+), address family (.+)$/);
		if (nxBgp) {
			endRoute();
			family = scopeOf(familyName(nxBgp[2]), vrfName(nxBgp[1]));
			familyFormat = 'nxos';
			// There may be no neighbor, and no table, after this line.
			open('bgp', family, 'nxos');
			section = 'bgp-head';
			return true;
		}
		const iosFamily = line.match(/^For address family: (.+)$/);
		if (iosFamily) {
			endRoute();
			family = scopeOf(familyName(iosFamily[1]), commandVrf(run.command));
			familyFormat = 'ios';
			if (/\ssu\w*/i.test(run.command ?? '')) open('bgp', family, 'ios');
			section = 'bgp-head';
			return true;
		}
		if (HEAD.bgp.test(line)) {
			const asked = commandFamily(run.command);
			start('bgp', family ?? (asked && scopeOf(asked, commandVrf(run.command))), family === null ? 'ios' : familyFormat);
			family = null;
			return true;
		}

		const nxOspf = line.match(/^OSPF(v3)? Process ID (\S+) VRF (\S+)$/);
		if (nxOspf) {
			ospfKind = nxOspf[1] ? 'ospf3' : 'ospf';
			process = scopeOf(`process ${nxOspf[2]}`, vrfName(nxOspf[3]));
			return true;
		}
		if (process && /^Total number of neighbors: \d+$/.test(line)) return start(ospfKind, process, 'nxos');
		// IOS OSPFv3 has a table for each process and address family. The line stays for the text
		// comparison, as it has the router ID.
		const iosOspf3 = line.match(/^OSPFv3 (\S+) address-family (ipv[46])(?: vrf (\S+))? \(router-id /i) ?? line.match(/^OSPFv3 Router with ID \(\S+\) \(Process ID ([^\s,)]+)()(?:,? VRF ([^\s)]+))?\)/i);
		if (iosOspf3) {
			const [, id, addresses, name] = iosOspf3;
			process = scopeOf(`process ${id}`, addresses.toLowerCase().replace('ip', 'IP'), vrfName(name ?? 'default'));
			if (/\sne\w*/i.test(run.command ?? '')) start('ospf3', process, 'ios');
			return false;
		}
		const ospf = line.match(HEAD.ospf);
		if (ospf) {
			const nxos = ospf[1].toLowerCase() === 'up';
			const v3 = ospf[2].toLowerCase() !== 'address';
			return start(v3 ? 'ospf3' : 'ospf', nxos || v3 ? process || null : '', nxos ? 'nxos' : 'ios');
		}

		if (HEAD.status.test(line)) {
			statusAt = raw.search(/\bStatus\b/i);
			statusIndent = raw.search(/\S/);
			return start('status', '', 'ios');
		}
		if (HEAD.ip.test(line)) return start('ip', '', 'ios');
		const nxIp = line.match(/^IP Interface Status for VRF "(.+)"/);
		if (nxIp) {
			vrf = vrfName(nxIp[1]);
			return start('ip', vrf, 'nxos');
		}
		if (HEAD.ipNx.test(line)) return section === 'ip' || start('ip', vrf, 'nxos');
		if (HEAD.description.test(line)) return start('description', '', 'ios');
		for (const kind of ['mgmt', 'eth', 'svi'] as const) {
			if (!HEAD[kind].test(line)) continue;
			columns = kind;
			return start('brief', '', 'nxos');
		}
		if (section === 'brief' && HEAD.loopback.test(line)) {
			columns = 'loopback';
			return true;
		}
		return false;
	}

	function row(raw: string, line: string, n: number): boolean {
		if (LAN.has(section)) return lan.row(raw, line, n);
		if (section === 'bgp-head') return BGP_COUNTERS.test(line);
		if (section === 'bgp') {
			// A long neighbor address or AS number pushes the rest of its row to the next line.
			if (half && bgpRow(`${half.text} ${line}`)) {
				read.add(half.line);
				half = null;
				return true;
			}
			half = BGP_START.test(line) ? { line: n, text: line } : null;
			return bgpRow(line);
		}
		if (section === 'ospf' || section === 'ospf3') {
			const address = line.match(/^Neighbor address\s+(\S+)$/i)?.[1];
			if (!address || !neighbor) return ospfRow(line);
			neighbor.fields.push(['Address', canonical(address) ?? address]);
			neighbor = null;
			return true;
		}
		if (section === 'status') return statusRow(raw);
		if (section === 'ip') return ipRow(line);
		if (section === 'description') return descriptionRow(raw, line);
		if (section === 'brief') return briefRow(raw, line);

		const brief = line.match(IPV6_BRIEF);
		if (brief) {
			const [, name, status, protocol] = brief;
			section = 'ip6';
			table = open('ip6', '', 'ios');
			ipv6Interface = put(table, name, { name, fields: [['Status', status], ['Protocol', protocol], ['Address', '']], up: status === 'up' && protocol === 'up' });
			return true;
		}
		if (section === 'ip6' && ipv6Interface) {
			const address = canonical(line) ?? line.match(/^(unassigned|unnumbered.*)$/i)?.[1];
			if (!address) return false;
			const field = ipv6Interface.fields[2];
			field[1] = [...(field[1] ? field[1].split(', ') : []), address].sort().join(', ');
			return true;
		}
		return routeLine(line);
	}

	textLines(text).forEach((written, i) => {
		const n = i + 1;
		at = n;
		const plain = written.replace(ESCAPES, '').replace(/\x08/g, '');
		const raw = plain.replace(MORE, '');
		const line = raw.trim();
		if (raw !== plain) pager = true;

		const prompt = line.match(PROMPT);
		// After a prompt any command starts a new output; without one, only "show" is told from text.
		const command = (prompt ? prompt[2] : line).match(SHOW)?.[1] ?? prompt?.[2];
		if (command !== undefined) {
			endRoute();
			if (pager) routes?.facts.push({ kind: 'cut', run, line: n });
			pager = false;
			routes = null;
			section = null;
			table = null;
			legend = false;
			vrf = '';
			vrfNamed = false;
			family = null;
			process = '';
			neighbor = null;
			groupLength = null;
			half = null;
			lan.reset();
			if (command) {
				run = { device: prompt ? deviceOf(prompt) : run.device, command, line: n, other: 0, tables: new Set() };
				runs.push(run);
				vrf = commandVrf(command);
			} else read.add(n);
			return;
		}
		if (!line) {
			legend = false;
			if (section || written) read.add(n);
			return;
		}
		pager = false;
		if (isNoise(line)) {
			if (section) read.add(n);
			return;
		}
		// "E1 - OSPF external type 1": the legend runs up to the first line of another form. IOS leaves
		// no blank line after it in the IPv6 table.
		legend &&= / - /.test(line);
		if (legend || heading(raw, line) || lan.heading(raw, line, n) || (section && /^-{5,}$/.test(line)) || row(raw, line, n)) {
			if (!/^BGP router identifier/.test(line)) read.add(n);
			return;
		}
		// The counters under this line belong to the summary; the line itself has the local AS.
		if (/^BGP router identifier/.test(line)) section = 'bgp-head';
		run.other++;
		if (section === 'route4' && routes) {
			const gateway = line.match(/^Gateway of last resort is (?:not set|(\S+) to network (\S+))$/i);
			routes.facts.push(gateway ? { kind: 'gateway', run, line: n, address: gateway[1] ?? null, network: gateway[2] ?? null } : { kind: 'unread', run, line: n, text: line, under: route?.entry ?? null });
		}
		// The next hops under a route that was not read are not those of the route above it.
		if (OTHER_ROUTE.test(line)) endRoute();
	});
	endRoute();
	if (pager) (routes as ShowTable | null)?.facts.push({ kind: 'cut', run, line: at });
	dropReruns();
	return { tables: [...tables.values()], runs, read, texts, lan: lanLines };
}
