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

function spelling(text: string, platform: Platform): string {
	if (/^banner\s/i.test(text)) return text;
	if (/^no /i.test(text)) return `no ${spelling(text.slice(3), platform)}`;
	let t = text.replace(/^\S+/, (w) => w.toLowerCase()).replace(SECOND_WORD, (w) => w.toLowerCase());
	t = t.replace(/^encapsulation dot1q\b/i, platform === 'ios' ? 'encapsulation dot1Q' : 'encapsulation dot1q');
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

function tidy(nodes: ConfigLine[], platform: Platform, inBgp = false): ConfigLine[] {
	return nodes
		.filter((n) => !EXIT.test(n.text))
		.flatMap((n) => {
			const text = spelling(n.text, platform);
			const bgp = inBgp || text.startsWith('router bgp ');
			const children = tidy(n.children, platform, bgp);
			if (text.startsWith('interface ')) {
				const names = namesOf(n);
				if (n.lower[1] === 'range' || names.length > 1) return names.map((name) => make(`interface ${name}`, n, children));
			}
			// NX-OS takes a neighbor's AS on the line that opens its section too.
			const inline = platform === 'nxos' && inBgp && /^(neighbor \S+) (remote-as \S+)$/i.exec(text);
			if (inline) return [make(inline[1], n, [make(inline[2], n, []), ...children])];
			return [make(text, n, children)];
		});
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
	const [p, q] = [numberedAcls(x, y), numberedAcls(y, x)];
	return { run: cutVty(p, q), want: cutVty(q, p), warnings };
}
