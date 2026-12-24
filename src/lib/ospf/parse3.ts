// Reads an OSPFv3 link-state database, as Cisco prints it, into spf3.ts's database, one per
// area: router, network, intra-area-prefix and link LSAs for the tree, inter-area-prefix,
// inter-area-router, AS external and NSSA LSAs for the routing table.
//
// Formats:
// - IOS-XE: "show ipv6 ospf database" with router, network, prefix, link, inter-area prefix,
//   inter-area router, external and nssa-external ("show ospfv3 database" on later releases is
//   read the same way). The field labels are those of the samples in the Cisco IOS IPv6 Command
//   Reference ("show ipv6 ospf database"): "OSPFv3 Router with ID (X) (Process ID N)", sections
//   "Router Link States (Area X)", "Net Link States (Area X)", "Link (Type-8) Link States (Area
//   X)", "Intra Area Prefix Link States (Area X)", "Inter Area Prefix Link States (Area X)",
//   "Inter Area Router Link States (Area X)", "Type-5 AS External Link States"; per LSA "LS
//   age", "Options", "LS Type", "Link State ID", "Advertising Router"; a router LSA's "Area
//   Border Router", "Number of Links", "Link connected to: another Router (point-to-point)",
//   "Link Metric", "Local Interface ID", "Neighbor Interface ID", "Neighbor Router ID"; a
//   network LSA's "Attached Router"; a link LSA's "Link Local Address"; a prefix LSA's
//   "Referenced LSA Type", "Referenced Link State ID", "Referenced Advertising Router", "Prefix
//   Address" and "Prefix Length: N, Options: None, Metric: N"; "Destination Router ID", "Metric
//   Type" and "Metric".
// - NX-OS: "show ospfv3 database ... detail", read as having the same lines with other spacing
//   and capitals, areas written dotted.
//
// Readings that a device should confirm (none has been checked yet; the samples' exact lines
// were not copied into the tests, only their labels):
// - Every line's spacing and capitals, on both platforms; and NX-OS throughout, as no Cisco
//   document with a sample of its OSPFv3 database was found.
// - A transit link's neighbor lines, read with or without "(DR)": "Neighbor (DR) Interface ID".
// - Options: the V6 and R bits read as set when "V6-Bit" and "R-Bit" (any capitals) appear in
//   the router LSA's Options line, clear when the line is there without them, and set when it is
//   missing. Prefix options read as the words NU, LA and P after "Options:".
// - NSSA LSAs: the reference has no sample; read as external LSAs in a section "Type-7 AS
//   External Link States (Area X)", the P bit marking a translated one.
// - "Forward Address" and "External Route Tag" lines on external LSAs, which the reference's
//   sample does not show.
//
// A line it does not read is named in `notes`, never skipped silently; an LSA that cannot be
// read whole is left out with a note and a limit, as parse.ts does.
import { capital } from '../format';
import { DatabaseText, IGNORED, type LineRule, type ParsedAreaOf, type ParsedDatabaseOf, ageOf, readLine, sectionLine, skip, v4, v6 } from './database-text';
import { idText } from './paths';
import type { ExternalLsa, SummaryLsa } from './spf';
import type { Database3, IntraPrefixLsa, Link3, Prefix3, RouterLsa3 } from './spf3';

export type ParsedArea3 = ParsedAreaOf<Database3>;
export type ParsedDatabase3 = ParsedDatabaseOf<Database3>;

const IGNORED_V3 = [...IGNORED, /^Router Priority:/i, /^Number of Prefixes:/i, /^Virtual Link Endpoint$/i, /^Referenced Link State ID:/i, /^Bits:/i];

type Section = 'router' | 'network' | 'link' | 'prefix' | 'inter-prefix' | 'inter-router' | 'external' | 'nssa';

// The sections read, by the words before "Link States".
const SECTIONS: [RegExp, Section][] = [
	[/^Router$/i, 'router'],
	[/^Net(work)?$/i, 'network'],
	[/^Link(\s*\(Type-8\))?$/i, 'link'],
	[/^Intra[- ]Area[- ]Prefix$/i, 'prefix'],
	[/^Inter[- ]Area[- ]Prefix$/i, 'inter-prefix'],
	[/^Inter[- ]Area[- ]Router$/i, 'inter-router'],
	[/^(Type-5\s+)?AS External$/i, 'external'],
	[/^(Type-7\s+(AS\s+)?External|NSSA(\s+External)?)$/i, 'nssa'],
];

const LSA_NAME: Record<Section, string> = {
	router: 'router',
	network: 'network',
	link: 'link',
	prefix: 'intra-area-prefix',
	'inter-prefix': 'inter-area-prefix',
	'inter-router': 'inter-area-router',
	external: 'external',
	nssa: 'NSSA',
};

const LINK_KINDS: [RegExp, Link3['kind']][] = [
	[/point-to-point/i, 'p2p'],
	[/transit/i, 'transit'],
	[/virtual/i, 'virtual'],
];

// "(V6-Bit, E-Bit, R-bit, DC-Bit)" or "NU, LA" as the bits' names: V6, E, R, DC, NU, LA.
const optionWords = (text: string) => new Set(text.split(/[\s,()|]+/).map((w) => w.toUpperCase().replace(/-?BIT$/, '')));

// A Link State ID, a plain number or written as an address.
function linkStateId(text: string): number | null {
	if (/^\d+$/.test(text)) return Number(text);
	const address = v4(text);
	return address === null ? null : Number(address);
}

interface Lsa {
	section: Section;
	line: number;
	lsid: number | null;
	adv: bigint | null;
	age?: number;
	options: string | null;
	bad: boolean;
	// Router LSAs.
	abr: boolean;
	asbr: boolean;
	expected: number | null;
	links: Link3[];
	// Network LSAs.
	attached: bigint[];
	// Link LSAs.
	linkLocal: bigint | null;
	// Prefix LSAs.
	refType: string | null;
	refLsid: number | null;
	refAdv: bigint | null;
	prefixes: Prefix3[];
	// Inter-area, external and NSSA LSAs.
	metric: number | null;
	destination: bigint | null;
	type: 1 | 2 | null;
	forward: bigint;
	tag: bigint;
}

interface PendingLink {
	line: number;
	kind: Link3['kind'] | null;
	metric: number | null;
	iface: number | null;
	neighborIface: number | null;
	neighbor: bigint | null;
}

const lsaName = (l: Lsa) => `the ${LSA_NAME[l.section]} LSA ${l.lsid ?? '?'} of ${l.adv === null ? 'an unnamed router' : idText(l.adv)}`;

// "2001" is a router LSA and "2002" a network LSA, by number or by name.
function referenceOf({ refType, refAdv, refLsid }: Lsa): IntraPrefixLsa['ref'] | { missing: string } | { unread: string } {
	if (refType === null || refAdv === null) return { missing: 'referenced LSA' };
	if (/^(0x)?2001$|router/i.test(refType)) return { kind: 'router', id: refAdv };
	if (!/^(0x)?2002$|network/i.test(refType)) return { unread: refType };
	return refLsid === null ? { missing: 'referenced Link State ID' } : { kind: 'network', dr: refAdv, iface: refLsid };
}

export function parseDatabase3(text: string): ParsedDatabase3 {
	const out = new DatabaseText<Database3>(() => ({ routers: [], networks: [], prefixes: [], links: [], summaries: [], asbrSummaries: [], nssa: [] }));
	const { limits, problems } = out;

	if (/OSPF Router with ID/i.test(text) && !/OSPFv3 Router with ID/i.test(text)) {
		problems.push('This is OSPFv2 output, not OSPFv3.');
		return out.result([]);
	}
	// OSPFv3's IPv4 address family (RFC 5838) carries IPv4 prefixes. No Cisco reference found
	// shows its database output, so it is refused rather than read by guess.
	if (/^\s*Prefix Address:\s*\d+\.\d+\.\d+\.\d+\s*$/im.test(text)) {
		problems.push(
			'This is the IPv4 address family of OSPFv3 (RFC 5838), with IPv4 prefixes. It is not read: no Cisco reference shows its database output. Paste the IPv6 address family’s database, or use OSPFv2 for IPv4.',
		);
		return out.result([]);
	}

	let area: ParsedArea3 | null = null;
	let section: Section | { other: string } | null = null;
	let lsa: Lsa | null = null;
	let rules: LineRule[] = [];
	let link: PendingLink | null = null;
	let prefixAddress: bigint | null = null;
	let pendingAge: number | undefined;
	let pendingOptions: string | null = null;
	let lsaLine = 0;

	const leaveOut = (l: Lsa, why: string) => {
		out.note(l.line, `${capital(lsaName(l))} ${why}; it is left out.`);
		limits.push(`${lsaName(l)} could not be read`);
	};
	const lacks = (l: Lsa, what: string) => leaveOut(l, `has no ${what}`);

	const endLink = () => {
		const l = link;
		link = null;
		// A link of a kind that is not read was noted at its first line.
		if (!l || !lsa || l.kind === null) return;
		const missing = l.metric === null ? 'metric' : l.iface === null ? 'local interface ID' : l.neighborIface === null ? 'neighbor interface ID' : l.neighbor === null ? 'neighbor router ID' : null;
		if (missing) {
			out.note(l.line, `A ${l.kind === 'p2p' ? 'point-to-point' : l.kind} link has no ${missing}; the link is left out.`);
			limits.push(`a link of router ${lsa.adv === null ? '?' : idText(lsa.adv)} could not be read`);
			return;
		}
		lsa.links.push({ kind: l.kind, metric: l.metric!, iface: l.iface!, neighborIface: l.neighborIface!, neighbor: l.neighbor! });
	};

	const endRouter = (l: Lsa, db: Database3, own: { adv: bigint; lsid: number; age?: number }) => {
		const { adv: id, lsid, age } = own;
		const router: RouterLsa3 = { id, lsid, age, links: l.links };
		if (l.abr) router.abr = true;
		if (l.asbr) router.asbr = true;
		const options = l.options === null ? null : optionWords(l.options);
		if (options && !options.has('V6')) router.v6 = false;
		if (options && !options.has('R')) router.r = false;
		const read = l.links.length;
		if (l.expected !== null && l.expected !== read && !limits.some((x) => x.includes(`router ${idText(id)}`))) {
			out.note(l.line, `Router ${idText(id)} says its LSA ${lsid} has ${l.expected} links, and ${read} were read.`);
			limits.push(`router ${idText(id)}: ${read} of its ${l.expected} links were read`);
		}
		db.routers.push(router);
	};

	const endExternal = (l: Lsa, adv: bigint) => {
		const [p] = l.prefixes;
		if (!p) return lacks(l, 'prefix');
		if (l.metric === null) return lacks(l, 'metric');
		if (l.type === null) return lacks(l, 'metric type');
		const external: ExternalLsa = { network: p.network, length: p.length, adv, type: l.type, metric: l.metric, forward: l.forward, tag: l.tag, age: l.age };
		if (p.nu) external.nu = true;
		if (l.section === 'external') out.externals.push(external);
		else area?.db.nssa!.push({ ...external, translate: !!p.p });
	};

	const endLsa = () => {
		endLink();
		const l = lsa;
		lsa = null;
		prefixAddress = null;
		if (!l || l.bad) return;
		if (l.adv === null) return lacks(l, 'advertising router');
		if (l.lsid === null) return lacks(l, 'Link State ID');
		if (l.section === 'external' || l.section === 'nssa') return endExternal(l, l.adv);
		if (!area) return;
		const { db } = area;
		const own = { adv: l.adv, lsid: l.lsid, age: l.age };
		switch (l.section) {
			case 'router':
				return endRouter(l, db, own);
			case 'network':
				db.networks.push({ dr: l.adv, iface: l.lsid, age: l.age, attached: l.attached });
				return;
			case 'link':
				if (l.linkLocal === null) return lacks(l, 'link-local address');
				db.links.push({ adv: l.adv, iface: l.lsid, age: l.age, linkLocal: l.linkLocal });
				return;
			case 'prefix': {
				const ref = referenceOf(l);
				if ('missing' in ref) return lacks(l, ref.missing);
				if ('unread' in ref) return leaveOut(l, `refers to LSA type ${ref.unread}, which is not read`);
				db.prefixes.push({ ...own, ref, prefixes: l.prefixes });
				return;
			}
			case 'inter-prefix': {
				const [p] = l.prefixes;
				if (!p) return lacks(l, 'prefix');
				if (l.metric === null) return lacks(l, 'metric');
				const summary: SummaryLsa = { id: p.network, length: p.length, adv: l.adv, metric: l.metric, age: l.age };
				if (p.nu) summary.nu = true;
				db.summaries!.push(summary);
				return;
			}
			case 'inter-router':
				if (l.destination === null) return lacks(l, 'destination router ID');
				if (l.metric === null) return lacks(l, 'metric');
				db.asbrSummaries!.push({ id: l.destination, length: 32, adv: l.adv, metric: l.metric, age: l.age });
		}
	};

	const newLsa = (s: Section, line: number): Lsa => ({
		section: s,
		line,
		lsid: null,
		adv: null,
		age: pendingAge,
		options: pendingOptions,
		bad: false,
		abr: false,
		asbr: false,
		expected: null,
		links: [],
		attached: [],
		linkLocal: null,
		refType: null,
		refLsid: null,
		refAdv: null,
		prefixes: [],
		metric: null,
		destination: null,
		type: null,
		forward: 0n,
		tag: 0n,
	});
	const bad = (l: Lsa, n: number, why: string) => {
		out.note(n, `${why}; this LSA is left out.`);
		limits.push(`${lsaName(l)} could not be read`);
		l.bad = true;
	};

	// The lines of one LSA.
	const rulesFor = (l: Lsa): LineRule[] => [
		[/^Advertising Router:\s*(\S+)/i, ([, words], n) => {
			const id = v4(words);
			if (id === null) bad(l, n, `Advertising router "${words}" is not a router ID`);
			else l.adv = id;
		}],
		[/^Area Border Router$/i, () => {
			l.abr = true;
		}],
		[/^AS Boundary Router$/i, () => {
			l.asbr = true;
		}],
		[/^Number of Links:\s*(\d+)/i, ([, count]) => {
			l.expected = Number(count);
		}],
		[/^Link connected to:\s*(.*)$/i, ([line, what], n) => {
			endLink();
			const kind = LINK_KINDS.find(([words]) => words.test(what))?.[1] ?? null;
			link = { line: n, kind, metric: null, iface: null, neighborIface: null, neighbor: null };
			if (kind === null) {
				out.note(n, `"${line}" is a link kind that is not read; the link is left out.`);
				limits.push(`router ${l.adv === null ? '?' : idText(l.adv)} has a link of a kind that is not read`);
			}
		}],
		// The lines of a link in a router LSA; other LSAs print some of them with another meaning.
		[/^(?:Link )?Metric:\s*(\d+)/i, ([, metric]) => {
			if (!link || l.section !== 'router') return false;
			link.metric = Number(metric);
		}],
		[/^Local Interface ID:\s*(\d+)/i, ([, id]) => {
			if (!link) return false;
			link.iface = Number(id);
		}],
		[/^Neighbou?r\s*(?:\(DR\)\s*)?Interface ID:\s*(\d+)/i, ([, id]) => {
			if (!link) return false;
			link.neighborIface = Number(id);
		}],
		[/^Neighbou?r\s*(?:\(DR\)\s*)?Router ID:\s*(\S+)/i, ([, id], n) => {
			if (!link) return false;
			link.neighbor = v4(id);
			if (link.neighbor === null) out.note(n, `Neighbor router ID "${id}" is not a router ID.`);
		}],
		[/^Attached Router:\s*(\S+)/i, ([, words], n) => {
			const id = v4(words);
			if (id !== null) l.attached.push(id);
			else out.note(n, `Attached router "${words}" is not a router ID.`);
		}],
		[/^Link Local Address:\s*(\S+)/i, ([, words], n) => {
			const address = v6(words);
			if (address === null) bad(l, n, `"${words}" is not an IPv6 address`);
			else l.linkLocal = address;
		}],
		[/^Referenced LSA Type:\s*(.*)$/i, ([, type]) => {
			l.refType = type.trim();
		}],
		[/^Referenced Link State ID:\s*(\S+)/i, ([, id]) => {
			l.refLsid = linkStateId(id);
		}],
		[/^Referenced Advertising Router:\s*(\S+)/i, ([, id]) => {
			l.refAdv = v4(id);
		}],
		[/^Prefix Address:\s*(\S+)/i, ([, words], n) => {
			prefixAddress = v6(words);
			if (prefixAddress === null) bad(l, n, `"${words}" is not an IPv6 prefix`);
		}],
		[/^Prefix Length:\s*(\d+)(.*)$/i, ([, digits, rest], n) => {
			const length = Number(digits);
			if (prefixAddress === null || length > 128) {
				if (!l.bad) bad(l, n, `A prefix of length ${digits} has no address before it`);
				return;
			}
			const options = optionWords(/Options:\s*([^,]*(?:,\s*(?!Metric)[A-Z-]+)*)/i.exec(rest)?.[1] ?? '');
			const prefix: Prefix3 = { network: prefixAddress, length, metric: Number(/Metric:\s*(\d+)/i.exec(rest)?.[1] ?? 0) };
			if (options.has('NU')) prefix.nu = true;
			if (options.has('LA')) prefix.la = true;
			if (options.has('P')) prefix.p = true;
			l.prefixes.push(prefix);
			prefixAddress = null;
		}],
		[/^Destination Router ID:\s*(\S+)/i, ([, id]) => {
			l.destination = v4(id);
		}],
		[/^Metric Type:\s*([12])\b/i, ([, type]) => {
			l.type = type === '1' ? 1 : 2;
		}],
		[/^Metric:\s*(\d+)/i, ([, metric]) => {
			l.metric = Number(metric);
		}],
		[/^Forward(?:ing)? Address:\s*(\S+)/i, ([, words], n) => {
			const address = v6(words);
			if (address === null) bad(l, n, `Forwarding address "${words}" is not an IPv6 address`);
			else l.forward = address;
		}],
		[/^External Route Tag:\s*(\d+)/i, ([, tag]) => {
			l.tag = BigInt(tag);
		}],
	];

	text.split(/\r?\n/).forEach((raw, i) => {
		const n = i + 1;
		const line = raw.trim();
		if (!line) return;
		let m: RegExpExecArray | null;
		if ((m = /OSPFv3 Router with ID\s*\((\S+)\)/i.exec(line))) {
			endLsa();
			out.router(m[1], n);
			return;
		}
		const header = sectionLine(line);
		if (header) {
			endLsa();
			const inArea = header.area !== undefined;
			area = inArea ? out.area(header.area!, n) : null;
			section = SECTIONS.find(([words]) => words.test(header.kind))?.[1] ?? { other: header.kind };
			if (typeof section === 'string' && section !== 'external' && !inArea) {
				out.note(n, `"${line}" names no area; its LSAs are not read.`);
				section = { other: header.kind };
			}
			return;
		}
		if (/^ADV Router\s+Age\s+Seq#/i.test(line)) {
			if (!problems.length)
				problems.push('This is the summary table, without the links. Paste "show ipv6 ospf database router", "network", "prefix" and "link" (on NX-OS, "show ospfv3 database" with "detail").');
			return;
		}
		if (section === null) return;
		if (typeof section === 'object') {
			if (/^LS age:/i.test(line) && area) skip(area, section.other);
			return;
		}
		if ((m = /^LS age:\s*(.*)$/i.exec(line))) {
			endLsa();
			lsaLine = n;
			pendingAge = ageOf(m[1]);
			pendingOptions = null;
			return;
		}
		if ((m = /^Options:\s*(.*)$/i.exec(line))) {
			if (lsa) lsa.options = m[1];
			else pendingOptions = m[1];
			return;
		}
		if (/^LS Type:/i.test(line)) return;
		if ((m = /^Link State ID:\s*(\S+)/i.exec(line))) {
			endLsa();
			lsa = newLsa(section, lsaLine || n);
			rules = rulesFor(lsa);
			pendingAge = undefined;
			pendingOptions = null;
			lsaLine = 0;
			const id = linkStateId(m[1]);
			if (id === null) bad(lsa, n, `Link State ID "${m[1]}" is not a number`);
			else lsa.lsid = id;
			return;
		}
		if (!lsa || !readLine(rules, line, n)) out.unread(line, n, IGNORED_V3);
	});
	endLsa();

	const areas = [...out.areas.values()].filter(
		({ db, skipped }) =>
			db.routers.length || db.networks.length || db.prefixes.length || db.summaries!.length || db.asbrSummaries!.length || db.nssa!.length || Object.keys(skipped).length,
	);
	for (const a of areas) {
		if (a.db.routers.some((r) => r.links.some((l) => l.kind === 'transit')) && !a.db.networks.length)
			out.note(null, `Area ${a.name} has transit links but no network LSAs: paste "show ipv6 ospf database network" too.`);
		if (a.db.routers.length && !a.db.prefixes.length)
			out.note(null, `Area ${a.name} has no intra-area-prefix LSAs, which hold its prefixes: paste "show ipv6 ospf database prefix" too.`);
		const other = out.skippedWords(a);
		if (other) out.note(null, `Area ${a.name} also holds ${other}, which are not read.`);
	}
	if (!areas.length && !problems.length) problems.push('No router LSAs were found. Paste "show ipv6 ospf database router", "network" and "prefix" (on NX-OS, "show ospfv3 database" with "detail").');
	return out.result(areas);
}
