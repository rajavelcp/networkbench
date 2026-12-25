// Finds the route an address takes in pasted "show ip route" output, as the device would: the
// longest prefix that holds the address, then its next hops, each followed through the table until
// it ends at an interface, at Null0 or outside the paste.
//
// The table is read by src/lib/show/parse.ts. What this file adds is caution: a paste can be
// filtered, cut or hold a line that was not read, and then a longer match may be missing. Every
// sign of that which could change this answer makes it "not certain" (`doubts`).
//
// Rules, from the documents in src/data/sources.ts: the longest prefix wins whatever its
// distance (Cisco 8651); a default set with "ip default-network" is the gateway of last resort
// without a 0.0.0.0/0 route (Cisco 16448). None was checked on a device.
import { listed, numbered, pluralCount } from '../format';
import { type Family, bitsOf, formatAddress, parseAddress } from '../ip';
import { type Hop, type Reading, type RouteEntry, type RouteFact, type ShowTable, readShow } from '../show/parse';
import { codeWords, plainCode } from './words';

export interface LookupRequest {
	text: string;
	address: string;
	// The id of one of the result's tables; the first when it is not there.
	table: string;
}

export type Verdict = 'forward' | 'connected' | 'own' | 'drop' | 'none' | 'unknown';

// One way a packet can leave: the next hop and interface it ends at, or why it ends there.
export interface Path {
	end: 'port' | 'drop' | 'unknown';
	nextHop: string | null;
	port: string | null;
	// The look-ups after the first: "10.255.0.3 takes 10.255.0.3/32".
	through: string[];
	// Why the end is not known.
	reason: string;
	lines: number[];
}

export interface Row {
	prefix: string;
	source: string;
	hops: string[];
	used: boolean;
	result: string;
	line: number;
}

export interface Lookup {
	kind: 'looked-up';
	tables: { id: string; label: string }[];
	table: string;
	routes: number;
	// Missing while there is no address to look up.
	answer: Answer | null;
	// What is wrong with the address, or why it is not looked up.
	message: string;
}

export interface Answer {
	address: string;
	verdict: Verdict;
	// False when something in the paste could make the answer another one.
	sure: boolean;
	headline: string;
	paths: Path[];
	// How the answer was reached, a sentence each.
	why: string[];
	// What could make it another answer; empty when `sure`, unless the verdict is "unknown".
	doubts: string[];
	notes: string[];
	rows: Row[];
}

export type LookupResult = Lookup | { kind: 'error'; message: string };

type Named = RouteEntry & { name: string };

interface Table {
	id: string;
	label: string;
	device: string | null;
	scope: string;
	4?: ShowTable;
	6?: ShowTable;
}

// More paths than this are counted, not followed.
const MAX_PATHS = 64;

const maskOf = (length: number, bits: number) => ((1n << BigInt(length)) - 1n) << BigInt(bits - length);
const holds = (route: { value: bigint; length: number }, address: bigint, family: Family) => {
	const mask = maskOf(route.length, bitsOf(family));
	return (route.value & mask) === (address & mask);
};

const sorted = new WeakMap<ShowTable, Named[]>();
// The routes of a table, longest prefix first.
function routesOf(table: ShowTable): Named[] {
	let routes = sorted.get(table);
	if (!routes) {
		routes = [...table.items.values()].flatMap((item) => (item.route ? [{ ...item.route, name: `${formatAddress(item.route.value, item.route.family)}/${item.route.length}` }] : []));
		sorted.set(table, routes.sort((a, b) => b.length - a.length));
	}
	return routes;
}

const covering = (table: ShowTable, address: bigint, family: Family) => routesOf(table).filter((route) => holds(route, address, family));

// --- What could be missing from the paste

// What was asked for after "show ip route", when that is less than the whole table: "ospf",
// "| include 10.1". A VRF is another table, not less of one.
export function filterOf(command: string): string {
	const words = command.trim().replace(/\s*\|\s*/g, ' | ').split(/\s+/);
	const at = words.findIndex((word, i) => i > 0 && /^ro\w*$/i.test(word) && ('route'.startsWith(word.toLowerCase()) || 'routing'.startsWith(word.toLowerCase())));
	if (at < 0) return '';
	return words
		.slice(at + 1)
		.join(' ')
		.replace(/\bvrf \S+/i, '')
		.replace(/\bdetail\b/i, '')
		.replace(/\| (?:no-more|nom?)\b/i, '')
		.replace(/\| b\w* gateway\b.*$/i, '')
		.trim()
		.replace(/\s+/g, ' ');
}

const classfulLength = (network: bigint) => (network >> 31n === 0n ? 8 : network >> 30n === 2n ? 16 : 24);

const V4 = String.raw`\d{1,3}(?:\.\d{1,3}){3}`;
const UNREAD_ROUTE = new RegExp(String.raw`^(?:[A-Za-z][A-Za-z0-9*%+&> ]{0,12}?\s+)?(${V4}|[0-9A-Fa-f]*:[0-9A-Fa-f:.]+)(?:\/(\d{1,3})|\s+(${V4}))?(?=[\s,]|$)`);

// The prefix at the start of a line that could not be read; without a length when it has none.
function prefixIn(text: string) {
	const match = text.match(UNREAD_ROUTE);
	const address = match && parseAddress(match[1]);
	if (!match || !address) return null;
	let length = match[2] === undefined ? null : Number(match[2]);
	if (match[3]) {
		const mask = parseAddress(match[3])?.value ?? 0n;
		const bits = mask.toString(2).padStart(32, '0');
		if (/^1*0*$/.test(bits)) length = bits.replace(/0/g, '').length;
	}
	return length !== null && length > bitsOf(address.family) ? null : { ...address, length };
}

// A log message the console printed between the lines.
const LOG = /%[A-Z][\w-]*-\d-\w+:/;

const quoted = (text: string) => `“${text.length > 60 ? `${text.slice(0, 57)}…` : text}”`;

const isConnected = ({ code, hops }: RouteEntry) =>
	code !== null ? /^(?:C|LC)$/.test(plainCode(code)) : hops.some((hop) => hop.words.includes('direct'));

// Why a longer match than `best` may be missing from the table, one sentence each.
function doubtsOf(table: ShowTable, address: bigint, family: Family, best: Named | undefined): string[] {
	const bits = bitsOf(family);
	const length = best?.length ?? -1;
	if (length === bits) return [];
	const doubts: string[] = [];
	const facts = <K extends RouteFact['kind']>(kind: K) => table.facts.filter((fact): fact is Extract<RouteFact, { kind: K }> => fact.kind === kind);

	for (const { text, line } of facts('unread')) {
		const prefix = prefixIn(text);
		if (!prefix || prefix.family !== family || / is (?:variably\s+)?subnetted/.test(text)) continue;
		// Without a length it can be any subnet of its network.
		const covers =
			prefix.length === null
				? family === 4 && holds({ value: prefix.value, length: classfulLength(prefix.value) }, address, family)
				: prefix.length >= length && holds({ value: prefix.value, length: prefix.length }, address, family);
		if (covers)
			doubts.push(`Line ${line} looks like a route for this address and could not be read: ${quoted(text)}.`);
	}

	const commands = [...table.runs].map((run) => run.command);
	const filters = commands.map((command) => (command === null ? '' : filterOf(command)));
	const asked = filters.length > 0 && filters.every(Boolean) ? filters[0] : '';
	// NX-OS answers "show ip route 10.1.1.1" with the route that address takes.
	const own = parseAddress(asked.split(' ')[0]);
	if (asked && !(table.format === 'nxos' && own?.value === address && own.family === family && !asked.includes(' ')))
		doubts.push(`The output is of ${quoted(commands.find(Boolean)!)}, which leaves routes out. Paste the whole table.`);
	if (facts('cut').length) doubts.push('The output stops at “--More--”, so the rest of the table is missing.');

	const counts = new Map(facts('count').map((fact) => [fact.network, fact]));
	for (const { network, says, line } of counts.values()) {
		const block = network === null ? null : { value: network, length: classfulLength(network) };
		if (block && (block.length < 0 || !holds(block, address, family))) continue;
		const shown = routesOf(table).filter((route) => !block || (route.length >= block.length && holds(block, route.value, family))).length;
		if (shown < says) doubts.push(`Line ${line} says there are ${says} routes${block ? ` in ${formatAddress(block.value, 4)}/${block.length}` : ''}, and the paste has ${shown}.`);
	}
	if (!doubts.length && !facts('heading').length) doubts.push('The heading of the table is not in the paste, so routes above the first line may be missing.');
	const gateway = facts('gateway').at(-1);
	if (!doubts.length && gateway?.network === '0.0.0.0' && !routesOf(table).some((route) => route.length === 0))
		doubts.push(`Line ${gateway.line} names a default route, and the paste does not hold it. The output may be filtered.`);
	if (!doubts.length && routesOf(table).length && !routesOf(table).some(isConnected))
		doubts.push('The table has no connected route, which a whole table nearly always has. The output may be filtered.');
	return doubts;
}

// --- Following the next hops

const SELF = ['local', 'hsrp', 'vrrp', 'glbp', 'receive'];
const isLoopback = (port: string | null) => /^lo/i.test(port ?? '');
// The /32 of a loopback has no local route of its own on IOS: it is a connected one.
const isOwn = (route: RouteEntry) =>
	route.length === bitsOf(route.family) &&
	((route.code !== null && plainCode(route.code) === 'L') || route.hops.some((hop) => SELF.includes(hop.words[0]) || (isConnected(route) && isLoopback(hop.port))));
// Where a device asks for the address itself on the link, with ARP or neighbor discovery.
const isEthernet = (port: string | null) => /ethernet|gig|vlan|bdi|port-channel|^(?:eth?|po)\d/i.test(port ?? '');
const isNull = (port: string | null) => /^null\d*$/i.test(port ?? '');

export const hopText = (hop: Hop): string => {
	const vrf = hop.vrf === null ? '' : ` (${hop.vrf || 'default VRF'})`;
	const target = hop.address ? [hop.address + vrf, hop.port].filter(Boolean).join(', ') : `${hop.port ?? (hop.words.join(', ') || 'not given')}${vrf}`;
	return hop.form === 'connected' ? `connected, ${target}` : hop.form === 'summary' ? `summary, ${target}` : hop.best ? target : `${target} (not in use)`;
};

const sourceOf = (route: RouteEntry) => {
	const metric = [...new Set(route.hops.flatMap((hop) => hop.metric ?? []))].join(', ');
	const words = route.code !== null ? codeWords(route.code) : [...new Set(route.hops.flatMap((hop) => hop.words[0] ?? []))].join(', ');
	return `${words}${metric ? ` [${metric}]` : ''}`;
};

interface Trace {
	paths: Path[];
	doubts: Set<string>;
	notes: Set<string>;
	more: boolean;
}

function follow(tables: Table[], table: Table, route: Named, target: string, trace: Trace, through: string[], lines: number[], seen: string[]) {
	const end = (path: Partial<Path> & Pick<Path, 'end'>) => {
		if (trace.paths.length >= MAX_PATHS) trace.more = true;
		else trace.paths.push({ nextHop: null, port: null, through, reason: '', lines, ...path });
	};
	const used = route.hops.filter((hop) => hop.best);
	if (!used.length)
		return end({ end: 'unknown', reason: route.hops.length ? `No next hop of ${route.name} is marked as in use.` : `The next hop of ${route.name} (line ${route.line}) is not in the paste.` });
	if (route.says !== null && route.says > used.length) trace.doubts.add(`Line ${route.line} says ${route.name} has ${pluralCount(route.says, 'next hop')} in use, and the paste has ${used.length}.`);
	const facts = table[route.family]?.facts ?? [];
	for (const fact of facts) {
		if (fact.kind === 'unread' && !LOG.test(fact.text) && fact.under?.line === route.line && !prefixIn(fact.text) && (fact.line === route.lastLine + 1 || /\bvia\s/.test(fact.text)))
			trace.doubts.add(`Line ${fact.line}, right after ${route.name}, could not be read: ${quoted(fact.text)}. It may be part of this route.`);
	}

	for (const hop of used) {
		if (isNull(hop.port)) {
			end({ end: 'drop', port: hop.port });
			continue;
		}
		if (hop.port) {
			end({ end: 'port', nextHop: hop.address && !isConnected(route) ? hop.address : target, port: hop.port });
			continue;
		}
		if (!hop.address) {
			end({ end: 'unknown', reason: `Line ${hop.line} does not name a next hop this tool can follow: ${quoted(hop.words.join(', '))}.` });
			continue;
		}
		const { family, value } = parseAddress(hop.address)!;
		const next = hop.vrf === null ? table : tables.find((each) => each.device === table.device && each.scope === hop.vrf);
		const inside = next?.[family];
		const where = hop.vrf === null ? '' : ` of ${hop.vrf || 'the default VRF'}`;
		if (!next || !inside) {
			end({ end: 'unknown', nextHop: hop.address, reason: `${hop.address} is looked up in the ${family === 6 ? 'IPv6' : 'IPv4'} table${where}, which is not in the paste.` });
			continue;
		}
		const [found, twin] = covering(inside, value, family);
		if (!found) {
			end({ end: 'unknown', nextHop: hop.address, reason: `The paste has no route${where && ` in the table${where}`} to the next hop ${hop.address}.` });
			continue;
		}
		const id = `${next.id} ${found.name}`;
		if (seen.includes(id)) {
			end({ end: 'unknown', nextHop: hop.address, reason: `The next hop ${hop.address} leads back to ${found.name}, a route this lookup already used. The route to it is probably missing from the paste.` });
			continue;
		}
		if (twin?.name === found.name && differ(found, twin)) {
			end({ end: 'unknown', nextHop: hop.address, reason: `The paste lists ${found.name}, the route to ${hop.address}, more than once, with different next hops.` });
			continue;
		}
		if (isOwn(found)) {
			end({ end: 'unknown', nextHop: hop.address, reason: `The next hop ${hop.address} is an address of the device itself (line ${found.line}).` });
			continue;
		}
		for (const doubt of doubtsOf(inside, value, family, found)) trace.doubts.add(`For the next hop ${hop.address}: ${doubt}`);
		if (!found.length) trace.notes.add(`The next hop ${hop.address} is itself reached only through the default route.`);
		follow(tables, next, found, hop.address, trace, [...through, `${hop.address} takes ${found.name}${where && ` in the table${where}`}`], [...lines, found.line], [...seen, id]);
	}
}

const hopKey = (route: RouteEntry) => route.hops.filter((hop) => hop.best).map(hopText).sort().join('; ');
const differ = (a: RouteEntry, b: RouteEntry) => hopKey(a) !== hopKey(b);

// --- The answer

// Addresses the route table does not decide for.
function notRouted(value: bigint, family: Family): string {
	if (family === 4) {
		if (value >> 28n === 14n) return 'is a multicast address. Multicast is forwarded by the multicast table (show ip mroute), not by this one.';
		if (value >> 24n === 127n) return 'is a loopback address, which never leaves the device it is used on.';
		if (value === 0xffffffffn) return 'is the local broadcast address, which a router does not forward.';
		if (value === 0n) return 'is the unspecified address, not a destination.';
		return '';
	}
	if (value >> 120n === 0xffn) return 'is a multicast address. Multicast is forwarded by the multicast table, not by this one.';
	if (value >> 118n === 0x3fan) return 'is a link-local address. It is only valid on one link, so no route is looked up for it.';
	if (value === 1n) return 'is the loopback address, which never leaves the device it is used on.';
	if (value === 0n) return 'is the unspecified address, not a destination.';
	return '';
}

const outOf = ({ nextHop, port }: Path, address: string) => (nextHop && nextHop !== address ? `to ${nextHop}${port ? ` out ${port}` : ''}` : `out ${port}`);

function answer(tables: Table[], table: Table, shown: ShowTable, address: string, value: bigint, family: Family): Answer {
	const found = covering(shown, value, family);
	const best = found[0];
	const gateway = shown.facts.filter((fact) => fact.kind === 'gateway').at(-1);
	const trace: Trace = { paths: [], doubts: new Set(doubtsOf(shown, value, family, best)), notes: new Set(), more: false };
	const why: string[] = [];
	const total = routesOf(shown).length;
	const twins = found.filter((route) => route.name === best?.name);
	const rows = found.map((route): Row => {
		const used = route.length === best.length;
		return {
			prefix: route.name,
			source: sourceOf(route),
			hops: route.hops.map(hopText),
			used,
			result: used ? (twins.length > 1 ? 'Longest match, listed more than once' : 'Used: the longest match') : `Not used: /${route.length} is shorter than /${best.length}`,
			line: route.line,
		};
	});
	const done = (verdict: Verdict, headline: string): Answer => ({
		address,
		verdict,
		sure: verdict !== 'unknown' && !trace.doubts.size,
		headline,
		paths: trace.paths,
		why: [...new Set(why)],
		doubts: [...trace.doubts],
		notes: [...trace.notes],
		rows,
	});

	if (!best) {
		// "ip default-network": the default is another network's gateway, and there may be no 0.0.0.0/0.
		if (family === 4 && gateway?.kind === 'gateway' && gateway.address && gateway.network !== '0.0.0.0') {
			const to = parseAddress(gateway.address);
			if (to) {
				why.push(`No route covers ${address}, so it takes the gateway of last resort, ${gateway.address}, which this device takes from network ${gateway.network} (line ${gateway.line}).`);
				const hop: Hop = { address: gateway.address, vrf: null, port: null, form: null, best: true, metric: null, words: [], line: gateway.line };
				follow(tables, table, { family: 4, value: 0n, length: 0, code: '', hops: [hop], says: null, line: gateway.line, lastLine: gateway.line, name: 'the gateway of last resort' }, address, trace, [], [gateway.line], []);
				return done('forward', `${address} takes the gateway of last resort, ${gateway.address}.`);
			}
		}
		why.push(total ? `No route in this table (${total.toLocaleString('en')} read) holds ${address}, and there is no default route in it.` : 'The paste has no route in this table.');
		if (trace.doubts.size) return done('unknown', `No route in this paste holds ${address}, but routes may be missing from it.`);
		why.push('Without a route the device drops the packet.');
		return done('none', `${address} has no route, so the device drops it.`);
	}

	const shorter = found.filter((route) => route.length < best.length);
	why.push(
		shorter.length
			? `${found.length} of the ${pluralCount(total, 'route')} in this table hold ${address}. The one with the longest prefix is used: ${best.name}.`
			: total === 1
				? `The only route in this table, ${best.name}, holds ${address}.`
				: `Of the ${pluralCount(total, 'route')} in this table, only ${best.name} holds ${address}.`,
	);
	const distance = (route: RouteEntry) => Number(route.hops[0]?.metric?.split('/')[0] ?? NaN);
	const nearer = shorter.find((route) => route.length > 0 && distance(route) < distance(best));
	if (nearer) why.push(`${nearer.name} has a lower administrative distance (${distance(nearer)}, not ${distance(best)}), but distance only decides between routes to the same prefix.`);

	if (twins.length > 1) {
		if (twins.some((route) => differ(route, best))) {
			trace.doubts.add(`The paste lists ${best.name} more than once (${numbered('line', twins.map((route) => route.line).sort((a, b) => a - b))}), with different next hops. If it holds two outputs, keep one.`);
			return done('unknown', `Cannot tell which way ${address} goes: ${best.name} is listed more than once.`);
		}
		trace.notes.add(`The paste lists ${best.name} more than once, with the same next hops. If it holds two outputs, keep one.`);
	}

	const first = best.hops.find((hop) => hop.best);
	if (isOwn(best)) {
		const shared = best.code === null && first && ['hsrp', 'vrrp', 'glbp'].includes(first.words[0]);
		return done('own', shared ? `${address} is a virtual address (${first.words[0].toUpperCase()}) on ${first.port}.` : `${address} is an address of the device itself${first?.port ? `, on ${first.port}` : ''}.`);
	}

	if (best.length === bitsOf(family) && first?.words[0] === 'broadcast') return done('connected', `${address} is a broadcast address${first.port ? ` on ${first.port}` : ''}, not a host.`);

	follow(tables, table, best, address, trace, [], [best.line], [`${table.id} ${best.name}`]);
	const paths = trace.paths;
	const ports = paths.filter((path) => path.end === 'port');
	const drops = paths.filter((path) => path.end === 'drop');
	if (trace.more) trace.notes.add(`Only the first ${MAX_PATHS} paths are shown.`);

	if (drops.length && drops.length === paths.length) {
		const summary = best.hops.some((hop) => hop.form === 'summary');
		why.push(
			paths[0].through.length
				? 'The next hop ends at Null0, so the device drops the packet.'
				: `${best.name} points to Null0${summary ? ', as a summary does for the addresses it has no longer route for' : ''}, so the device drops the packet.${shorter.length ? ` It does not go on to ${shorter[0].name}.` : ''}`,
		);
		return done('drop', `${address} takes ${best.name}, which drops it (Null0).`);
	}
	if (!ports.length) {
		why.push(...new Set(paths.flatMap((path) => path.reason || [])));
		return done('unknown', `${address} takes ${best.name}, but the paste does not say where that leads.`);
	}
	for (const { reason } of paths) if (reason) trace.doubts.add(reason);

	if (isConnected(best)) {
		why.push(`The subnet is connected, so there is no next hop: the packet goes to ${address} itself${isEthernet(ports[0].port) ? `, found with ${family === 4 ? 'ARP' : 'neighbor discovery'}` : ''}.`);
		if (isLoopback(ports[0].port)) trace.notes.add(`${ports[0].port} is a loopback interface, so no other device is on this subnet.`);
		if (family === 4 && best.length < 31) {
			const host = value & ~maskOf(best.length, 32) & 0xffffffffn;
			if (host === 0n) trace.notes.add(`${address} is the network address of this subnet, not a host.`);
			else if (host === (1n << BigInt(32 - best.length)) - 1n) trace.notes.add(`${address} is the broadcast address of this subnet, not a host.`);
		}
		if (family === 4 && best.code !== null && !routesOf(shown).some((route) => route.code && plainCode(route.code) === 'L'))
			trace.notes.add('This output has no local (L) routes, so it does not show whether the address is one of the device’s own.');
		return done('connected', `${address} is on the connected subnet ${best.name}, out ${listed([...new Set(ports.map((path) => path.port!))])}.`);
	}

	const used = best.hops.filter((hop) => hop.best);
	for (const { through } of paths) if (through.length) why.push(`The next hop is looked up again: ${through.join(', then ')}.`);
	if (best.hops.some((hop) => hop.form === 'connected') || used.some((hop) => !hop.address && hop.port && !isNull(hop.port)))
		why.push(`The route names an interface and no next hop, so the device treats ${address} as if it were on that link${isEthernet(ports[0].port) ? ' and sends the ARP or neighbor request for the address itself. That works only if a device there answers for it' : ''}.`);
	if (used.some((hop) => hop.words.some((word) => /encap: VXLAN/i.test(word)))) why.push('The packet is sent in VXLAN: the next hop is the tunnel end point (VTEP) at the other side.');
	const different = [...new Map(ports.map((path) => [outOf(path, address), path])).values()];
	if (different.length > 1) {
		const metrics = new Set(used.map((hop) => hop.metric));
		why.push(
			`${different.length} paths are in use. The device picks one for each flow from a hash${metrics.size > 1 ? ', and the metrics differ, so the shares may too' : ''}. The route table does not show which one a packet gets${shown.format === 'ios' ? `; on the device, “show ${family === 4 ? 'ip' : 'ipv6'} cef exact-route” does` : '; on the device, “show routing hash” does'}.`,
		);
	}
	const idle = best.hops.length - used.length;
	if (idle) why.push(`${pluralCount(idle, 'next hop is', 'next hops are')} listed without “*”, so not in use.`);
	const partly = drops.length ? ' Some of its paths end at Null0.' : '';
	return done('forward', different.length > 1 ? `${address} takes ${best.name}, over ${different.length} paths.${partly}` : `${address} takes ${best.name}, ${outOf(different[0], address)}.${partly}`);
}

// --- The paste

const OTHER_OUTPUT: [RegExp, string][] = [
	[/^\s*Routing entry for /m, 'This is the output for one address. Paste the whole table: show ip route, or show ip route vrf and its name.'],
	[/^VRF: \S+\s*$|^\s*(?:Codes: K\b|.*\bK - kernel\b)|\(>\) - Diversion path|^[A-Za-z]>\*? /m, 'This looks like the route table of IOS XR, Arista EOS or Linux. The tool reads Cisco IOS-XE and NX-OS only.'],
];
export const NO_TABLE = 'No route table was found. Paste the output of show ip route or show ipv6 route from Cisco IOS-XE or NX-OS.';

// Every VRF of every device in the paste, the default first.
function tablesOf(reading: Reading): Table[] {
	const tables = new Map<string, Table>();
	const shown = reading.tables.filter((table) => table.kind === 'route4' || table.kind === 'route6');
	const devices = new Set(shown.map((table) => table.device));
	for (const table of shown) {
		const scope = table.scope ?? '';
		const id = JSON.stringify([table.device, scope]);
		let entry = tables.get(id);
		if (!entry) tables.set(id, (entry = { id, label: [devices.size > 1 && table.device, scope || 'Default VRF'].filter(Boolean).join(', '), device: table.device, scope }));
		entry[table.kind === 'route4' ? 4 : 6] = table;
	}
	return [...tables.values()].sort((a, b) => Number(a.scope !== '') - Number(b.scope !== ''));
}

export function parseTarget(text: string): { family: Family; value: bigint } | string {
	const typed = text.trim();
	const [address, length, ...rest] = typed.split('/');
	const parsed = parseAddress(address);
	if (!parsed || rest.length) return `${quoted(typed)} is not an IPv4 or IPv6 address. Type one such as 10.20.5.9 or 2001:db8::1.`;
	if (length !== undefined && length !== String(bitsOf(parsed.family))) return 'Type one address, without a prefix length. Two addresses of a prefix can take different routes.';
	return parsed;
}

export function lookUp(reading: Reading, text: string, address: string, wanted: string): LookupResult {
	for (const [pattern, message] of OTHER_OUTPUT) if (pattern.test(text) && (message.includes('IOS XR') || !reading.tables.some((table) => table.kind.startsWith('route')))) return { kind: 'error', message };
	const tables = tablesOf(reading);
	if (!tables.length) return { kind: 'error', message: NO_TABLE };
	const table = tables.find((each) => each.id === wanted) ?? tables[0];
	const result = {
		kind: 'looked-up' as const,
		tables: tables.map(({ id, label }) => ({ id, label })),
		table: table.id,
		routes: ([4, 6] as const).reduce((sum, family) => sum + (table[family] ? routesOf(table[family]).length : 0), 0),
	};
	if (!address.trim()) return { ...result, answer: null, message: '' };
	const target = parseTarget(address);
	if (typeof target === 'string') return { ...result, answer: null, message: target };
	const { family, value } = target;
	const name = formatAddress(value, family);
	const special = notRouted(value, family);
	if (special) return { ...result, answer: null, message: `${name} ${special}` };
	const shown = table[family];
	if (!shown)
		return { ...result, answer: null, message: `The paste has no IPv${family} routes for ${table.scope || 'the default VRF'}. Add the output of ${family === 6 ? 'show ipv6 route' : 'show ip route'}${table.scope && ` ${table.scope.replace('VRF', 'vrf')}`}.` };
	return { ...result, answer: answer(tables, table, shown, name, value, family), message: '' };
}

// Typing an address looks in the same paste again, which is then read only once.
export function lookupEngine() {
	let last: { text: string; reading: Reading } | null = null;
	return ({ text, address, table }: LookupRequest): LookupResult => {
		if (last?.text !== text) last = { text, reading: readShow(text) };
		return lookUp(last.reading, text, address, table);
	};
}
