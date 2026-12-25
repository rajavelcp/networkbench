// Brings the running and the intended configuration of config remediation to one form before they
// are compared, so that two ways of writing one thing are not a difference, and a section written
// twice is one section. Works on the trees of tree.ts.
import type { Platform } from '../platform';
import { namesOf } from '../link/read';
import { interfaceName } from './references';
import type { ConfigLine } from './tree';

const make = (text: string, like: ConfigLine, children: ConfigLine[] = like.children): ConfigLine => {
	const words = text.split(/\s+/);
	return { ...like, text, words, lower: words.map((w) => w.toLowerCase()), children };
};

// "exit-address-family" and the like close a section and are not settings.
const EXIT = /^(exit|exit-\S+|end)$/i;

// Command words in one case. Names keep theirs: they are case-sensitive on both platforms.
const SECOND_WORD = /^(?:(?:ip|ipv6|router|line|aaa|switchport|snmp-server|spanning-tree|logging|ntp|access-list|key|crypto|flow)|vrf(?= (?:definition|context|forwarding|member)\b)) \S+/i;

// --- Addresses and areas

// An IPv6 address as the platform shows it: the shortest form, in capitals on IOS. Null when it is not one.
export function shortIpv6(address: string, platform: Platform): string | null {
	const halves = address.toLowerCase().split('::');
	if (halves.length > 2 || !/^[\da-f:]+$/i.test(address)) return null;
	const [head, tail] = halves.map((h) => (h ? h.split(':') : []));
	const missing = 8 - head.length - (tail?.length ?? 0);
	if (tail ? missing < 1 : missing !== 0) return null;
	const groups = [...head, ...Array<string>(tail ? missing : 0).fill('0'), ...(tail ?? [])];
	if (groups.some((g) => !/^[\da-f]{1,4}$/.test(g))) return null;
	const short = groups.map((g) => g.replace(/^0+(?=.)/, ''));
	let best = { at: -1, size: 1 };
	for (let i = 0; i < 8; i++) {
		let size = 0;
		while (short[i + size] === '0') size++;
		if (size > best.size) best = { at: i, size };
	}
	const out = best.at < 0 ? short.join(':') : `${short.slice(0, best.at).join(':')}::${short.slice(best.at + best.size).join(':')}`;
	return platform === 'ios' ? out.toUpperCase() : out;
}

// Free text, where something that looks like an address is only words.
const FREE_TEXT = /^(neighbor \S+ )?(description|remark|name|password)\b/i;

function ipv6Spelling(text: string, platform: Platform): string {
	const words = FREE_TEXT.exec(text);
	if (words) return ipv6Spelling(words[1] ?? '', platform) + text.slice(words[1]?.length ?? 0);
	if ((text.match(/:/g)?.length ?? 0) < 2) return text;
	return text.replace(/(^| )([\da-f]*:[\da-f:]*:[\da-f:]*)(?=[/% ]|$)/gi, (all, before, address) => {
		const short = shortIpv6(address, platform);
		return short === null ? all : before + short;
	});
}

const maskLength = (mask: string) => {
	const bits = mask.split('.').map((p) => Number(p).toString(2).padStart(8, '0')).join('');
	return /^1*0*$/.test(bits) && bits.length === 32 ? bits.replace(/0/g, '').length : null;
};

// NX-OS takes a mask and shows a length: "ip route 10.0.0.0 255.0.0.0" is "ip route 10.0.0.0/8". Read
// as two routes, the old one was removed after the new one was set, which removed both.
function prefixLength(text: string): string {
	return text.replace(/^((?:ip address|ip route|network|aggregate-address) )(\d+\.\d+\.\d+\.\d+) (?:mask )?(\d+\.\d+\.\d+\.\d+)(?=\s|$)/i, (all, command, address, mask) => {
		const length = maskLength(mask);
		return length === null ? all : `${command}${address}/${length}`;
	});
}

// "area 1" and "area 0.0.0.1" are one area. NX-OS shows the second whatever is entered (OSPFv2 guide);
// IOS shows what was entered, so there the short form is used for both.
function areaSpelling(text: string, platform: Platform): string {
	return text.replace(/^(area |(?:ip |ipv6 )?(?:router )?ospf(?:v3)? .*?\b(?:multi-)?area |network \S+ \S+ area )(\d+(?:\.\d+\.\d+\.\d+)?)(?=\s|$)/i, (all, command, area) => {
		if (platform === 'ios') return /^0\.0\./.test(area) ? command + (Number(area.split('.')[2]) * 256 + Number(area.split('.')[3])) : all;
		if (area.includes('.') || Number(area) >= 2 ** 32) return all;
		return command + [24, 16, 8, 0].map((shift) => Math.floor(Number(area) / 2 ** shift) % 256).join('.');
	});
}

// IOS leaves out the mask of a whole class A, B or C network.
function classfulNetwork(text: string): string {
	return text.replace(/^(network (\d+)\.\S+) mask (255\.\S+)/i, (all, short, first, mask) => {
		const whole = Number(first) < 128 ? '255.0.0.0' : Number(first) < 192 ? '255.255.0.0' : '255.255.255.0';
		return mask === whole ? short : all;
	});
}

// NX-OS: a class-map or policy-map without a type is of type qos, and a class-map without a word matches
// all, which is how the running configuration shows them.
function qosType(text: string, parent: string): string {
	if (/^class-map (?!type )/i.test(text)) text = text.replace(/^class-map /i, 'class-map type qos ');
	if (/^policy-map (?!type )/i.test(text)) return text.replace(/^policy-map /i, 'policy-map type qos ');
	if (/^service-policy (input|output) /i.test(text)) return text.replace(/^service-policy /i, 'service-policy type qos ');
	if (/^policy-map (type qos )?(?!type )\S+$/i.test(parent)) {
		if (/^class type qos class-default$/i.test(text)) return 'class class-default';
		if (/^class (?!type |class-default$)/i.test(text)) return text.replace(/^class /i, 'class type qos ');
	}
	return text.replace(/^(class-map type qos) (?!match-)(\S+)$/i, '$1 match-all $2');
}

function spelling(text: string, platform: Platform): string {
	if (/^banner\s/i.test(text)) return text;
	if (/^no /i.test(text)) return `no ${spelling(text.slice(3), platform)}`;
	let t = text.replace(/^\S+/, (w) => w.toLowerCase()).replace(SECOND_WORD, (w) => w.toLowerCase());
	t = t.replace(/^encapsulation dot1q\b/i, platform === 'ios' ? 'encapsulation dot1Q' : 'encapsulation dot1q');
	t = areaSpelling(ipv6Spelling(t, platform), platform);
	if (platform === 'nxos') t = prefixLength(t);
	if (t.startsWith('address-family ')) {
		t = t.replace(/^.*?(?= vrf |$)/, (w) => w.toLowerCase()).replace(/ vrf (?=\S+$)/i, ' vrf ');
		// IOS takes "address-family ipv4 unicast" and shows "address-family ipv4".
		if (platform === 'ios') t = t.replace(/^(address-family (?:ipv4|ipv6|vpnv4|vpnv6)) unicast\b/, '$1');
	}
	return t;
}

// An interface named inside a line, in full, so "Lo0" and "Loopback0" are the same.
export const fullNames = (text: string) =>
	text.replace(/\b(passive-interface|update-source|source-interface|source) ([a-z][a-z-]*) ?(\d[\d/.]*)(?=\s|$)/gi, (_, word, name, number) => `${word} ${interfaceName(`${name}${number}`)}`);

function tidy(nodes: ConfigLine[], platform: Platform, inBgp = false, parent = ''): ConfigLine[] {
	return nodes
		.filter((n) => !EXIT.test(n.text))
		.flatMap((n) => {
			let text = spelling(n.text, platform);
			if (platform === 'nxos') text = qosType(text, parent);
			else if (inBgp) text = classfulNetwork(text).replace(/^((?:no )?neighbor \S+ send-community) standard$/i, '$1');
			const bgp = inBgp || text.startsWith('router bgp ');
			const children = tidy(n.children, platform, bgp, text);
			if (text.startsWith('interface ')) {
				const names = namesOf(n);
				if (n.lower[1] === 'range' || names.length > 1) return names.map((name) => make(`interface ${name}`, n, children));
			}
			// NX-OS takes a neighbor's AS on the line that opens its section too.
			const inline = platform === 'nxos' && inBgp && /^(neighbor \S+) (remote-as \S+)$/i.exec(text);
			if (inline) return [make(inline[1], n, [make(inline[2], n, []), ...children])];
			// NX-OS shows "send-community both" as the two lines it stands for.
			if (platform === 'nxos' && inBgp && /^send-community both$/i.test(text)) return ['send-community', 'send-community extended'].map((t) => make(t, n));
			return [make(text, n, children)];
		});
}

// --- The IPv4 lines of IOS BGP

// IOS keeps what is set for IPv4 unicast right under "router bgp", or under "address-family ipv4" once
// there is one. Entered in either place it is the same setting. Compared as two, the tool set a line in
// one place and then removed "address-family ipv4", which took the line away again.
const IPV4_LINE =
	/^(no )?((network|aggregate-address|redistribute|maximum-paths|distance|default-information|default-metric|table-map|auto-summary|synchronization)\b|bgp (dampening|redistribute-internal|nexthop|additional-paths)\b|neighbor \S+ (activate|route-map|prefix-list|filter-list|distribute-list|next-hop-self|next-hop-unchanged|send-community|send-label|default-originate|soft-reconfiguration|weight|allowas-in|maximum-prefix|route-reflector-client|remove-private-as|unsuppress-map|advertise-map|advertisement-interval|as-override|inherit peer-policy|soo|additional-paths|capability orf)\b)/i;
const IPV4_FAMILY = 'address-family ipv4';
const NO_DEFAULT = /^no bgp default ipv4-unicast$/i;
const ACTIVATE = /^(?:no )?neighbor (\S+) activate$/i;
const isIpv4 = (n: ConfigLine) => n.text === IPV4_FAMILY;

// Neighbors, not peer groups: each has an AS, a group or a session template.
function neighborNames(bgp: ConfigLine): Set<string> {
	const names = (re: RegExp) => bgp.children.flatMap((n) => re.exec(n.text)?.[1] ?? []);
	const groups = names(/^neighbor (\S+) peer-group$/i);
	return new Set(names(/^neighbor (\S+) (?:remote-as |peer-group \S|inherit peer-session )/i).filter((n) => !groups.includes(n)));
}

function underIpv4(bgp: ConfigLine): ConfigLine {
	const family = bgp.children.filter(isIpv4);
	const lines = bgp.children.filter((n) => !n.children.length && IPV4_LINE.test(n.text));
	const said = new Set([...lines, ...family.flatMap((f) => f.children)].flatMap((n) => ACTIVATE.exec(n.text)?.[1] ?? []));
	// With no family of its own, a neighbor is active for IPv4 unless that is turned off.
	const active = family.length || bgp.children.some((n) => NO_DEFAULT.test(n.text)) ? [] : [...neighborNames(bgp)].filter((name) => !said.has(name));
	const children = [...active.map((name) => make(`neighbor ${name} activate`, bgp, [])), ...lines, ...family.flatMap((f) => f.children)];
	const rest = bgp.children.filter((n) => !lines.includes(n) && !isIpv4(n));
	const at = rest.findIndex((n) => /^address-family /i.test(n.text));
	const section = make(IPV4_FAMILY, bgp, children);
	return { ...bgp, children: at < 0 ? [...rest, section] : [...rest.slice(0, at), section, ...rest.slice(at)] };
}

function ipv4Families(run: ConfigLine[], want: ConfigLine[], warnings: string[]): [ConfigLine[], ConfigLine[]] {
	const isBgp = (n: ConfigLine) => /^router bgp /i.test(n.text);
	const changed = new Map<ConfigLine, ConfigLine>();
	for (const r of run.filter(isBgp)) {
		const w = want.find((n) => n.text === r.text);
		if (!w || ![...r.children, ...w.children].some(isIpv4)) continue;
		const [a, b] = [underIpv4(r), underIpv4(w)];
		changed.set(r, a);
		changed.set(w, b);
		if (w.children.some((n) => NO_DEFAULT.test(n.text))) continue;
		// Where the intended side does not say whether a neighbor it has is active, it stays as it is: the
		// line read as missing took down the session, or started one that was off.
		const [from, to] = [a, b].map((n) => n.children.find(isIpv4)!);
		const said = new Set(to.children.flatMap((n) => ACTIVATE.exec(n.text)?.[1] ?? []));
		const names = neighborNames(w);
		for (const line of from.children) {
			const name = ACTIVATE.exec(line.text)?.[1];
			if (!name || said.has(name) || !names.has(name)) continue;
			to.children.unshift(line);
			if (/^no /i.test(line.text)) warnings.push(`The running configuration has "${line.text}" under ${r.text} > ${IPV4_FAMILY} and the intended one does not mention it. The commands leave the neighbor off for IPv4.`);
		}
	}
	const swap = (nodes: ConfigLine[]) => nodes.map((n) => changed.get(n) ?? n);
	return [swap(run), swap(want)];
}

const isPublicKeyChain = (n: ConfigLine) => /^crypto (pki|ca) certificate chain /i.test(n.text);
const flat = (n: ConfigLine): string => [n.text, ...n.children.map(flat)].join('\n');

// "ip access-list extended 100" and "access-list 100 ..." are one list. Where one side has the
// section, the lines of the other become one.
const aclType = (n: number) => (n <= 99 || (n >= 1300 && n <= 1999) ? 'standard' : 'extended');
function numberedAcls(nodes: ConfigLine[], other: ConfigLine[]): ConfigLine[] {
	const sections = new Set([...nodes, ...other].flatMap((n) => /^ip access-list (?:standard|extended) (\d+)$/i.exec(n.text)?.[1] ?? []));
	const made = new Map<string, ConfigLine>();
	return nodes.flatMap((n) => {
		const m = /^access-list (\d+) (.+)$/i.exec(n.text);
		if (!m || !sections.has(m[1])) return [n];
		const entry = make(m[2], n, []);
		const known = made.get(m[1]);
		if (known) {
			known.children.push(entry);
			return [];
		}
		const section = make(`ip access-list ${aclType(Number(m[1]))} ${m[1]}`, n, [entry]);
		made.set(m[1], section);
		return [section];
	});
}

// "line vty 0 4" and "line vty 5 15" on one side and "line vty 0 15" on the other: both are cut at
// the same numbers. Compared whole, the lines someone is logged in on would be removed.
const VTY = /^line vty (\d+)(?: (\d+))?$/i;
const vtyRange = (n: ConfigLine): [number, number] | null => {
	const m = VTY.exec(n.text);
	return m ? [Number(m[1]), Number(m[2] ?? m[1])] : null;
};
function cutVty(nodes: ConfigLine[], other: ConfigLine[]): ConfigLine[] {
	const all = [...nodes, ...other].flatMap((n) => {
		const r = vtyRange(n);
		return r ? [r] : [];
	});
	const starts = [...new Set(all.flatMap(([lo, hi]) => [lo, hi + 1]))].sort((a, b) => a - b);
	return nodes.flatMap((n) => {
		const r = vtyRange(n);
		if (!r) return [n];
		const cuts = starts.filter((s) => s >= r[0] && s <= r[1]);
		return cuts.map((lo, i) => {
			const hi = (cuts[i + 1] ?? r[1] + 1) - 1;
			return make(hi === lo ? `line vty ${lo}` : `line vty ${lo} ${hi}`, n);
		});
	});
}

export function readBoth(running: ConfigLine[], intended: ConfigLine[], platform: Platform): { run: ConfigLine[]; want: ConfigLine[]; warnings: string[] } {
	const warnings: string[] = [];
	const [a, b] = [running, intended].map((nodes) => tidy(nodes, platform));
	// The device writes certificates itself, as lines of hexadecimal.
	const certificates = (nodes: ConfigLine[]) => nodes.filter(isPublicKeyChain).map(flat).sort().join('\n');
	if (certificates(a) !== certificates(b)) warnings.push('The certificates under "crypto pki certificate chain" differ. The commands leave them alone: enroll or import a certificate instead.');
	const [x, y] = [a, b].map((nodes) => nodes.filter((n) => !isPublicKeyChain(n)));
	if (platform === 'nxos') return { run: x, want: y, warnings };
	const [v, z] = ipv4Families(x, y, warnings);
	const [p, q] = [numberedAcls(v, z), numberedAcls(z, v)];
	return { run: cutVty(p, q), want: cutVty(q, p), warnings };
}
