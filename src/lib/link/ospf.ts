// The OSPF part of the link config checker, for OSPFv2 and OSPFv3 on a pair of interfaces that
// share a subnet. What must agree is in RFC 2328, section 10.5 (Hello packets: mask, timers and
// the area's stub option) and 10.6 (Database Description packets: the MTU), RFC 5340 for OSPFv3,
// and Cisco's "Troubleshoot OSPF Neighbor Problems".

import { listed } from '../format';
import { parseAddress } from '../ip';
import { interfaceName } from '../config/references';
import { type ConfigLine, walk } from '../config/tree';
import { type Device, type Interface, type Value, addressesOf, find, ipMtu, settled } from './read';
import { type Cell, Rows, cell } from './result';
import { sameSecret } from './secret';

type Version = 2 | 3;

interface Auth {
	kind: 'none' | 'simple' | 'md5' | 'other';
	text: string;
	line?: number;
	// The simple password under "", the MD5 keys under their numbers.
	keys: Map<string, string>;
}

export interface OspfPort {
	area: Value<string>;
	passive: Value<boolean>;
	type: Value<string>;
	hello: Value<number>;
	// Seconds; "minimal" is one second.
	dead: Value<number>;
	kind: Value<'normal' | 'stub' | 'NSSA'>;
	auth: Auth;
	ignoresMtu: Value<boolean>;
	priority: Value<number>;
	routerId: Value<string> | null;
	// The routing process; without a line, the paste does not hold it.
	process: Value<string>;
	down: Value<boolean>;
	// OSPFv3 only; both ends must use the same one (RFC 5340, 4.2.2).
	instance: Value<number>;
	// The hops TTL security allows, or null where it is off: packets then leave with TTL 1, and with
	// 255 where it is on.
	hops: Value<number> | null;
}

// "0" and "0.0.0.0" are one area.
export function areaId(text: string): string {
	const a = parseAddress(text);
	return a?.family === 4 && text.includes('.') ? String(a.value) : text;
}

const lineText = (node: ConfigLine) => node.words.join(' ');

// The router's own lines for the interface's VRF: on NX-OS a VRF is a block inside the process.
function processLines(d: Device, router: ConfigLine, vrf: string): ConfigLine[] {
	if (d.platform === 'ios') return settled([...walk(router.children)]);
	const block = router.children.find((c) => c.lower[0] === 'vrf' && c.words[1] === vrf);
	if (vrf !== 'default') return block ? settled([...walk(block.children)]) : [];
	return settled(router.children.filter((c) => c.lower[0] !== 'vrf'));
}

const routersOf = (d: Device, version: Version) =>
	d.tree.flatMap((node) => {
		const m = (version === 2 ? /^router ospf (\S+)(?: vrf (\S+))?$/i : /^(?:ipv6 router ospf|router ospfv3) (\S+)(?: vrf (\S+))?$/i).exec(lineText(node));
		return m ? [{ node, id: m[1], vrf: m[2] ?? 'default' }] : [];
	});

// Whether a "network" line covers the interface's address, and the area it names.
function networkArea(lines: ConfigLine[], address: bigint): Value<string> | null {
	for (const node of lines) {
		const m = /^network ([\d.]+)(?:\/(\d+)| ([\d.]+)) area (\S+)$/i.exec(lineText(node));
		const base = m && parseAddress(m[1]);
		if (!base) continue;
		const loose = m[2] !== undefined ? (1n << BigInt(32 - Number(m[2]))) - 1n : parseAddress(m[3])?.value;
		if (loose === undefined) continue;
		if ((address | loose) === (base.value | loose)) return { value: areaId(m[4]), line: node.line };
	}
	return null;
}

function membership(d: Device, i: Interface, version: Version): { area: Value<string>; process: string } | null {
	const pattern =
		version === 2
			? /^ip (?:router )?ospf (\S+) area (\S+)/i
			: /^(?:ipv6 (?:router )?ospf(?:v3)? (\S+) area (\S+)|ospfv3 (\S+) ipv6 area (\S+)|ospfv3 (\S+) area (\S+) ipv6\b)/i;
	const own = find(i.lines, pattern);
	if (own) return { process: own.m[1] ?? own.m[3] ?? own.m[5], area: { value: areaId(own.m[2] ?? own.m[4] ?? own.m[6]), line: own.line } };
	const address = version === 2 ? addressesOf(d, i, 4)[0] : undefined;
	if (!address) return null;
	for (const router of routersOf(d, 2)) {
		if (d.platform === 'ios' && router.vrf !== i.vrf) continue;
		const area = networkArea(processLines(d, router.node, i.vrf), address.subnet.address);
		if (area) return { process: router.id, area };
	}
	return null;
}

function authOf(i: Interface, area: string, router: ConfigLine[], command: string, version: Version): Auth {
	const keys = new Map<string, string>();
	if (version === 3) {
		const own = find(i.lines, new RegExp(`^${command}(authentication|encryption) (.+)$`, 'i'));
		if (own) return /^null$/i.test(own.m[2]) ? { kind: 'none', text: 'none', line: own.line, keys } : { kind: 'other', text: own.m[1].toLowerCase(), line: own.line, keys };
		const all = router.find((n) => areaLine(n, area, /^(authentication|encryption)\b/i));
		return all ? { kind: 'other', text: 'set for the area', line: all.line, keys } : { kind: 'none', text: 'none (default)', keys };
	}
	for (const node of i.lines) {
		const simple = /^ip ospf authentication-key (.+)$/i.exec(lineText(node));
		const md5 = /^ip ospf message-digest-key (\d+) md5 (.+)$/i.exec(lineText(node));
		if (simple) keys.set('', simple[1]);
		if (md5) keys.set(md5[1], md5[2]);
	}
	// Each type uses its own keys; a key of the other type may be left over.
	const read = (word: string, line: number): Auth => {
		for (const id of [...keys.keys()]) if ((id === '') !== (word === '')) keys.delete(id);
		if (word === 'null') return { kind: 'none', text: 'none', line, keys };
		if (word === 'message-digest') return { kind: 'md5', text: 'message digest', line, keys };
		return word ? { kind: 'other', text: word, line, keys } : { kind: 'simple', text: 'simple password', line, keys };
	};
	const own = find(i.lines, /^ip ospf authentication(?: (null|message-digest|key-chain) ?.*)?$/i);
	if (own) return read((own.m[1] ?? '').toLowerCase(), own.line);
	const all = router.find((n) => areaLine(n, area, /^authentication( message-digest)?$/i));
	if (all) return read(all.lower.includes('message-digest') ? 'message-digest' : '', all.line);
	return { kind: 'none', text: 'none (default)', keys };
}

// "area 0.0.0.10 stub" for area 10.
function areaLine(node: ConfigLine, area: string, rest: RegExp) {
	return node.lower[0] === 'area' && node.words.length > 2 && areaId(node.words[1]) === area && rest.test(node.words.slice(2).join(' '));
}

export function ospfOf(d: Device, i: Interface, version: Version): OspfPort | null {
	const member = membership(d, i, version);
	if (!member) return null;
	const router = routersOf(d, version).find((r) => r.id === member.process);
	const lines = router ? processLines(d, router.node, i.vrf) : [];
	const command = version === 2 ? 'ip ospf ' : '(?:ipv6 ospf|ospfv3)(?: \\d+)?(?: ipv6)? ';
	const own = (rest: string) => find(i.lines, new RegExp(`^${command}${rest}$`, 'i'));

	const type = own('network (.+)');
	const typeName: Value<string> = type ? { value: type.m[1].toLowerCase(), line: type.line } : { value: 'broadcast' };
	const slow = typeName.value.startsWith('non-broadcast') || typeName.value.startsWith('point-to-multipoint');
	const hello = own('hello-interval (\\d+)');
	const dead = own('dead-interval (\\d+|minimal.*)');
	// Fast Hellos announce an interval of 0 (Cisco, "OSPF Support for Fast Hello Packets").
	const fast = dead?.m[1].toLowerCase().startsWith('minimal');
	const helloValue: Value<number> = fast ? { value: 0, line: dead!.line } : hello ? { value: Number(hello.m[1]), line: hello.line } : { value: slow ? 30 : 10 };

	let passive: Value<boolean> = { value: false };
	for (const node of lines) {
		const m = /^(no )?passive-interface (.+)$/i.exec(lineText(node));
		if (m && (m[2].toLowerCase() === 'default' || interfaceName(m[2]) === i.id)) passive = { value: !m[1], line: node.line };
	}
	const ownPassive = own('passive-interface');
	const notPassive = find(i.lines, new RegExp(`^no ${command}passive-interface$`, 'i'));
	if (ownPassive) passive = { value: true, line: ownPassive.line };
	else if (notPassive) passive = { value: false, line: notPassive.line };

	const stub = lines.find((n) => areaLine(n, member.area.value, /^(stub|nssa)\b/i));
	const ignore = own('mtu-ignore');
	const priority = own('priority (\\d+)');
	const id = find(lines, /^router-id (\S+)$/i);
	const off = own('shutdown');
	const down = off ?? find(lines, /^shutdown$/i);
	const instance = version === 3 ? find(i.lines, /^(?:ipv6 ospf|ospfv3) (?:.* )?instance (\d+)$/i) : null;
	const ttl = version === 2 && d.platform === 'ios' ? (own('ttl-security(?: hops (\\d+)| (disable))?') ?? find(lines, /^ttl-security all-interfaces(?: hops (\d+))?$/i)) : null;
	return {
		area: member.area,
		passive,
		type: typeName,
		hello: helloValue,
		dead: dead ? { value: Number.parseInt(dead.m[1]) || 1, line: dead.line } : { value: helloValue.value * 4 },
		kind: stub ? { value: stub.lower[2] === 'nssa' ? 'NSSA' : 'stub', line: stub.line } : { value: 'normal' },
		auth: authOf(i, member.area.value, lines, command, version),
		ignoresMtu: ignore ? { value: true, line: ignore.line } : { value: false },
		priority: priority ? { value: Number(priority.m[1]), line: priority.line } : { value: 1 },
		routerId: id && { value: id.m[1], line: id.line },
		process: { value: member.process, line: router?.node.line },
		down: { value: !!down, line: down?.line },
		instance: instance ? { value: Number(instance.m[1]), line: instance.line } : { value: 0 },
		hops: ttl && !ttl.m[2] ? { value: Number(ttl.m[1] ?? 1), line: ttl.line } : null,
	};
}

// `open`: an end whose routing process, which can set the type for the whole area, was not pasted.
function compareAuth(rows: Rows, a: Auth, b: Auth, open: { a: boolean; b: boolean }) {
	const show = (x: Auth): Cell => ({ text: x.text, line: x.line });
	const add = (result: 'fault' | 'unknown' | 'same', message = '') => rows.add('Authentication', show(a), show(b), result, message);
	const unset = (x: Auth, missing: boolean) => missing && x.kind === 'none' && x.line === undefined;
	if (unset(a, open.a) || unset(b, open.b)) {
		if (a.kind === 'none' && b.kind === 'none') return;
		return add('unknown', 'One end has no authentication line on the interface. Its area can set it, in the routing process that was not pasted.');
	}
	if (a.kind !== b.kind) return add('fault', 'The two ends authenticate differently, so each drops the other’s OSPF packets.');
	if (a.kind === 'none') return add('same');
	if (a.kind === 'other') return add('unknown', 'Both ends authenticate with keys this tool does not compare. Check them by hand.');
	const shared = [...a.keys.keys()].filter((id) => b.keys.has(id));
	if (!a.keys.size || !b.keys.size) return add('unknown', 'Authentication is on, but a key is not in the paste.');
	if (!shared.length) return add('fault', 'The two ends have no MD5 key number in common, so each drops the other’s OSPF packets.');
	const answers = shared.map((id) => sameSecret(a.keys.get(id)!, b.keys.get(id)!));
	if (answers.includes(false)) return add('fault', 'The two keys are not the same. The keys are not shown here.');
	if (answers.includes(null)) return add('unknown', 'A key is encrypted for its own device, so the two cannot be compared here.');
	add('same', 'The keys are the same.');
}

export function compareOspf(rows: Rows, da: Device, ia: Interface, db: Device, ib: Interface, version: Version) {
	const [a, b] = [ospfOf(da, ia, version), ospfOf(db, ib, version)];
	if (!a && !b) return;
	const area = (o: OspfPort | null): Cell => (o ? { text: `area ${o.area.value}`, line: o.area.line } : { text: 'not running' });
	if (!a || !b) {
		const active = (a ?? b)!;
		if (active.passive.value) rows.add('OSPF', area(a), area(b), 'same', 'It runs at one end only and is passive there, so no neighbor is expected.');
		else rows.add('OSPF', area(a), area(b), 'warning', `${a ? da.name : db.name} runs OSPF on this link and ${a ? db.name : da.name} does not, as far as the paste shows, so they do not become neighbors.`);
		return;
	}
	const open = { a: a.process.line === undefined, b: b.process.line === undefined };
	const process = (o: OspfPort): Cell => (o.down.value ? { text: 'shutdown', line: o.down.line } : o.process.line === undefined ? { text: `process ${o.process.value}, not in the paste` } : { text: `process ${o.process.value}`, line: o.process.line });
	if (a.down.value || b.down.value) rows.add('Process', process(a), process(b), 'fault', 'OSPF is shut down on the interface or in its routing process, so the two do not become neighbors.');
	else if (open.a || open.b) rows.add('Process', process(a), process(b), 'unknown', `The “router” block of OSPF was not pasted for ${listed([open.a && da.name, open.b && db.name].filter(Boolean) as string[])}. It can make the interface passive and sets the type of the area, its authentication and the router ID, so those are not known there.`);
	const passive = (o: OspfPort) => cell(o.passive, (v) => (v ? 'passive' : 'active'));
	if (a.passive.value || b.passive.value) {
		const both = a.passive.value && b.passive.value;
		rows.add('Passive interface', passive(a), passive(b), both ? 'same' : 'fault', both ? 'OSPF is passive at both ends, so no neighbor is expected.' : 'A passive interface sends no Hello packets, so the two do not become neighbors.');
		if (both) return;
	}
	rows.same('Area', area(a), area(b), a.area.value === b.area.value, 'Both ends of a link must be in the same area. Each drops the other’s packets.');
	if (a.area.value === b.area.value && !open.a && !open.b) rows.same('Area type', cell(a.kind), cell(b.kind), a.kind.value === b.kind.value, 'The two ends do not agree on whether the area is a stub or an NSSA, so each drops the other’s Hello packets.');
	rows.same('Hello interval', cell(a.hello), cell(b.hello), a.hello.value === b.hello.value, 'The Hello intervals must be equal, or the two do not become neighbors.');
	rows.same('Dead interval', cell(a.dead), cell(b.dead), a.dead.value === b.dead.value, 'The dead intervals must be equal, or the two do not become neighbors.');

	if (a.instance.line || b.instance.line) rows.same('Instance ID', cell(a.instance), cell(b.instance), a.instance.value === b.instance.value, 'The two ends use different OSPFv3 instance IDs, so each drops the other’s packets.');
	if (a.hops || b.hops) {
		const show = (o: OspfPort): Cell => (o.hops ? { text: `hops ${o.hops.value}`, line: o.hops.line } : { text: 'not set' });
		// The end without it sends its packets with TTL 1.
		const refuses = !(a.hops && b.hops) && (a.hops ?? b.hops)!.value < 254;
		const unsure = refuses && ((!a.hops && open.a) || (!b.hops && open.b));
		rows.add('TTL security', show(a), show(b), unsure ? 'unknown' : refuses ? 'fault' : 'same', unsure ? 'Only one end shows TTL security. The other can have it in its routing process, which was not pasted.' : refuses ? `Only ${a.hops ? da.name : db.name} checks the TTL of OSPF packets, and it drops those of the other end, which leave with TTL 1. Set it at both ends.` : '');
	}

	const sharesLan = (o: OspfPort) => o.type.value === 'broadcast' || o.type.value === 'non-broadcast';
	const typesFit = a.type.value === b.type.value || sharesLan(a) === sharesLan(b);
	rows.add(
		'Network type',
		cell(a.type),
		cell(b.type),
		typesFit ? (a.type.value === b.type.value ? 'same' : 'warning') : 'fault',
		typesFit
			? a.type.value === b.type.value
				? ''
				: 'The types differ. The two can still become neighbors when their timers are equal, so check that it is meant.'
			: 'One end expects a designated router on the link and the other does not. Even when they become neighbors, the two describe the link differently and routes through it go missing.',
	);
	if (sharesLan(a) && sharesLan(b) && !a.priority.value && !b.priority.value) rows.add('Priority', cell(a.priority), cell(b.priority), 'fault', 'With priority 0 at both ends neither becomes the designated router, so they stay in the 2-Way state.');

	const family = version === 2 ? 4 : 6;
	const [ma, mb] = [ipMtu(da, ia, family), ipMtu(db, ib, family)];
	const mtu = (m: Value<number> | null, o: OspfPort): Cell => {
		const c = cell(m, String, 'not known');
		return o.ignoresMtu.value ? { ...c, text: `${c.text}, mtu-ignore` } : c;
	};
	if (!ma || !mb) rows.add('IP MTU', mtu(ma, a), mtu(mb, b), 'unknown', 'The MTU a Nexus subinterface takes from its port is not in the guides I read. Compare it with “show interface”.');
	else if (ma.value === mb.value) rows.add('IP MTU', mtu(ma, a), mtu(mb, b), 'same');
	else {
		// The end with the smaller MTU is the one that refuses, so it is the one that has to ignore it.
		const [small, name] = ma.value < mb.value ? [a, da.name] : [b, db.name];
		if (small.ignoresMtu.value) rows.add('IP MTU', mtu(ma, a), mtu(mb, b), 'warning', `${name} ignores the difference, so they become neighbors, but OSPF packets larger than ${Math.min(ma.value, mb.value)} bytes can still be lost.`);
		else rows.add('IP MTU', mtu(ma, a), mtu(mb, b), 'fault', `${name} refuses database packets that announce a larger MTU than its own, so the neighbors stay in ExStart or Exchange.`);
	}
	compareAuth(rows, a.auth, b.auth, open);
	if (a.routerId && b.routerId) rows.same('Router ID', cell(a.routerId), cell(b.routerId), a.routerId.value !== b.routerId.value, 'Both routers have the same router ID, so they ignore each other.');
}
