// Reads the router and network LSAs of an OSPFv2 link-state database, as Cisco prints them, into
// the engine's database, one per area.
//
// Formats:
// - IOS-XE: "show ip ospf database router" and "show ip ospf database network", from the samples
//   in the Cisco IOS IP Routing: OSPF Command Reference ("show ip ospf through T"). Per LSA: "LS
//   age", "LS Type", "Link State ID", "Advertising Router", the flags ("Area Border Router", "AS
//   Boundary Router"), "Number of Links", then per link "Link connected to: another Router
//   (point-to-point)" (or "a Transit Network", "a Stub Network", "a Virtual Link"), "(Link ID)",
//   "(Link Data)" and "TOS 0 Metrics: N". A network LSA has "Link State ID: X (address of
//   Designated Router)", "Network Mask: /N" and an "Attached Router:" line per router. Sections
//   start "Router Link States (Area X)" or, in older releases, "Displaying Router Link
//   States(Area X)".
// - NX-OS: "show ip ospf database router detail" and "show ip ospf database network detail".
// - Summary, ASBR summary and external LSAs, from the same reference's samples of "show ip ospf
//   database summary", "asbr-summary" and "external": sections "Summary Net Link States (Area
//   X)", "Summary ASB Link States (Area X)" and "AS External Link States" (no area; "Type-5 AS
//   External Link States" in later releases). A summary LSA has "Link State ID: X (summary
//   Network Number)" or "(AS Boundary Router address)", "Network Mask: M" and "TOS: 0  Metric:
//   N", which the sample prints on the mask's line. An external LSA has "Network Mask: M", then
//   "Metric Type: 1" or "2 (Larger than any link state path)", "TOS: 0", "Metric: N", "Forward
//   Address: A" and "External Route Tag: T".
//
// Readings that a device should confirm (none has been checked yet):
// - NX-OS: Cisco's NX-OS command references give no sample of the detail output. It is read
//   here as having IOS's lines, possibly with other spacing and capitals ("Number of links",
//   "TOS   0 Metric: 40", "Network/Subnet Number"), a dotted or "/N" network mask, and areas
//   written dotted ("Area 0.0.0.0").
// - "LS age: MAXAGE(3601)": an LSA being flushed, read as at MaxAge.
// - "MTID n Metrics" or "TOS n Metrics" with n other than 0 is another topology's metric: left
//   out, with a note, as the calculation here is the base topology's.
// - NSSA external LSAs: the reference has no sample of "show ip ospf database nssa-external".
//   They are read as external LSAs in a section "Type-7 AS External Link States (Area X)", with
//   the P-bit read from "Type 7/5 translation" in the Options line ("No Type 7/5 translation"
//   when it is clear, as Cisco's document 212608 prints it).
// - A summary or external metric's "TOS: 0" and "Metric: N" may stand on one line or two, and
//   "MTID: 0" in place of "TOS: 0".
//
// A line it does not read is named in `notes`, never skipped silently; a link or LSA that cannot
// be read whole is left out with a note and a limit, so the result says it may miss paths.
import { DatabaseText, IGNORED, type LineRule, type ParsedAreaOf, type ParsedDatabaseOf, ageOf, readLine, sectionLine, skip, v4 } from './database-text';
import { type Database, type ExternalLsa, type NetworkLsa, type RouterLink, type RouterLsa, idText } from './spf';

export type ParsedArea = ParsedAreaOf<Database>;
export type ParsedDatabase = ParsedDatabaseOf<Database>;

// A dotted mask or "/N" as a prefix length; null for a mask whose one bits are not contiguous.
function maskLength(text: string): number | null {
	const slash = /^\/(\d{1,2})$/.exec(text);
	if (slash) return Number(slash[1]) <= 32 ? Number(slash[1]) : null;
	const value = v4(text);
	if (value === null) return null;
	const bits = value.toString(2).padStart(32, '0');
	return /^1*0*$/.test(bits) ? bits.replaceAll('0', '').length : null;
}

const IGNORED_V2 = [...IGNORED, /^Options:/i, /^Number of (TOS|MTID) metrics:/i, /^LS Seq/i, /^Virtual Link Endpoint\b/i];

type Section = 'router' | 'network' | 'summary' | 'asbr' | 'external' | 'nssa';

// The sections read, by the words before "Link States". Only the external one names no area.
const SECTIONS: [RegExp, Section][] = [
	[/^Router$/i, 'router'],
	[/^Net$/i, 'network'],
	[/^Summary Net$/i, 'summary'],
	[/^Summary ASB$/i, 'asbr'],
	[/^Type-7 AS External$/i, 'nssa'],
];
const sectionOf = (kind: string, inArea: boolean): Section | undefined =>
	inArea ? SECTIONS.find(([words]) => words.test(kind))?.[1] : /^(Type-5\s+)?AS External$/i.test(kind) ? 'external' : undefined;

const LINK_KINDS: [RegExp, RouterLink['kind']][] = [
	[/point-to-point/i, 'p2p'],
	[/transit/i, 'transit'],
	[/stub/i, 'stub'],
	[/virtual/i, 'virtual'],
];

// The LSAs and the link being read, as their lines come in.
interface PendingRouter extends RouterLsa {
	line: number;
	expected: number | null;
}
interface PendingNetwork extends NetworkLsa {
	line: number;
	bad: boolean;
	hasMask: boolean;
}
interface PendingLink {
	line: number;
	kind: RouterLink['kind'] | null;
	id: string | null;
	data: string | null;
	metric: number | null;
}
// A summary or external LSA.
interface PendingRoute {
	section: 'summary' | 'asbr' | 'external' | 'nssa';
	line: number;
	id: bigint;
	adv: bigint | null;
	length: number | null;
	tos: number;
	metric: number | null;
	type: 1 | 2 | null;
	forward: bigint;
	tag: bigint;
	translate: boolean;
	bad: boolean;
}

const ROUTE_NAME: Record<PendingRoute['section'], string> = { summary: 'summary', asbr: 'ASBR summary', external: 'external', nssa: 'NSSA external' };

const TABLE_ONLY = 'This is the summary table, without the links. Paste "show ip ospf database router" and "show ip ospf database network" (on NX-OS, with "detail").';

export function parseDatabase(text: string): ParsedDatabase {
	const out = new DatabaseText<Database>(() => ({ routers: [], networks: [], summaries: [], asbrSummaries: [], nssa: [] }));
	const { limits, problems } = out;

	if (/OSPFv3 Router with ID/i.test(text)) {
		problems.push('This is OSPFv3 output, not OSPFv2.');
		return out.result([]);
	}

	let area: ParsedArea | null = null;
	// What the current section holds: LSAs that are read, or another type to skip.
	let section: Section | { other: string } | null = null;
	let router: PendingRouter | null = null;
	let network: PendingNetwork | null = null;
	let route: PendingRoute | null = null;
	let link: PendingLink | null = null;
	let translate = false;
	let age: number | undefined;
	let lsaLine = 0;

	// The link as the engine takes it, or why it cannot be read.
	const readLink = ({ kind, id, data, metric }: PendingLink, of: string): RouterLink | string => {
		if (id === null || data === null || metric === null)
			return `A ${kind === 'p2p' ? 'point-to-point' : kind} link of router ${of} is missing its ${id === null ? 'Link ID' : data === null ? 'Link Data' : 'TOS 0 metric'}.`;
		const linkId = v4(id);
		if (linkId === null) return `"${id}" is not an address.`;
		if (kind === 'stub') {
			const length = maskLength(data);
			return length === null ? `"${data}" is not a network mask.` : { kind, network: linkId, length, metric };
		}
		const address = v4(data);
		if (address === null) return `"${data}" is not an address.`;
		return kind === 'transit' ? { kind, dr: linkId, address, metric } : { kind: kind!, neighbor: linkId, address, metric };
	};

	const endLink = () => {
		// A link of a kind that is not read was noted at its first line.
		if (link?.kind && router) {
			const read = readLink(link, idText(router.id));
			if (typeof read !== 'string') router.links.push(read);
			else {
				out.note(link.line, `${read} The link is left out.`);
				limits.push(`a link of router ${idText(router.id)} could not be read`);
			}
		}
		link = null;
	};

	const endRouter = ({ line, expected, ...lsa }: PendingRouter, { db }: ParsedArea) => {
		const id = idText(lsa.id);
		if (expected !== null && expected !== lsa.links.length && !limits.some((l) => l.includes(id))) {
			out.note(line, `Router ${id} says it has ${expected} links, and ${lsa.links.length} were read.`);
			limits.push(`router ${id}: ${lsa.links.length} of its ${expected} links were read`);
		}
		db.routers.push(lsa);
	};

	const endNetwork = ({ line, bad, hasMask, ...lsa }: PendingNetwork, { db }: ParsedArea) => {
		if (bad) return;
		if (hasMask) {
			db.networks.push(lsa);
			return;
		}
		out.note(line, `The network LSA ${idText(lsa.id)} has no network mask; it is left out.`);
		limits.push(`the network LSA ${idText(lsa.id)} could not be read`);
	};

	const endRoute = ({ section, line, id, adv, length, metric, type, forward, tag, translate, bad }: PendingRoute) => {
		if (bad) return;
		const external = section === 'external' || section === 'nssa';
		const missing = adv === null ? 'advertising router' : section !== 'asbr' && length === null ? 'network mask' : metric === null ? 'metric' : external && type === null ? 'metric type' : null;
		if (missing) {
			out.note(line, `The ${ROUTE_NAME[section]} LSA ${idText(id)} has no ${missing}; it is left out.`);
			limits.push(`the ${ROUTE_NAME[section]} LSA ${idText(id)} could not be read`);
			return;
		}
		if (!external) {
			const to = section === 'asbr' ? area?.db.asbrSummaries : area?.db.summaries;
			to?.push({ id, length: section === 'asbr' ? 32 : length!, adv: adv!, metric: metric!, age });
			return;
		}
		const lsa: ExternalLsa = { network: id, length: length!, adv: adv!, type: type!, metric: metric!, forward, tag, age };
		if (section === 'external') out.externals.push(lsa);
		else area?.db.nssa!.push({ ...lsa, translate });
	};

	const endLsa = () => {
		endLink();
		if (router && area) endRouter(router, area);
		if (network && area) endNetwork(network, area);
		if (route) endRoute(route);
		router = network = route = null;
		age = undefined;
		translate = false;
	};

	const startLsa = (section: Section, idWords: string, n: number) => {
		// The age was read on the LSA's first line, which already ended the one before.
		const own = { age, translate };
		endLsa();
		({ age, translate } = own);
		const id = v4(idWords);
		if (id === null) {
			out.note(n, `Link State ID "${idWords}" is not an address; this LSA is left out.`);
			limits.push(`an LSA at line ${n} could not be read`);
			return;
		}
		const line = lsaLine || n;
		if (section === 'router') router = { id, age, links: [], line, expected: null };
		else if (section === 'network') network = { id, dr: 0n, age, length: 0, attached: [], line, bad: false, hasMask: false };
		else route = { section, line, id, adv: null, length: null, tos: 0, metric: null, type: null, forward: 0n, tag: 0n, translate, bad: false };
	};

	const otherTopology = (n: number, name: string, topology: number | string) =>
		out.note(n, `${name.toUpperCase()} ${topology}'s metric is another topology's; only the base topology (0) is read.`);

	// "TOS: 0  Metric: 1", "MTID: 0 Metric: 1", "TOS: 0", "Metric: 1": the metric of the base
	// topology, from a summary or external LSA's line. False when the line holds neither.
	const metricLine = (to: PendingRoute, text: string, n: number): boolean => {
		const tos = /\b(TOS|MTID):?\s*(\d+)/i.exec(text);
		const metric = /\bMetric:\s*(\d+)/i.exec(text);
		if (tos) to.tos = Number(tos[2]);
		if (metric) {
			if (to.tos !== 0) otherTopology(n, tos?.[1] ?? 'TOS', to.tos);
			else to.metric = Number(metric[1]);
		}
		return !!(tos || metric);
	};

	const leaveOutRoute = (lsa: PendingRoute, n: number, why: string) => {
		out.note(n, `${why}; this LSA is left out.`);
		limits.push(`the LSA ${idText(lsa.id)} could not be read`);
		lsa.bad = true;
	};

	// The lines of the LSAs read, whatever the section.
	const lsaRules: LineRule[] = [
		[/^Advertising Router:\s*(\S+)/i, ([, words], n) => {
			const id = v4(words);
			if (route) route.adv = id;
			if (network && id !== null) network.dr = id;
			if (router && id !== null && id !== router.id)
				out.note(n, `Router LSA ${idText(router.id)} is advertised by ${words}; a router LSA's ID is its router's.`);
		}],
		[/^Area Border Router$/i, () => {
			if (router) router.abr = true;
		}],
		[/^AS Boundary Router$/i, () => {
			if (router) router.asbr = true;
		}],
		[/^Number of Links:\s*(\d+)/i, ([, count]) => {
			if (router) router.expected = Number(count);
		}],
		[/^Link connected to:\s*(.*)$/i, ([line, what], n) => {
			endLink();
			const kind = LINK_KINDS.find(([words]) => words.test(what))?.[1] ?? null;
			link = { line: n, kind, id: null, data: null, metric: null };
			if (kind === null && router) {
				out.note(n, `"${line}" is a link kind that is not read; the link is left out.`);
				limits.push(`router ${idText(router.id)} has a link of a kind that is not read`);
			}
		}],
		[/^\(Link ID\)[^:]*:\s*(\S+)/i, ([, id]) => {
			if (link) link.id = id;
		}],
		[/^\(Link Data\)[^:]*:\s*(\S+)/i, ([, data]) => {
			if (link) link.data = data;
		}],
		[/^(TOS|MTID)\b.*/i, ([line], n) => !!route && metricLine(route, line, n)],
		[/^(TOS|MTID)\s+(\d+)\s+Metrics?:\s*(\d+)/i, ([, name, topology, metric], n) => {
			if (topology !== '0') otherTopology(n, name, topology);
			else if (link) link.metric = Number(metric);
		}],
		[/^Network Mask:\s*(\S+)(.*)$/i, ([, mask, rest], n) => {
			const length = maskLength(mask);
			if (route) {
				if (length === null) leaveOutRoute(route, n, `"${mask}" is not a network mask`);
				else route.length = length;
				metricLine(route, rest, n);
			} else if (network && length !== null) {
				network.length = length;
				network.hasMask = true;
			} else if (network) {
				out.note(n, `"${mask}" is not a network mask; this network LSA is left out.`);
				limits.push(`the network LSA ${idText(network.id)} could not be read`);
				network.bad = true;
			}
		}],
		[/^Metric Type:\s*([12])\b/i, ([, type]) => {
			if (!route) return false;
			route.type = type === '1' ? 1 : 2;
		}],
		[/^Forward(?:ing)? Address:\s*(\S+)/i, ([, words], n) => {
			if (!route) return false;
			const address = v4(words);
			if (address === null) leaveOutRoute(route, n, `Forwarding address "${words}" is not an address`);
			else route.forward = address;
		}],
		[/^External Route Tag:\s*(\d+)/i, ([, tag]) => {
			if (!route) return false;
			route.tag = BigInt(tag);
		}],
		[/^.*$/, ([line], n) => !!route && metricLine(route, line, n)],
		[/^Attached Router:\s*(\S+)/i, ([, words], n) => {
			if (!network) return;
			const id = v4(words);
			if (id !== null) network.attached.push(id);
			else out.note(n, `Attached router "${words}" is not a router ID.`);
		}],
	];

	text.split(/\r?\n/).forEach((raw, i) => {
		const n = i + 1;
		const line = raw.trim();
		if (!line) return;

		let m: RegExpExecArray | null;
		if ((m = /OSPF Router with ID\s*\((\S+)\)/i.exec(line))) {
			endLsa();
			out.router(m[1], n);
			return;
		}
		const header = sectionLine(line);
		if (header) {
			endLsa();
			const inArea = header.area !== undefined;
			area = inArea ? out.area(header.area!, n) : null;
			section = sectionOf(header.kind, inArea) ?? { other: header.kind };
			return;
		}
		if (/^Link ID\s+ADV Router/i.test(line) && (section === null || typeof section === 'string')) {
			if (section === null || !problems.length) problems.push(TABLE_ONLY);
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
			age = ageOf(m[1]);
			return;
		}
		if (/^Options:/i.test(line) && /Type 7\/5 translation/i.test(line)) {
			translate = !/No Type 7\/5 translation/i.test(line);
			if (route) route.translate = translate;
			return;
		}
		if ((m = /^LS Type:\s*(.*)$/i.exec(line))) {
			const kind = m[1].trim();
			const usual = section === 'router' ? /^Router Links$/i : section === 'network' ? /^Network Links$/i : null;
			if (usual && !usual.test(kind)) out.note(n, `LS Type "${kind}" in the ${section} section was not read.`);
			return;
		}
		if ((m = /^Link State ID:\s*(\S+)/i.exec(line))) {
			startLsa(section, m[1], n);
			return;
		}
		if (!readLine(lsaRules, line, n)) out.unread(line, n, IGNORED_V2);
	});
	endLsa();

	const areas = [...out.areas.values()].filter(
		({ db, skipped }) => db.routers.length || db.networks.length || db.summaries!.length || db.asbrSummaries!.length || db.nssa!.length || Object.keys(skipped).length,
	);
	for (const a of areas) {
		if (a.db.routers.some((r) => r.links.some((l) => l.kind === 'transit')) && !a.db.networks.length)
			out.note(null, `Area ${a.name} has transit links but no network LSAs: paste "show ip ospf database network" too.`);
		const other = out.skippedWords(a);
		if (other) out.note(null, `Area ${a.name} also holds ${other}, which are not read yet.`);
	}
	if (!areas.length && !problems.length) problems.push('No router LSAs were found. Paste "show ip ospf database router" and "show ip ospf database network".');
	return out.result(areas);
}
