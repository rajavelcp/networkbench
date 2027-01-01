// Hides the passwords, keys, names and addresses of a Cisco IOS-XE or NX-OS configuration, so that it
// can be shared, and keeps it readable: the same name or address gets the same replacement on every
// line (addresses.ts keeps subnets together).
//
// A missed secret is the worst fault here, so the tool does not only look for the lines known to hold
// one. It works from what may stay: a command word it knows (vocabulary.ts), a number, a mask, an
// interface name. Everything else is replaced, and what no rule accounts for is listed for the visitor
// to check. What can still get through is a number, or a secret that is itself a command word, in a
// command no rule knows; the page says so, and never calls the output safe.
//
// Show output that the site's other tools read keeps the words the device prints (show.ts).
import { type Kind, namesIn } from '../config/references';
import { parseTree } from '../config/tree';
import { parseAddress } from '../ip';
import { otherVendor } from '../vendor';
import { AddressMap, isMask, maskLength } from './addresses';
import { COMMAND_STARTS, HSRP_KEY, KEY_WORDS, LABELLED, LAST_RESORT, NO_SECRET, NTP_KEY_ID, SECRET_RULES, SECTION_KEY } from './secrets';
import { type ShowLine, deviceParts, readShowText } from './show';
import { VOCABULARY } from './vocabulary';

export const REMOVED = '<removed>';

export interface Options {
	// Names of objects, users and devices.
	names: boolean;
	// IP and MAC addresses and public AS numbers.
	addresses: boolean;
	// Descriptions and remarks.
	text: boolean;
	// Words the visitor chose to keep, and words of their own to hide wherever they appear.
	keep: string[];
	hide: string[];
}

export type Change = 'secret' | 'name' | 'address' | 'text' | 'word';

// A piece of an output line, and what it replaced when it is not as pasted.
export type Piece = [text: string, change?: Change];

export interface OutputLine {
	// The number of the line in the paste.
	line: number;
	pieces: Piece[];
}

export type CheckKind = 'secret' | 'word' | 'left' | 'kept' | 'block';

// Something the visitor should look at.
export interface Check {
	kind: CheckKind;
	lines: number[];
	message: string;
	// For a word that was replaced because it is not a command word, or that the visitor kept.
	word?: string;
	alias?: string;
}

export interface Sanitized {
	lines: OutputLine[];
	counts: { secrets: number; names: number; addresses: number; texts: number; words: number };
	checks: Check[];
}

// --- Names

const KIND_ALIAS: Partial<Record<Kind, string>> = {
	acl4: 'ACL',
	acl6: 'ACL',
	prefix4: 'PFX',
	prefix6: 'PFX',
	'route-map': 'RMAP',
	'as-path': 'ASPATH',
	'community-list': 'COMM',
	'object-group': 'OBJ',
	'class-map': 'CLASS',
	'policy-map': 'POLICY',
	vrf: 'VRF',
	'key-chain': 'KEYS',
	ospf: 'PROC',
	'peer-group': 'PEERS',
	'peer-template': 'PEERS',
	'peer-session': 'PEERS',
	'peer-policy': 'PEERS',
};

// Names that come with the device, not from its owner. Each is written out: a pattern such as
// "anything_INTERFACE_TEMPLATE" would let the owner's own through.
const BUILT_IN = /^(default|management|class-default|Mgmt-vrf|Mgmt-intf|global|mgmt|copp-system-[\w-]+|system-cpp-[\w-]+|(AP|DMP|IP_CAMERA|IP_PHONE|LAP|MSP_CAMERA|MSP_VC|PRINTER|ROUTER|SWITCH|TP)_INTERFACE_TEMPLATE|CISCO_(PHONE|SWITCH|ROUTER|AP|LWAP|IPVSC|DMP|LAST_RESORT|CUSTOM)_(AUTO_SMARTPORT|AUTOSMARTPORT|EVENT)|network-(admin|operator)|vdc-(admin|operator)|priv-\d+|radius|tacacs\+|ldap|any|all|none|in|out|autoconf|kod|multi-area|route-map|advertise-vpn|allow-vpn|Cisco-IOS-XE-[\w-]+)$/;

// Other places where a name is, by the command around it. Most would be replaced anyway, being no
// command word; here the name is hidden when it is one too, and gets a telling replacement.
const NAME_RULES: [RegExp, string][] = [
	[/^(?:hostname|switchname)\s+(?<n>\S+)/di, 'device'],
	[/^vdc\s+(?<n>\S+)/di, 'device'],
	[/^username\s+(?<n>\S+)/di, 'user'],
	[/^(?:test|automate-tester)\s+username\s+(?<n>\S+)/di, 'user'],
	[/\bsent-username\s+(?<n>\S+)/di, 'user'],
	[/^ip\s+(?:ftp|http\s+client|ssh)\s+username\s+(?<n>\S+)/di, 'user'],
	[/^snmp-server\s+user\s+(?<n>\S+)/di, 'user'],
	[/^snmp-server\s+(?:group|user\s+\S+)\s+(?!auth\b|priv\b|enforcePriv\b|use-ipv)(?<n>\S+)/di, 'group'],
	[/^snmp-server\s+view\s+(?<n>\S+)/di, 'view'],
	[/^snmp-server\s+community\s.*\sview\s+(?<n>\S+)/di, 'view'],
	[/^router\s+(?:eigrp|isis|lisp|ospf)\s+(?!\d+$)(?<n>\S+)/di, 'PROC'],
	[/^(?:ip|ipv6)\s+router\s+(?:eigrp|isis)\s+(?!\d+$)(?<n>\S+)/di, 'PROC'],
	[/^vtp\s+domain\s+(?<n>\S+)/di, 'domain'],
	[/^(?:ip\s+)?domain[\s-]+(?:name|list)\s+(?:vrf\s+\S+\s+)?(?<n>\S+)$/di, 'domain'],
	[/^domain\s+(?!\d+$)(?<n>\S+)$/di, 'domain'],
	[/^ip\s+host\s+(?:vrf\s+\S+\s+)?(?<n>\S+)/di, 'host'],
	[/^crypto\s+pki\s+(?:trustpoint|certificate\s+chain)\s+(?<n>\S+)/di, 'TRUST'],
	[/^ip\s+(?:nat|local|dhcp)\s+pool\s+(?<n>\S+)/di, 'POOL'],
	[/^zone\s+security\s+(?<n>\S+)/di, 'ZONE'],
	[/^zone-member\s+security\s+(?<n>\S+)/di, 'ZONE'],
	[/^role\s+name\s+(?!network-|vdc-)(?<n>\S+)/di, 'role'],
	[/^event\s+manager\s+applet\s+(?<n>\S+)/di, 'APPLET'],
	[/^wlan\s+(?<n>\S+)\s+\d+/di, 'WLAN'],
	[/^wlan\s+\S+\s+\d+\s+(?<n>\S+)/di, 'SSID'],
	[/^ssid\s+(?<n>\S+)/di, 'SSID'],
	[/^name\s+(?<n>\S+)$/di, 'NAME'],
	[/^standby\s+(?:\d+\s+)?name\s+(?<n>\S+)/di, 'NAME'],
];
// "name X" in any other command, tried last, as a rule for the command gives a better replacement.
const ANY_NAME = /\sname\s+(?!vrf\b)(?=\S*\w)(?<n>\S+)/di;

// Free text to the end of the line.
const DESCRIPTION = /^(?:(?:\d+\s+|seq(?:uence)?\s+\d+\s+|(?:ip\s+|ipv6\s+)?(?:access-list|prefix-list)\s+\S+\s+(?:seq\s+\d+\s+)?)?(?:remark|description)|(?:[\w./:%-]+\s+){1,6}description|action\s+\S+\s+(?:syslog\s+(?:.*\s)?msg|puts(?:\s+nonewline)?|mail\s.*?\s(?:subject|body)))\s+(?<s>\S.*)$/di;
// Text about the owner, also phone numbers and coordinates, hidden even when descriptions are kept.
const OWNER = /^(?:snmp-server\s+(?:contact|location|chassis-id)|contact|location|(?:street-?address|email-contact|phone-contact|phone-number|contact-(?:name|email-addr)|contact-email-addr|customer-id|contract-id|site-id|sender\s+from|subject-name|fqdn|email|distribution-list|(?:sp-)?organization-name|dialer\s+string|isdn\s+(?:spid\d|answer\d|calling-number)|destination-pattern|answer-address|incoming\s+called-number|number(?=\s+\+?\d{3})|latitude|longitude|altitude|building|city|county|landmark|room|neighborhood|additional-location-information|post(?:al)?-code|org-?id|organization-id|e164|clid\s+network-number|call-forward\s+\S+|speed-dial\s+\d+|voicemail|dialer-string|dialer\s+(?:called|caller)|dialer\s+map\s.*(?=\s\+?\d{3,}$)|isdn\s+caller|x25\s+(?:address|map\s+\S+\s+\S+)|connection\s+(?:plar|tie-line|trunk)(?:\s+opx)?|station-id\s+(?:name|number)|pilot|num-exp|rule\s+\d+(?=\s+\/)|menu\s+\S+\s+text\s+\S+)|name(?=\s+\S+\s+\S))\s+(?<s>\S.*)$/di;

// --- Words

const INTERFACE =
	/^(?:FastEthernet|GigabitEthernet|TwoGigabitEthernet|FiveGigabitEthernet|TenGigabitEthernet|TwentyFiveGigE|TwentyFiveGigabitEthernet|FortyGigabitEthernet|FiftyGigE|HundredGigE|TwoHundredGigE|FourHundredGigE|AppGigabitEthernet|Ethernet|Embedded-Service-Engine|Loopback|Vlan|Tunnel|Port-channel|Serial|Cellular|Dialer|Multilink|Virtual-Template|VirtualPortGroup|Virtual-Access|BDI|BVI|Bluetooth|Null|Async|ATM|pseudowire|nve|mgmt|sup-eth|cmp-mgmt|fc|vfc|san-port-channel|LISP|Overlay|vasileft|vasiright|wlan|Wlan-GigabitEthernet|capwap|Ac|Fa|Gi|Tw|Fi|Te|Twe|Fo|Hu|Eth|Et|Lo|Vl|Tu|Po|Se)(?:\d[\d/.:,-]*)?$/i;
const ENCAPSULATION = /^dot1q$/i;
// Numbers, versions, times, ranges: 10,20-30, 1/0/1, /24, 17.9, 10.4(3), 00:05:00, 100m, -80.
const NUMBER = /^[-+/]?\d[\d.,/:()%-]*[kmgsx]?$/i;
// Eight digits may be an address, 0xc0a80101, unless they are a mask.
const HEX = /^0x(?:[0-9a-f]{1,6}|f+0*|0+f*)$/i;
// An AS-path expression: digits and operators.
const EXPRESSION = /^[\^$_.*+?()[\]\d|\\-]+$/;
const PUNCTUATION = /^[^\p{L}\p{N}]+$/u;
const MAC = /^(?:[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}|[0-9a-f]{4}:[0-9a-f]{4}:[0-9a-f]{4}|[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5})$/i;
// A MAC address of digits only, where the command says that it is one.
const PLAIN_MAC = /^\d{12}$/;
// The name of a Fibre Channel port or node, which holds a MAC address.
const WWN = /^[0-9a-f]{2}(?::[0-9a-f]{2}){7}$/i;
// A phone number, written as one.
const PHONE = /^(?:\+\d{7,15}|\+?\d{1,4}(?:-\d{2,8}){2,4})$/;
// An address with the interface it is behind: fe80::1%Vlan10
const ZONED = /^([0-9a-f:.]+)%([A-Za-z][\w./-]*)$/i;
const NET = /^(\d\d(?:\.[0-9a-f]{4}){0,6})\.([0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4})\.00$/i;
// A DHCP client identifier or another long identifier, which often holds a MAC address.
const DOTTED_HEX = /^[0-9a-f]{2,4}(?:\.[0-9a-f]{4}){2,}(?:\.[0-9a-f]{1,4})?$/i;
// Digests, keys and certificates.
const LONG_HEX = /^(?:0x)?[0-9a-f]{16,}$/i;
const HASH = /^\$\d+\$/;
// Every address in a text, with its prefix length.
const ADDRESS = /(?<![\w.:])(?:\d{1,3}(?:\.\d{1,3}){3}(?!\d|\.\d)|(?=[0-9a-f]*:[0-9a-f:]*:)[0-9a-f:]*(?:\d{1,3}(?:\.\d{1,3}){3})?(?![\w:]|\.\d))(?:\/(\d{1,3})(?!\d))?/gi;
// An object identifier, not an address, though 1.3.6.1 would pass for one.
const OID = /^\.?1\.3\.6\.1(\.|$)/;
// Four numbers with zeros in front, which this site does not read as an address.
const QUAD = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const HEX_LINE = /^[0-9a-f]{8}(?:\s+[0-9a-f]{2,8}){2,}$/i;
// A model, as in "license udi pid C9300-48P": only there, as a device may be named after its model.
const MODEL = /^(?:C9\d{3}|C8\d{3}|C11\d{2}|WS-C\d{4}|N[3579]K-|ISR\d{4}|ASR-?\d{4}|CSR\d{4})[A-Z0-9/+-]{0,16}$/;
const BEFORE_MODEL = /^(?:pid|provision|model|type)$/i;
// Image files named as Cisco names them, which say the release. Every part of the name has to be one
// of Cisco's: "isr4431-acme.conf" is not.
const IMAGE = /^(?:bootflash:|flash:|\/)*(?:packages\.conf|((?:nxos|cat9k|c\d{3,4}|isr|asr|csr|ie3x|n\d000)[\w.()-]*)\.(?:bin|pkg))$/i;
const IMAGE_PART = /^(?:\d+[a-z]{0,2}\d{0,2}|[A-Z]{1,2}\d{0,2}|nxos(?:64)?|cat9k|c\d{3,4}[a-z]{0,2}|isr\d*|asr\d*|csr\d*v?|ie3x|n\d000|iosxe|npe|lite|cs|msll|mz|SPA|SSA|rp\d|rpbase|k9|(?:universal|ipbase|ipservices|advipservices|adventerprise)k9)$/;
const isImage = (word: string) => {
	const found = IMAGE.exec(word);
	return !!found && (!found[1] || found[1].split(/[-_.()]+/).every((part) => !part || IMAGE_PART.test(part)));
};
const KEPT_LINES = /^(?:Building configuration\.\.\.|Current configuration\s*:\s*\d+ bytes|!Command: show (?:running|startup)-config(?: all)?|end)$/i;

const PRIVATE_AS = (n: number) => n === 0 || (n >= 64496 && n <= 65551) || n >= 4200000000 || n === 23456;
const AS_POSITION = /\b(?:bgp|remote-as|local-as|confederation\s+identifier|rmt-as)\s+(\d+(?:\.\d+)?)(?![\w.:])/dgi;
const AS_LISTS = /\b(?:confederation\s+peers|alternate-as|bgp\s.*\bregexp|(?:prepend|replace)(?!\s+last-as)|as-path\s+access-list\s+\S+(?:\s+seq\s+\d+)?\s+(?:permit|deny))\s+(\S.*)$/di;
// Communities as a regular expression: 3356:.*, _(174|3356):[0-9]+_
const COMMUNITY_EXPRESSION = /^[\^$_.*+?()[\]\d|\\:"-]*\d[\^$_.*+?()[\]\d|\\-]*:[\^$_.*+?()[\]\d|\\:"-]*$/;
const COMMUNITY_LINE = /^(?!.*\bsnmp).*\b(?:\S*community\S*|route-target|rd|rt|soo|vpls-id|comm-list)\b/i;
const PROMPT = /^((?=[\w.-]*[A-Za-z])\w[\w.-]*|(?=\())((?:\/[A-Za-z]\w*)?(?:\([\w-]+\))?[#>]\s*)(.*)$/;
// What a comparison of two configurations, an email or a list puts in front of a line.
const DIFF_SIGN = /^(?:[-+]\s*|>\s*|[<|*•]\s+)+(?=[a-z!#])/i;
const PREFIX_WORDS = /^(?:(?:no|default|do)\s+(?=\S))+/i;

// What stands before the command on a line: a prompt or the sign of a comparison, and then "no",
// "default" or "do". The rules read the command after them.
function beforeCommand(trimmed: string) {
	const prompt = PROMPT.exec(trimmed);
	const head = prompt ? prompt[1] + prompt[2] : (DIFF_SIGN.exec(trimmed)?.[0] ?? '');
	const lead = head + (PREFIX_WORDS.exec(trimmed.slice(head.length))?.[0] ?? '');
	return { device: prompt?.[1], head, command: trimmed.slice(lead.length), lead };
}

// What a terminal leaves in a copied configuration: color codes, and "--More--" with the spaces that
// wiped it, in front of the next line. Invisible characters could hide a word from the rules.
const readable = (source: string) =>
	source
		.replace(/\x1b\[[\d;?]*[A-Za-z]/g, '')
		.replace(/ ?<?-- ?More ?--(?:\([^)\n]*\))?>?(?:[ \x08\r]*[\x08\r](?!\n)| {0,9})/gi, '')
		.replace(/[\x00\x08\x1b]|\p{Cf}/gu, '')
		.replace(/[\u00a0\u2000-\u200a\u202f\u3000]/g, ' ')
		.replace(/\r\n?/g, '\n')
		.normalize('NFC');

// "key x" at the end of a command no rule knows, and the commands where x is no secret.
const LAST_KEY = /\skey\s+(?!chain\b|\d{1,3}$)(?<s>\S.*)$/di;
const KEY_COMMANDS = /^(?:crypto|ssh|key|show|clear|debug|match|collect|flow|feature|s?ntp|mka|cts|aaa|ip\s+ssh)\b/i;

// What show output is made of besides words: ages, the parts of a transceiver's name, a sequence number.
const SHOW_VALUE = /^(?:(?:\d+[ywdhms])+|\d+(?:\.\d+)?[kmgt]?|a-(?:full|half|\d+g?)|\d+g?base-?[a-z]{1,4}\d{0,2}|(?:sfp|qsfp|sfp28|qsfp28|cfp2?)-\w+(?:-[a-z]{1,4}\d{0,2})*|(?:gig|ten|fas|fiv|twe|for|hun|two|app|ser)\d[\d/.]*|(?:0x)?8[0-9a-f]{7}|0x[0-9a-f]{1,8})$/i;
// A routing process as NX-OS names it: ospf-1, bgp-65000.
const SHOW_SOURCE = /^(ospf|ospfv3|eigrp|isis|rip|bgp|hmm|am|static)-(\S+)$/;

// How many double quotes stand between two places of a line.
const quotesIn = (tokens: Token[], from: number, to: number) => tokens.reduce((n, t) => n + [...t.text].filter((c, i) => c === '"' && t.at + i >= from && t.at + i < to).length, 0);
// An identifier in hexadecimal, which may hold an address: "client-identifier 0100.1122", "option 43 hex 0104".
const isIdentifier = (tokens: Token[], i: number) => /^client-id(?:entifier)?$/i.test(tokens[i - 1]?.text) || (/^hex$/i.test(tokens[i - 1]?.text) && tokens.slice(0, i).some((t) => /^(?:option|client-id|relay-information)$/i.test(t.text)));

interface Token {
	text: string;
	at: number;
	out?: string;
	change?: Change;
	// Not to be looked at again.
	done?: boolean;
}

const tokensOf = (line: string): Token[] => [...line.matchAll(/\S+/g)].map((m) => ({ text: m[0], at: m.index }));

// The quotes and brackets around a word, also those of a label: "key":
const EDGES = /^([("'[{]*)(.*?)([)"'\]},;]*|["']:)$/;

export class Sanitizer {
	private addresses: AddressMap;
	constructor(addresses = new AddressMap()) {
		this.addresses = addresses;
	}

	run(source: string, options: Options): Sanitized {
		const text = readable(source);
		const raw = text.split('\n');
		const show = readShowText(text);
		// A line of show output holds no command, so the rules for commands pass over it.
		const inTable = (i: number) => show.lines.has(i + 1) && !show.lines.get(i + 1)!.command;
		const keep = new Set(options.keep);
		// The same address or mask stands on many lines, and is read once.
		const parsedOnce = new Map<string, ReturnType<typeof parseAddress>>();
		const parse = (text: string) => {
			if (!parsedOnce.has(text)) parsedOnce.set(text, parseAddress(text));
			return parsedOnce.get(text)!;
		};
		const checks: Check[] = [];
		const counts = { secrets: 0, names: 0, addresses: 0, texts: 0, words: 0 };
		const secrets = new Map<string, number>();

		// Names, by the lines that define or use them.
		const aliases = new Map<string, string>();
		const numberOf = new Map<string, number>();
		const taken = new Set<string>(text.match(/[A-Za-z0-9]+-\d+/g));
		const nextAlias = (prefix: string) => {
			let alias: string;
			do {
				numberOf.set(prefix, (numberOf.get(prefix) ?? 0) + 1);
				alias = `${prefix}-${numberOf.get(prefix)}`;
			} while (taken.has(alias));
			taken.add(alias);
			return alias;
		};
		const byLetters = new Map<string, string>();
		const bare = (word: string) => EDGES.exec(word)![2];
		const name = (word: string, prefix: string) => {
			if (!word || BUILT_IN.test(word)) return;
			if (aliases.has(word)) return;
			// A name that differs from another only in its capitals is a fault to keep visible: ACL-1 and acl-1.
			const like = byLetters.get(word.toLowerCase());
			const variant = like && [like.toLowerCase(), like.toUpperCase()].find((v) => !taken.has(v));
			if (variant) taken.add(variant);
			const alias = variant || nextAlias(prefix);
			aliases.set(word, alias);
			if (!like) byLetters.set(word.toLowerCase(), alias);
		};
		const namedAt = new Map<number, Set<string>>();
		const addName = (line: number, word: string, prefix: string) => {
			name(word, prefix);
			if (aliases.has(word)) namedAt.set(line, (namedAt.get(line) ?? new Set()).add(word));
		};
		raw.forEach((line, i) => {
			for (const [word, prefix] of show.lines.get(i + 1)?.names ?? []) addName(i, word, prefix);
			if (inTable(i)) return;
			const { device, command } = beforeCommand(line.trim());
			if (device) addName(i, device, 'device');
			for (const [pattern, prefix] of NAME_RULES) {
				const found = pattern.exec(command)?.groups?.n;
				if (found) addName(i, bare(found), prefix);
			}
		});
		for (const { kind, name: word, line } of namesIn(parseTree(raw.map((l, i) => (inTable(i) ? '' : l).replace(DIFF_SIGN, (sign) => sign.replace(/\S/g, ''))).join('\n')))) if (!/[.:]/.test(word) || !parse(word)) addName(line - 1, bare(word), KIND_ALIAS[kind] ?? kind.toUpperCase().replace(/[^A-Z0-9]/g, ''));
		raw.forEach((line, i) => {
			if (inTable(i)) return;
			const found = ANY_NAME.exec(beforeCommand(line.trim()).command)?.groups?.n;
			if (found && !INTERFACE.test(bare(found))) addName(i, bare(found), 'NAME');
		});

		// The addresses of the paste, their first three numbers, and the prefix length each network is
		// written with somewhere, for the lines that leave it out.
		const found = new Set<string>();
		const starts = new Set<string>();
		const starts2 = new Set<string>();
		const networks = new Map(show.networks);
		for (const line of raw)
			for (const m of line.matchAll(ADDRESS)) {
				if (isMask(m[0])) continue;
				const address = m[0].split('/')[0];
				found.add(address);
				if (!address.includes(':')) {
					starts.add(address.slice(0, address.lastIndexOf('.')));
					starts2.add(address.split('.', 2).join('.'));
				}
				const length = m[1] !== undefined ? Number(m[1]) : lengthAfter(line.slice(m.index + m[0].length).trim().split(/\s+/));
				if (length) networks.set(address, Math.max(length, networks.get(address) ?? 0));
			}
		if (options.addresses) {
			const { short4, short6 } = this.addresses.prepare(found);
			if (short4) checks.push({ kind: 'block', lines: [], message: 'There are addresses from so many public blocks that public prefixes shorter than /16 may no longer cover the addresses they covered.' });
			const wide = raw.flatMap((line, i) => ([...line.matchAll(ADDRESS)].some((m) => m[0].includes(':') && this.addresses.losesCover(m[0].split('/')[0], Number(m[1] ?? 128), short6)) ? [i + 1] : []));
			if (wide.length) checks.push({ kind: 'block', lines: wide, message: `A public IPv6 prefix shorter than /${short6 ? 32 : 28} may no longer cover the addresses it covered.` });
		}

		// The lines with a prefix that no longer covers the addresses it covered.
		const uncovered = (covered: Set<number>) => {
			const uses = raw.flatMap((line, i) =>
				[...line.matchAll(ADDRESS)].flatMap((m) => {
					const text = m[0].split('/')[0];
					const parsed = parse(text);
					const length = m[1] !== undefined ? Number(m[1]) : lengthAfter(line.slice(m.index + m[0].length).trim().split(/\s+/));
					// 192.0.0.0 looks like a mask, and is left as it is, but with a length behind it is a network.
					const mask = isMask(text);
					if (!parsed || (mask && !length)) return [];
					const to = mask ? parsed.value : parse(this.addresses.map(text, length ?? networks.get(text)))!.value;
					const zeros = /(?:\.0)*$/.exec(text)![0].length / 2;
					// A network larger than the part of an address that is replaced is no point inside another.
					const point = parsed.family === 4 ? (length ?? networks.get(text) ?? (zeros > 1 ? 32 - 8 * zeros : 32)) >= 24 : (length ?? networks.get(text) ?? 128) >= 64;
					return [{ line: i + 1, family: parsed.family, length, value: parsed.value, to, point }];
				}),
			);
			const lines = new Set<number>();
			for (const family of [4, 6] as const) {
				const own = new Map(uses.filter((u) => u.family === family && u.point).map((u) => [`${u.value} ${u.to}`, u]));
				// Each address gets a number. The addresses in a block are next to each other in a sorted list, so
				// the block holds the same ones when their numbers add up to the same, before and after.
				const points = [...own.values()].map((u) => ({ ...u, id: 1 + Math.floor(Math.random() * 2 ** 32) }));
				const sorted = (key: 'value' | 'to') => {
					const list = [...points].sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0));
					const sums = [0];
					for (const { id } of list) sums.push(sums.at(-1)! + id);
					const sumBelow = (value: bigint) => {
						let [low, high] = [0, list.length];
						while (low < high) {
							const middle = (low + high) >> 1;
							if (list[middle][key] < value) low = middle + 1;
							else high = middle;
						}
						return sums[low];
					};
					return (address: bigint, rest: bigint) => sumBelow(((address >> rest) + 1n) << rest) - sumBelow((address >> rest) << rest);
				};
				const [before, after] = [sorted('value'), sorted('to')];
				const bits = family === 4 ? 32 : 128;
				for (const { line, length, value, to } of uses.filter((u) => u.family === family)) {
					if (!length || length >= bits || covered.has(line)) continue;
					const rest = BigInt(bits - length);
					if (before(value, rest) !== after(to, rest)) lines.add(line);
				}
			}
			return [...lines].sort((a, b) => a - b);
		};
		if (options.addresses) {
			const lines = uncovered(new Set(checks.flatMap((c) => c.lines)));
			if (lines.length) checks.push({ kind: 'block', lines, message: 'This prefix does not cover the same addresses of the paste as before.' });
		}

		// AS numbers: a public one names its owner. Each gets one from the ranges for documentation.
		const asNumbers = new Map<number, string>();
		const numbers = new Set(text.match(/\d+/g));
		let nextAs = 64496;
		const asn = (n: string) => {
			const value = n.includes('.') ? Number(n.split('.')[0]) * 65536 + Number(n.split('.')[1]) : Number(n);
			if (!options.addresses || PRIVATE_AS(value)) return n;
			if (!asNumbers.has(value)) {
				while (numbers.has(String(nextAs)) || (nextAs > 64511 && nextAs < 65536)) nextAs++;
				asNumbers.set(value, String(nextAs++));
			}
			return asNumbers.get(value)!;
		};
		// Public AS numbers named as such somewhere: "3356:100" is one of theirs on any line.
		const knownAs = new Set<string>();
		for (const line of raw) for (const m of line.matchAll(AS_POSITION)) if (asn(m[1]) !== m[1]) knownAs.add(m[1]);
		for (const [n, { as }] of show.lines)
			for (const [from, to] of as) {
				const number = raw[n - 1].slice(from, to);
				if (asn(number) !== number) knownAs.add(number);
			}
		// IS-IS system IDs, which are often made from an address or a MAC address.
		const systems = new Map<string, string>();
		const system = (id: string) => {
			if (!systems.has(id)) systems.set(id, (systems.size + 1).toString(16).padStart(12, '0').replace(/(.{4})(?=.)/g, '$1.'));
			return systems.get(id)!;
		};
		const macs = new Map<string, string>();
		const mac = (value: string) => {
			const digits = value.toLowerCase().replace(/[^0-9a-f]/g, '');
			// Group addresses, and those of HSRP and VRRP, are the protocol's.
			if (/^(0*f*|f*0*)$/.test(digits) || /^(01005e|0180c2|01000c|3333|00000c07ac|00000c9ff|00005e000|0+$)/.test(digits)) return value;
			if (!macs.has(digits)) macs.set(digits, `0200${(macs.size + 1).toString(16).padStart(8, '0')}`);
			const out = macs.get(digits)!;
			const four = /^[^.:-]{4}([.:])/.exec(value);
			if (four) return out.replace(/(.{4})(?=.)/g, `$1${four[1]}`);
			return /^\w+$/.test(value) ? out : out.replace(/(.{2})(?=.)/g, value.includes(':') ? '$1:' : '$1-');
		};

		const wwns = new Map<string, string>();
		const wwn = (value: string) => {
			const key = value.toLowerCase();
			if (/^(?:00:)+00$/.test(key)) return value;
			if (!wwns.has(key)) wwns.set(key, `${key.slice(0, 6)}02:00:00:${(wwns.size + 1).toString(16).padStart(6, '0').replace(/(.{2})(?=.)/g, '$1:')}`);
			return wwns.get(key)!;
		};

		const unknown = new Map<string, { alias: string; lines: Set<number> }>();
		const kept = new Map<string, Set<number>>();
		const out: OutputLine[] = [];
		const secret = (value: string, line: number) => {
			counts.secrets++;
			// In a longer text, a command word is not the secret by itself.
			const parts = value.split(/\s+/).map(bare).filter((part) => part);
			for (const part of parts) if (!secrets.has(part) && (parts.length === 1 || !VOCABULARY.has(part))) secrets.set(part, line);
		};

		const mapAddresses = (word: string, after: string[]) =>
			word.replace(ADDRESS, (whole, length?: string) => {
				const address = length === undefined ? whole : whole.slice(0, whole.lastIndexOf('/'));
				if (!parse(address) || isMask(address)) return whole;
				const to = this.addresses.map(address, length !== undefined ? Number(length) : (lengthAfter(after) ?? networks.get(address)));
				return length === undefined ? to : `${to}/${length}`;
			});

		// Addresses in other shapes, when the paste has the address itself: the last four numbers of an
		// object identifier, "10-1-1-1", and the first three numbers, as in "include 10.1.1." or a pattern.
		const mapParts = (word: string) => {
			if (OID.test(word)) {
				const parts = word.split('.');
				const address = parts.slice(-4).join('.');
				return parts.length > 8 && found.has(address) ? [...parts.slice(0, -4), mapAddresses(address, [])].join('.') : word;
			}
			// More than four numbers with dots: an address with a port behind it, or an index that ends in one.
			const numbers = word.split('.');
			if (numbers.length > 4 && numbers.every((n) => /^\d+$/.test(n)))
				for (let at = 0; at + 4 <= numbers.length; at++) {
					const address = numbers.slice(at, at + 4).join('.');
					if (found.has(address)) return [...numbers.slice(0, at), mapAddresses(address, []), ...numbers.slice(at + 4)].join('.');
				}
			const dashed = word.replaceAll('-', '.');
			if (!word.includes('.') && QUAD.test(dashed) && parseAddress(dashed)) return mapAddresses(dashed, []).replaceAll('.', '-');
			const two = /^(\W*)(\d{1,3})(\\?\.)(\d{1,3})\3(?!\d)/.exec(word);
			if (two && starts2.has(`${two[2]}.${two[4]}`)) return two[1] + mapAddresses(`${two[2]}.${two[4]}.0.0`, ['/16']).split('.').slice(0, 2).join(two[3]) + word.slice(two[1].length + two[2].length + two[3].length + two[4].length);
			return word.replace(/(?<![\d.])\d{1,3}(\\?\.)\d{1,3}\1\d{1,3}(?!\d|\\?\.\d)/g, (whole, dot: string) => {
				const start = whole.replaceAll('\\', '');
				return starts.has(start) ? mapAddresses(`${start}.0`, ['/24']).split('.').slice(0, 3).join(dot) : whole;
			});
		};

		// A device ID of CDP or LLDP. The host name gets the replacement it has in a prompt or a hostname
		// command; its domain and serial number stand in no other place.
		const ends = new Map<string, string>();
		const end = (text: string, prefix: string) => {
			if (!ends.has(text)) ends.set(text, nextAlias(prefix));
			return ends.get(text)!;
		};
		const deviceId = (id: string) => {
			const { host, domain, serial } = deviceParts(id);
			if (!host) return null;
			return `${aliases.get(host) ?? host}${domain && `.${end(domain, 'domain')}`}${serial && `(${end(serial, 'serial')})`}`;
		};

		// One word of a line of show output: what the device prints stays, and an address or a name in it
		// is replaced. False when a part of it is none of these.
		const readShowWord = (token: Token, { words, names: own, hexAddress, communities }: ShowLine): boolean => {
			let change: Change | undefined;
			let plain = true;
			const as = (number: string) => {
				const to = asn(number);
				if (to !== number) change = 'address';
				return to;
			};
			const isOwn = (word: string) => aliases.has(word) && own.some(([name]) => name === word);
			const alias = (word: string) => {
				if (!options.names) return word;
				change = 'name';
				return aliases.get(word)!;
			};
			const part = (word: string): string => {
				if (isOwn(word)) return alias(word);
				const source = SHOW_SOURCE.exec(word);
				if (source) return `${source[1]}-${/^\d+(?:\.\d+)?$/.test(source[2]) ? (source[1] === 'bgp' ? as(source[2]) : source[2]) : isOwn(source[2]) ? alias(source[2]) : part(source[2])}`;
				if (hexAddress && /^0x[0-9a-f]{7,8}$/i.test(word)) {
					if (!options.addresses) return word;
					change = 'address';
					const value = BigInt(word);
					const dotted = [24n, 16n, 8n, 0n].map((shift) => (value >> shift) & 255n).join('.');
					return `0x${parseAddress(this.addresses.map(dotted))!.value.toString(16)}`;
				}
				// "preempt." and "off." end a sentence.
				if (words.has(word.replace(/\.$/, '')) || VOCABULARY.has(word) || INTERFACE.test(word) || BUILT_IN.test(word) || SHOW_VALUE.test(word) || NUMBER.test(word) || (aliases.has(word) && !options.names)) return word;
				if (aliases.has(word)) return alias(word);
				plain = false;
				return word;
			};
			const pieces = (text: string) =>
				(communities ? text.replace(/(?<![\d.]|[\d\]]:)(\d+(?:\.\d+)?)(?=:[\d])/g, (number) => as(number)) : text)
					// The colons of a MAC address are no marks between words.
					.split(/([0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}|[0-9a-f]{2}(?::[0-9a-f]{2}){5})(?![\w.:])/i)
					.map((each, i) => {
						if (i % 2 === 0) return each.replace(/[^\s()[\]{}"',;:%<>/*=|#&+@]+/g, (word) => part(word));
						if (!options.addresses) return each;
						change = 'address';
						return mac(each);
					})
					.join('');
			let at = 0;
			let out = '';
			// "3356:1:10.0.0.0/8" and "RT:10.0.0.1:5": an address behind a colon that is not an IPv6 one.
			const whole = [...token.text.matchAll(ADDRESS)].filter((m) => parse(m[0].split('/')[0]));
			for (const m of whole.length ? whole : token.text.matchAll(/(?<=[:[])\d{1,3}(?:\.\d{1,3}){3}(?!\d|\.\d)(?:\/\d{1,2}(?!\d))?/g)) {
				if (!parse(m[0].split('/')[0])) continue;
				const mapped = options.addresses ? mapAddresses(m[0], tokensOf(token.text.slice(m.index + m[0].length)).map((t) => t.text)) : m[0];
				if (mapped !== m[0]) change = 'address';
				out += pieces(token.text.slice(at, m.index)) + mapped;
				at = m.index + m[0].length;
			}
			out += pieces(token.text.slice(at));
			if (!plain) return false;
			if (out !== token.text && change) {
				Object.assign(token, { out, change });
				if (change === 'address') counts.addresses++;
			}
			return true;
		};

		// One word that no rule has accounted for.
		const readWord = (token: Token, i: number, tokens: Token[], line: number, freeText: boolean) => {
			const [, head, word, tail] = EDGES.exec(token.text)!;
			const put = (to: string, change: Change) => {
				if (to === word) return;
				token.out = head + to + tail;
				token.change = change;
				if (change === 'address') counts.addresses++;
				if (change === 'name') counts.names++;
			};
			if (!word || word === REMOVED) return;
			// A name that is also a command word, or a number, is only a name where a rule found one.
			const common = VOCABULARY.has(word) || NUMBER.test(word) || INTERFACE.test(word);
			if (aliases.has(word) && (!common || namedAt.get(line)?.has(word))) {
				if (!options.names) return;
				if (!common || lastOf(tokens, word) === i) return put(aliases.get(word)!, 'name');
			}
			if (keep.has(word)) {
				kept.set(word, (kept.get(word) ?? new Set()).add(line));
				return;
			}
			const scheme = /^([a-z][a-z0-9+.-]*:\/\/)(.+)$/i.exec(word);
			if (scheme) {
				secret(scheme[2], line);
				return put(`${scheme[1]}${REMOVED}`, 'secret');
			}
			if (PHONE.test(word) && word.replace(/\D/g, '').length > 8 && !QUAD.test(word.replaceAll('-', '.'))) return put(REMOVED, 'text');
			const zoned = ZONED.exec(word);
			if (zoned && parseAddress(zoned[1]) && INTERFACE.test(zoned[2])) return options.addresses ? put(`${mapAddresses(zoned[1], [])}%${zoned[2]}`, 'address') : undefined;
			if (LONG_HEX.test(word) || HASH.test(word)) {
				secret(word, line);
				return put(REMOVED, 'secret');
			}
			if (options.addresses) {
				if (MAC.test(word) || (PLAIN_MAC.test(word) && /\bmac\b/i.test(tokens.slice(Math.max(0, i - 2), i).map((t) => t.text).join(' ')))) return put(mac(word), 'address');
				if (WWN.test(word)) return put(wwn(word), 'address');
				const net = NET.exec(word);
				if (net) return put(`${net[1]}.${system(net[2].toLowerCase())}.00`, 'address');
			} else if (MAC.test(word) || WWN.test(word) || NET.test(word)) return;
			const mapped = OID.test(word) ? word : mapAddresses(word, tokens.slice(i + 1, i + 3).map((t) => t.text));
			const rest = OID.test(word) ? '' : word.replaceAll('\\', '').replace(ADDRESS, (whole) => (parse(whole.split('/')[0]) ? ' ' : whole));
			// Addresses with nothing but numbers around them: a prefix, a range, a port.
			if (rest.includes(' ') && !/[a-z]/i.test(rest)) {
				if (!options.addresses || rest === ' ' && isMask(word)) return;
				if (!word.includes('\\')) return put(mapped, 'address');
			} else if (!isIdentifier(tokens, i) && ((NUMBER.test(word) && !QUAD.test(word) && !DOTTED_HEX.test(word)) || HEX.test(word) || PUNCTUATION.test(word) || (EXPRESSION.test(word) && !QUAD.test(word) && !DOTTED_HEX.test(word)))) return options.addresses ? put(mapParts(word), 'address') : undefined;
			if (VOCABULARY.has(word) || show.lines.get(line + 1)?.words.has(word) || (i === 0 && VOCABULARY.has(word.toLowerCase())) || INTERFACE.test(word) || ENCAPSULATION.test(word) || BUILT_IN.test(word) || isImage(word) || (MODEL.test(word) && BEFORE_MODEL.test(tokens[i - 1]?.text))) return;
			// "10,Vlan20" and other lists of what may stay.
			if (/^[\w./-]+(,[\w./-]+)+$/.test(word) && word.split(',').every((part) => NUMBER.test(part) || INTERFACE.test(part) || VOCABULARY.has(part))) return;
			if (freeText && !options.text) return;
			if (!unknown.has(word)) unknown.set(word, { alias: nextAlias('word'), lines: new Set() });
			unknown.get(word)!.lines.add(line);
			counts.words++;
			put(unknown.get(word)!.alias, 'word');
		};

		// Marks what a rule found, whole words at a time.
		const hide = (tokens: Token[], from: number, to: number, change: Change) => {
			let first: Token | null = null;
			let last: Token | null = null;
			for (const token of tokens) {
				if (token.at + token.text.length <= from || token.at >= to || token.done) continue;
				const lead = token.at < from ? token.text.slice(0, from - token.at) : '';
				token.out = first ? '' : lead + REMOVED;
				token.change = change;
				token.done = true;
				first ??= token;
				last = token;
			}
			// The quote that closes a command written in quotes stays.
			const quotes = quotesIn(tokens, from, to);
			if (first && quotes % 2 && last!.text.endsWith('"') && !first.text.slice(Math.max(0, from - first.at)).startsWith('"')) first.out += '"';
			return !!first;
		};

		// In the columns of show output the next word keeps its place where the replacement leaves room.
		const write = (line: number, indent: string, body: string, tokens: Token[], columns = false) => {
			const pieces: Piece[] = indent ? [[indent]] : [];
			let at = 0;
			// How far the line has been written, and whether the owner's text was last taken out of it.
			let column = 0;
			let shortened = false;
			const plain = (s: string) => {
				if (!s) return;
				const last = pieces.at(-1);
				if (last && !last[1]) last[0] += s;
				else pieces.push([s]);
			};
			for (const token of tokens) {
				let gap = token.out === '' ? '' : body.slice(at, token.at);
				if (columns && at && (gap.length > 1 || (gap && shortened))) gap = ' '.repeat(Math.max(1, token.at - column));
				plain(gap);
				if (token.out !== '') {
					column += gap.length + (token.out ?? token.text).length;
					shortened = token.change === 'text';
				}
				if (token.out === undefined) plain(token.text);
				else if (token.out) pieces.push([token.out, token.change]);
				at = token.at + token.text.length;
			}
			out.push({ line: line + 1, pieces });
		};
		const whole = (line: number, words: string, change: Change = 'text') => out.push({ line: line + 1, pieces: [[words, change]] });

		// The section a line is in, for "key", which is a secret or a number by it.
		let inKeyChain = false;
		// HSRP on NX-OS, where the password may follow "authentication" with nothing between.
		let inHsrp = false;
		for (let i = 0; i < raw.length; i++) {
			const rawLine = raw[i].replace(/\s+$/, '');
			const indent = /^\s*/.exec(rawLine)![0];
			const trimmed = rawLine.trim();
			if (!trimmed || /^[!#\s]+$/.test(trimmed) || KEPT_LINES.test(trimmed)) {
				out.push({ line: i + 1, pieces: rawLine ? [[rawLine]] : [] });
				continue;
			}

			const { device, head, command, lead } = beforeCommand(trimmed);
			const body = trimmed.slice(head.length);
			const readTokens = (part: string) => {
				const tokens = tokensOf(part.slice(head.length)).map((t) => ({ ...t, at: t.at + head.length }));
				if (head) {
					const first: Token = { text: head.trimEnd(), at: 0, done: true };
					if (device && options.names && aliases.has(device)) {
						Object.assign(first, { out: aliases.get(device)! + first.text.slice(device.length), change: 'name' });
						counts.names++;
					}
					tokens.unshift(first);
				}
				return tokens;
			};

			const shown = show.lines.get(i + 1);
			if (shown && !shown.command) {
				const tokens = tokensOf(trimmed);
				if (shown.text) {
					const [from, to] = shown.text.map((at) => at - indent.length);
					const text = trimmed.slice(from, to);
					if (options.text) {
						hide(tokens, from, to, 'text');
						counts.texts++;
					} else {
						const found = LAST_RESORT.exec(text)?.indices?.groups?.s;
						if (found && hide(tokens, from + found[0], to, 'secret')) {
							secret(text.slice(found[0]), i);
							checks.push({ kind: 'secret', lines: [i + 1], message: 'This text has a word such as “password”, so everything after that word was removed.' });
						}
						for (const token of tokens) if (!token.done && token.at >= from && token.at < to) {
							readWord(token, 1, tokens, i, true);
							token.done = true;
						}
					}
				}
				const inside = (span: [number, number] | undefined, token: Token) => !!span && token.at + token.text.length > span[0] - indent.length && token.at < span[1] - indent.length;
				if (options.names && shown.device) {
					const to = deviceId(rawLine.slice(...shown.device));
					// The name can touch the port behind it, and hold spaces.
					if (to) for (const token of tokens.filter((each) => inside(shown.device, each))) {
						const tail = token.text.slice(shown.device[1] - indent.length - token.at);
						const first = token.at === shown.device[0] - indent.length;
						Object.assign(token, { out: tail ? `${first ? to : ''} `.padEnd(shown.device[1] - indent.length - token.at) + tail : first ? to : '', change: 'name' });
					}
				}
				for (const token of tokens) if (inside(shown.model, token) || (!options.names && inside(shown.device, token) && deviceParts(rawLine.slice(...shown.device!)).host)) token.done = true;
				for (const [from, to] of shown.as) {
					const token = tokens.find((t) => !t.done && t.at <= from - indent.length && t.at + t.text.length >= to - indent.length);
					const number = rawLine.slice(from, to);
					if (!token || asn(number) === number) continue;
					// Two numbers can stand in one word of a set: {3356,174}.
					const at = (token.out ?? token.text).search(new RegExp(`(?<![\\d.])${number.replace('.', '\\.')}(?![\\d.]*\\d)`));
					if (at < 0) continue;
					const now = token.out ?? token.text;
					Object.assign(token, { out: now.slice(0, at) + asn(number) + now.slice(at + number.length), change: 'address' });
					counts.addresses++;
				}
				tokens.forEach((token, n) => {
					if (token.done || token.out !== undefined || readShowWord(token, shown)) return;
					readWord(token, n, tokens, i, false);
				});
				write(i, indent, trimmed, tokens, true);
				continue;
			}

			// Blocks: a banner, a certificate, a public key.
			const banner = /^((?:(?:no|default|do)\s+)?(?:banner\s+(?!\^C)\S+\s+|banner\s+(?=\^C)|aaa\s+authentication\s+(?:banner|fail-message)\s+|(?:vacant|refuse|busy)-message\s+|menu\s+\S+\s+(?:title|prompt)\s+|(?:.*\s)?(?:login-string|auth-proxy-banner\s+(?:http|ftp|telnet))\s+|(?!.*character\b).*\s(?=(?:\^C|\x03))))(\^C|\S)(.*)$/i.exec(body);
			if (banner && !DESCRIPTION.test(command)) {
				const [, start, mark, rest] = banner;
				let last = i;
				if (!rest.includes(mark)) {
					last = raw.findIndex((l, n) => n > i && l.includes(mark));
					if (last < 0) {
						last = i;
						checks.push({ kind: 'block', lines: [i + 1], message: 'The end of this banner was not found, so the lines after it were read as commands.' });
					}
				}
				counts.texts++;
				const tokens = readTokens(head + start);
				tokens.forEach((t, n) => t.done || readWord(t, n, tokens, i, false));
				write(i, indent, head + start, tokens);
				out.at(-1)!.pieces.push([`${/\s*$/.exec(start)![0]}${mark}`], [REMOVED, 'text'], [mark]);
				i = last;
				continue;
			}
			if (/-----BEGIN /.test(trimmed)) {
				const last = raw.findIndex((l, n) => n >= i && /-----END /.test(l));
				if (last < 0) checks.push({ kind: 'block', lines: [i + 1], message: 'The end of this certificate or key was not found, so the lines after it were read as commands.' });
				counts.secrets++;
				whole(i, REMOVED, 'secret');
				if (last >= 0) i = last;
				continue;
			}
			if (/^[!#]/.test(body)) {
				counts.texts++;
				if (/^[!#\s]+$/.test(body)) out.push({ line: i + 1, pieces: [[rawLine]] });
				else {
					const tokens = readTokens(head);
					write(i, indent, head, tokens);
					out.at(-1)!.pieces.push([`${/\s*$/.exec(head)![0]}${body[0]} `], [REMOVED, 'text']);
				}
				continue;
			}

			// The last line of a certificate can be short. A line that starts with digits is no command either:
			// a terminal broke the secret in the line above it.
			const above = out.at(-1);
			const hexRest = /^[0-9a-f]{2,8}(?:\s+[0-9a-f]{2,8})?$/i.test(trimmed) && i > 0 && HEX_LINE.test(raw[i - 1].trim());
			const broken = !indent && /^(?=\w*\d)[0-9a-f]{5,}(?:\s|$)/i.test(trimmed) && above?.line === i && above.pieces.at(-1)?.[1] === 'secret';
			if (broken) {
				const [first] = trimmed.split(/\s/);
				secret(first, i);
				const tokens = tokensOf(trimmed);
				Object.assign(tokens[0], { out: REMOVED, change: 'secret', done: true });
				tokens.forEach((t, n) => t.done || readWord(t, n, tokens, i, false));
				write(i, indent, trimmed, tokens);
				checks.push({ kind: 'secret', lines: [i + 1], message: 'This line starts with digits and follows a secret, so it was taken for the rest of that secret and removed.' });
				continue;
			}
			if (HEX_LINE.test(trimmed) || hexRest) {
				counts.secrets++;
				whole(i, indent + REMOVED, 'secret');
				continue;
			}

			const tokens = readTokens(trimmed);

			// Lines of hexadecimal or of a key, until "quit" or "exit".
			if (/^(?:certificate\s|key-string$)/i.test(command)) {
				const last = raw.findIndex((l, n) => n > i && /^\s*(?:quit|exit)\s*$/i.test(l));
				const next = raw.findIndex((l, n) => n > i && /^\S/.test(l) && !/^(?:[0-9A-F\s]+|\S+)$/i.test(l));
				tokens.forEach((t, n) => t.done || readWord(t, n, tokens, i, false));
				write(i, indent, trimmed, tokens);
				if (last > i && (next < 0 || last <= next) && raw.slice(i + 1, last).every((l) => /^\s*(?:\S+|[0-9A-F\s]*)\s*$/i.test(l))) {
					counts.secrets++;
					whole(i + 1, `${indent} ${REMOVED}`, 'secret');
					i = last - 1;
				}
				continue;
			}

			if (/^key\s+chain\s/i.test(command)) inKeyChain = true;
			else if (inKeyChain && !/^(?:key\s|key-string|key-octet-string|accept-lifetime|send-lifetime|cryptographic-algorithm|send-id|recv-id|include-tcp-options|accept-ao-mismatch|description|lifetime|exit)/i.test(command)) inKeyChain = false;

			if (/^hsrp\s+\d/i.test(command)) inHsrp = true;
			else if (/^(?:interface|router|vrf|vlan|line)\b/i.test(command)) inHsrp = false;

			// `from` is where in the command to start, for a command inside another line.
			const mark = (pattern: RegExp, change: Change, from = 0) => {
				const range = pattern.exec(command.slice(from))?.indices?.groups?.s;
				if (!range) return false;
				const value = command.slice(from + range[0], from + range[1]);
				if (!hide(tokens, from + range[0] + lead.length, from + range[1] + lead.length, change)) return false;
				if (value === REMOVED) return true;
				if (change === 'secret') secret(value, i);
				else counts.texts++;
				return true;
			};

			const description = DESCRIPTION.test(command);
			if (description && options.text) mark(DESCRIPTION, 'text');
			else if (description) {
				if (mark(LAST_RESORT, 'secret')) checks.push({ kind: 'secret', lines: [i + 1], message: 'This text has a word such as “password”, so everything after that word was removed.' });
			} else if (OWNER.test(command)) mark(OWNER, 'text');
			else if (!NO_SECRET.some((pattern) => pattern.test(command))) {
				let known = false;
				for (const pattern of SECRET_RULES) known = mark(pattern, 'secret') || known;
				if (/^key\s/i.test(command) && !/^key\s+(chain|config-key)\s/i.test(command) && !(inKeyChain && /^key\s+[0-9a-f]{1,10}$/i.test(command))) known = mark(SECTION_KEY, 'secret') || known;
				if (inHsrp) known = mark(HSRP_KEY, 'secret') || known;
				if (!known && mark(LAST_RESORT, 'secret')) {
					known = true;
					checks.push({ kind: 'secret', lines: [i + 1], message: 'No rule knows this command. It has a word such as “password”, so everything after that word was removed.' });
				}
				let inside = false;
				for (const { index } of command.matchAll(COMMAND_STARTS)) {
					// Once a rule has read the line, only another command behind a mark counts: "a ; b".
					if (!index || (known && !/["'`|;]\s*$/.test(command.slice(0, index)))) continue;
					const from = index + (PREFIX_WORDS.exec(command.slice(index))?.[0].length ?? 0);
					for (const pattern of SECRET_RULES) inside = mark(pattern, 'secret', from) || inside;
				}
				if (inside) checks.push({ kind: 'secret', lines: [i + 1], message: 'A command inside this line holds a secret, so that was removed.' });
				if (!known && !inside && LABELLED.map((pattern) => mark(pattern, 'secret')).some(Boolean)) checks.push({ kind: 'secret', lines: [i + 1], message: 'What follows a label such as “key:” or “community:” may be a secret, so it was removed.' });
				if (!known && !inside && !KEY_COMMANDS.test(command) && mark(LAST_KEY, 'secret')) checks.push({ kind: 'secret', lines: [i + 1], message: 'No rule knows this command. The word after “key” may be a secret, so it was removed.' });
			}

			// The old way to write a community: the AS number in the upper 16 bits of one number.
			if (options.addresses && /^(?:set\s+community|ip\s+community-list|\d+\s+(?:permit|deny))\b.*\s\d{6,10}\b/i.test(command) && COMMUNITY_LINE.test(command))
				for (const token of tokens)
					if (!token.done && /^\d{5,10}$/.test(token.text) && Number(token.text) > 65535) {
						const value = Number(token.text);
						Object.assign(token, { out: `${asn(String(Math.floor(value / 65536)))}:${value % 65536}`, change: 'address', done: true });
						counts.addresses++;
					}
			if (options.addresses) {
				const replaceAt = (from: number, value: string) => {
					const token = tokens.find((t) => !t.done && t.at === from + lead.length);
					if (!token) return;
					const to = token.text.replace(/^\d+(?:\.\d+)?/, asn(value));
					if (to !== token.text) {
						Object.assign(token, { out: to, change: 'address' });
						counts.addresses++;
					}
					token.done = true;
				};
				for (const position of command.matchAll(AS_POSITION)) replaceAt(position.indices![1]![0], position[1]);
				// An address written as one number.
				const decimal = /^(?:bgp\s+cluster-id|cluster-id|area|network\s.*\sarea|(?:ip\s+|ipv6\s+)?ospf\s.*\sarea)\s+(\d{8,10})\b/di.exec(command);
				const decimalToken = decimal && tokens.find((t) => !t.done && t.at === decimal.indices![1]![0] + lead.length);
				if (decimalToken && Number(decimal[1]) < 2 ** 32) {
					const value = Number(decimal[1]);
					const to = this.addresses.map([24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join('.'));
					Object.assign(decimalToken, { out: String(parseAddress(to)!.value), change: 'address', done: true });
					counts.addresses++;
				}
				const list = AS_LISTS.exec(command);
				const community = COMMUNITY_LINE.test(command);
				for (const token of tokens) {
					if (token.done) continue;
					let to = token.text;
					if (list && token.at >= list.indices![1]![0] + lead.length && EXPRESSION.test(bare(to))) to = to.replace(/(?<![\d[-])\d+(?![\d\]-])/g, (n) => asn(n));
					else if ((community || knownAs.has(/^\W*(\d+(?:\.\d+)?):\d+\W*$/.exec(to)?.[1] ?? '')) && /^\W*\d+(?:\.\d+)?(?::\d+){1,2}\W*$/.test(to))
						// The number after the colon can be an AS too: 65000:3356, "not to 3356".
						to = to.replace(/\d+(?:\.\d+)?/g, (n, at: number) => (at <= to.search(/\d/) || knownAs.has(n) ? asn(n) : n));
					else if (community && COMMUNITY_EXPRESSION.test(to) && to.search(ADDRESS) < 0) to = to.replace(/(?<![\d[-])\d+(?![\d\]-])/g, (n, at: number) => (to.includes(':', at) || knownAs.has(n) ? asn(n) : n));
					else continue;
					if (to !== token.text) {
						Object.assign(token, { out: to, change: 'address' });
						counts.addresses++;
					}
					token.done = true;
				}
			}

			tokens.forEach((token, n) => {
				if (!token.done) readWord(token, n, tokens, i, description);
			});
			// A number where a key may be.
			tokens.forEach((token, n) => {
				if (token.done || token.out !== undefined || !n || inKeyChain || !(/^\d{4,}$/.test(token.text) || HEX.test(token.text)) || NTP_KEY_ID.test(command) || !KEY_WORDS.has(tokens[n - 1].text.toLowerCase())) return;
				Object.assign(token, { out: REMOVED, change: 'secret' });
				secret(token.text, i);
				checks.push({ kind: 'secret', lines: [i + 1], message: `The number after “${tokens[n - 1].text}” may be a key, so it was removed.` });
			});
			write(i, indent, trimmed, tokens);
		}

		for (const { line } of show.unknown) checks.push({ kind: 'block', lines: [line], message: 'The tool does not know the output of this command, so most of its words were replaced.' });

		this.secondLook(out, { secrets, aliases, options, checks, counts });

		for (const [word, { alias, lines }] of unknown) checks.push({ kind: 'word', lines: [...lines].map((l) => l + 1), word, alias, message: '' });
		for (const [word, lines] of kept) checks.push({ kind: 'kept', lines: [...lines].map((l) => l + 1), word, message: '' });
		// A public AS number that also stands where no rule reads it as one.
		for (const as of knownAs) {
			const lines = /^\d{1,3}$/.test(as) ? [] : out.filter((row) => row.pieces.some(([text, change]) => !change && text.split(/[^\d.]+/).includes(as))).map((row) => row.line);
			if (lines.length) checks.push({ kind: 'left', lines, word: as, message: 'is an AS number that was replaced on another line. Here it looks like an ordinary number, so it was left.' });
		}
		counts.names = options.names ? new Set([...aliases.keys()]).size : 0;
		return { lines: out, counts, checks };
	}

	// Reads the output once more for anything already hidden elsewhere: a password repeated in a
	// description, a host name inside another word.
	private secondLook(out: OutputLine[], { secrets, aliases, options, checks, counts }: { secrets: Map<string, number>; aliases: Map<string, string>; options: Options; checks: Check[]; counts: Sanitized['counts'] }) {
		const quoted = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const plain = (word: string) => VOCABULARY.has(word) || NUMBER.test(word) || INTERFACE.test(word);
		// Names and secrets have no spaces, so each distinct word is looked through once.
		const swap = (words: string[], flags: string, whole: boolean, to: (found: string) => string, change: Change) => {
			if (!words.length) return;
			// The longest first, so that a name inside another is not taken for it.
			const any = [...words].sort((a, b) => b.length - a.length).map(quoted).join('|');
			const pattern = new RegExp(whole ? `(?<![\\w-])(?:${any})(?![\\w-])` : any, flags);
			const spaced = words.some((word) => /\s/.test(word));
			const seen = new Map<string, Piece[] | null>();
			const read = (text: string): Piece[] | null => {
				if (whole && plain(text)) return null;
				const parts: Piece[] = [];
				let at = 0;
				for (const m of text.matchAll(pattern)) {
					if (m.index > at) parts.push([text.slice(at, m.index)]);
					parts.push([to(m[0]), change]);
					at = m.index + m[0].length;
				}
				if (at && at < text.length) parts.push([text.slice(at)]);
				return at ? parts : null;
			};
			for (const row of out) {
				row.pieces = row.pieces.flatMap((piece): Piece[] => {
					if (piece[1]) return [piece];
					const parts: Piece[] = [];
					for (const text of spaced ? [piece[0]] : piece[0].split(/(\s+)/)) {
						if (!text) continue;
						if (!seen.has(text)) seen.set(text, /\S/.test(text) ? read(text) : null);
						const found = seen.get(text);
						const last = parts.at(-1);
						if (found) {
							parts.push(...found.map((p): Piece => [...p]));
							if (change === 'secret') counts.secrets += found.filter((p) => p[1]).length;
						} else if (last && !last[1]) last[0] += text;
						else parts.push([text]);
					}
					return parts;
				});
			}
		};
		swap(options.hide.map((w) => w.trim().normalize('NFC')).filter((w) => w.length > 1), 'gi', false, () => 'hidden', 'name');
		const strong = [...secrets.keys()].filter((s) => s.length > 3 && !plain(s) && s !== REMOVED);
		const all = `${[...VOCABULARY].join(' ')} ${INTERFACE.source}`;
		// "inter" is part of "interface": such a secret is only looked for as a word of its own.
		swap(strong.filter((s) => !all.includes(s)), 'g', false, () => REMOVED, 'secret');
		swap(strong.filter((s) => all.includes(s)), 'g', true, () => REMOVED, 'secret');
		if (options.names) {
			const names = [...aliases.keys()].filter((word) => word.length > 2 && !plain(word));
			const lower = new Map([...aliases].reverse().map(([word, alias]) => [word.toLowerCase(), alias]));
			swap(names.filter((n) => !VOCABULARY.has(n.toLowerCase())), 'gi', true, (found) => aliases.get(found) ?? lower.get(found.toLowerCase())!, 'name');
			swap(names.filter((n) => VOCABULARY.has(n.toLowerCase())), 'g', true, (found) => aliases.get(found)!, 'name');
		}

		// A secret that is a command word or a number, still standing somewhere else: it may be
		// the secret again, or only the word.
		const weak = [...secrets.keys()].filter((s) => (plain(s) && s.length > 3) || (VOCABULARY.has(s) && s.length > 2));
		const names = options.names ? [...aliases.keys()].filter((n) => VOCABULARY.has(n)) : [];
		const wordsOf = new Map<string, number[]>();
		const wanted = new Set([...weak, ...names]);
		if (wanted.size) for (const row of out) for (const [text, change] of row.pieces) if (!change) for (const word of text.split(/\s+/).map((w) => EDGES.exec(w)![2])) if (wanted.has(word)) wordsOf.set(word, [...(wordsOf.get(word) ?? []), row.line]);
		for (const word of weak) if (wordsOf.has(word)) checks.push({ kind: 'left', lines: [...new Set(wordsOf.get(word))], word, message: 'was removed as a secret on another line. Here it looks like an ordinary word or number, so it was left.' });
		for (const word of names) if (wordsOf.has(word) && !weak.includes(word)) checks.push({ kind: 'left', lines: [...new Set(wordsOf.get(word))], word, message: 'is a name on another line and also a command word. Here it was read as the command word, so it was left.' });
	}
}

// The prefix length written after an address: "255.255.0.0", "mask 255.255.0.0" or "/16".
function lengthAfter(words: string[]): number | undefined {
	const next = /^(?:net)?mask$/i.test(words[0]) ? words[1] : words[0];
	const slash = /^\/(\d{1,3})$/.exec(next ?? '');
	return slash ? Number(slash[1]) : (maskLength(next ?? '') ?? undefined);
}

function lastOf(tokens: Token[], word: string) {
	const at = tokens.flatMap((t, i) => (!t.done && (t.text === word || EDGES.exec(t.text)![2] === word) ? [i] : []));
	// "route-map in in": the name, then the direction.
	return at.length > 1 && at.at(-1) === tokens.length - 1 && at.at(-2) === tokens.length - 2 ? at.at(-2) : at.at(-1);
}

export const outputText = (lines: OutputLine[]) => lines.map(({ pieces }) => pieces.map(([text]) => text).join('')).join('\n');

export const DEFAULTS: Options = { names: true, addresses: true, text: true, keep: [], hide: [] };

export interface SanitizeRequest {
	text: string;
	options: Options;
}
export type SanitizeResult = { kind: 'sanitized'; result: Sanitized } | { kind: 'error'; message: string };

// The rules are Cisco's, so another platform's configuration would come out half done.
export function refusalFor(text: string): string {
	const other = otherVendor(text);
	return other ? `This looks like ${other.name}, from line ${other.line}. The rules here are for Cisco IOS-XE and NX-OS and would miss secrets in it, so nothing was changed.` : '';
}

// What the page's worker answers. The sanitizer lives as long as the worker, so the addresses stay
// the same while the visitor changes an option or keeps a word.
export function handleWith(sanitizer: Sanitizer, { text, options }: SanitizeRequest): SanitizeResult {
	const refused = refusalFor(text);
	return refused ? { kind: 'error', message: refused } : { kind: 'sanitized', result: sanitizer.run(text, options) };
}
