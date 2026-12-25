// Reads the detail output of one prefix's BGP paths into the engine's paths, and the settings that
// change the best-path algorithm from a router bgp section.
//
// Formats, from Cisco's own samples (no device has been checked yet):
// - IOS-XE: "show ip bgp <prefix>" and "show bgp ipv6 unicast <prefix>" in the IOS IP Routing:
//   BGP Command Reference, and the worked example in document 13753. Per path: an AS path line
//   ("Local" for none), the next hop line "<next hop> [(metric N)] from <neighbor> (<router ID>)",
//   then "Origin IGP, metric N, localpref N, weight N, valid, external, best". The MED is the
//   "metric" on the Origin line; localpref and weight are left out when they are the default.
// - NX-OS: the "show bgp ipv4 unicast <prefix>" samples in the Nexus 9000 10.6(x) unicast routing
//   guide. Per path: "Path type: external, path is valid, is best path", "AS-Path: 200 , path
//   sourced external to AS", the next hop line, then "Origin IGP, MED not set, localpref 100,
//   weight 0".
//
// Readings that a device should confirm (Rajavel's lab, December 2026):
// - IOS-XE lists paths newest first. Cisco's MED note (document 16046) says so, and the
//   deterministic-med example in the command reference shows the list reordered when the paths
//   arrive in another order. With deterministic-med the list is grouped, so the order of
//   arrival is then not known.
// - An IOS-XE next hop without "(metric N)" has IGP metric 0: Cisco's samples show none for next
//   hops on a connected network, internal ones too.
// - IOS-XE "sourced" marks a network or redistributed path, "aggregated" an aggregate.
import { parseAddress } from '../ip';
import { normalizeAsPath } from '../policy/evaluate';
import type { Address, BgpPath, PeerKind, Platform, Settings } from './decide';

export interface ParsedPath {
	path: BgpPath;
	// The router marks the path as a multipath.
	multipath: boolean;
	// NX-OS: the router's own reason the path is not best ("not best reason: MED").
	routerReason?: string;
	// The line the path starts on, counted from 1.
	line: number;
}

export interface ParsedOutput {
	platform: Platform;
	prefix: string | null;
	// From "Paths: (N available, best #K)".
	available: number | null;
	listedBest: number | null;
	// "Paths: (N available, no best path)": the router chose none.
	noBest: boolean;
	// Paths the output has that were not read: any of them could be the best one.
	unreadPaths: number;
	paths: ParsedPath[];
	// Lines inside a path that were not read, and other things the reader should know.
	notes: string[];
	// Why the output cannot be used at all.
	problems: string[];
}

const ADDRESS = (text: string): Address | null => parseAddress(text.replace(/%.*$/, ''));

export function detectOutputPlatform(text: string): Platform | null {
	if (/^\s*Path type:/m.test(text)) return 'nxos';
	if (/^\s*Origin (IGP|EGP|incomplete),.*\bvalid\b/im.test(text) || /^\s*Refresh Epoch/m.test(text)) return 'ios';
	if (/^\s*Origin (IGP|EGP|incomplete), MED /im.test(text)) return 'nxos';
	return null;
}

// Lines that carry nothing the best-path algorithm compares.
const IGNORED = [
	/^Advertised to update-groups:/,
	/^Path advertised to update-groups:/,
	/^Not advertised to any peer/i,
	/^Path not advertised to any peer/i,
	/^Refresh Epoch \d+/,
	/^Community:/,
	/^Large Community:/,
	/^(Extcommunity|Extended Community):/,
	/^RT:/,
	/^ENCAP:/,
	/^Router MAC:/,
	/^mpls labels in\/out/,
	/^Received label/,
	/^rx pathid:/,
	/^Updated on /,
	/^Best Path Evaluation:/,
	/^AGI version/,
	/^Connector Attribute:/,
	/^type \d+ len \d+ value /,
	/^(unknown transitive|discarded unknown) attribute:/,
	/^value [\da-f]{4}( [\da-f]{4})*$/i,
	/^Only allowed to recurse/,
	/^Imported from /,
	/^Advertised path-id/,
	/^Path-id \d+ (not )?advertised/,
	/^VRF advertise information:/,
	/^VPN AF advertise information:/,
	/^path \S+ RPKI State/,
	/^Flags?:/,
	/^Dampinfo:/,
	/^EVPN ESI:/,
	/^Multipath:/,
	/^Additional-path/,
	/^BGP routing table information for VRF/,
	/^\d+(\s+\d+)*$/,
	// The peers a path is advertised to, one or more per line.
	/^[0-9a-f.:]+(\s+[0-9a-f.:]+)*$/i,
];

// Attributes that change the decision and are not modelled.
function unmodelledIn(line: string): string | null {
	if (/^AIGP\b|aigp/i.test(line)) return 'an AIGP metric';
	if (/cost:\s*pre-bestpath|cost:\s*igp|\bCOST:/i.test(line)) return 'a cost community';
	return null;
}

const NEXT_HOP = /^(\S+)((?:\s+\([^)]*\))*)\s+from\s+(\S+)\s+\(([^)]+?)\s*\)\s*$/;
// "Imported from <RD:prefix> (VRF x)" has the same shape; a next hop line starts with an address.
const isHopLine = (text: string) => {
	const m = text.match(NEXT_HOP);
	return m !== null && ADDRESS(m[1]) !== null;
};

interface Block {
	start: number;
	lines: { n: number; text: string }[];
}

export function parseBgpOutput(text: string, platform: Platform | 'auto' = 'auto'): ParsedOutput {
	const lines = text.replace(/\r\n?/g, '\n').split('\n').map((t, i) => ({ n: i + 1, text: t.trim() }));
	const found = platform === 'auto' ? detectOutputPlatform(text) : platform;
	const out: ParsedOutput = { platform: found ?? 'ios', prefix: null, available: null, listedBest: null, noBest: false, unreadPaths: 0, paths: [], notes: [], problems: [] };
	if (/^\s*Network\s+Next Hop\s+Metric/m.test(text)) {
		out.problems.push('This is the table of all prefixes. Paste the detail for one prefix: "show ip bgp <prefix>" or "show bgp ipv4 unicast <prefix>".');
		return out;
	}
	const entries = lines.filter((l) => /^BGP routing table entry for/.test(l.text));
	if (entries.length > 1) {
		out.problems.push('The output holds more than one prefix. Paste the paths of one prefix.');
		return out;
	}
	if (!found) {
		out.problems.push('This does not look like the output of "show ip bgp <prefix>" (IOS-XE) or "show bgp ipv4 unicast <prefix>" (NX-OS).');
		return out;
	}
	const entry = entries[0]?.text.match(/^BGP routing table entry for (\S+?),?\s+version/);
	if (entry) out.prefix = entry[1];
	const header = lines.find((l) => /^Paths: \(/.test(l.text))?.text.match(/^Paths: \((\d+) available(?:, best #(\d+)|(, no best path))?/);
	if (header) {
		out.available = Number(header[1]);
		out.listedBest = header[2] ? Number(header[2]) : null;
		out.noBest = !!header[3];
	}
	const blocks = found === 'nxos' ? nxosBlocks(lines) : iosBlocks(lines, out);
	const rpki = new Map<string, string>();
	blocks.forEach((b, i) => {
		for (const l of b.lines) {
			const state = l.text.match(/^path \S+ RPKI State (.+)$/)?.[1];
			if (state) rpki.set(String(i + 1), state);
		}
		const p = found === 'nxos' ? readNxos(b, String(i + 1), out.notes) : readIos(b, String(i + 1), out.notes);
		if (p) out.paths.push(p);
	});
	out.unreadPaths = Math.max(blocks.length, out.available ?? 0) - out.paths.length;
	if (out.platform === 'ios') compareRpki(out.paths, rpki);
	if (out.paths.length === 0) out.problems.push('No paths were found in the output.');
	else if (out.available !== null && out.available !== out.paths.length) {
		out.notes.push(`The output says ${out.available} paths are available, and ${out.paths.length} were read.`);
	}
	if (out.listedBest !== null) {
		out.paths.forEach((p) => {
			if (p.path.id === String(out.listedBest) && !p.path.routerBest) p.path.routerBest = true;
		});
	}
	return out;
}

// IOS-XE compares paths by the steps only when their RPKI states are the same ("BGP: Origin AS
// Validation"): valid comes before not found, whatever the weight, and by default an invalid path
// is never the best. "bgp bestpath prefix-validate" changes that and does not show here, so such
// paths are not modelled.
function compareRpki(paths: ParsedPath[], states: Map<string, string>) {
	const used = paths.filter((p) => !p.path.invalid);
	const stateOf = (p: ParsedPath) => states.get(p.path.id) ?? 'not found';
	if (new Set(used.map(stateOf)).size <= 1 && !used.some((p) => stateOf(p) === 'invalid')) return;
	for (const p of used) (p.path.unmodelled ??= []).push(`the RPKI state "${stateOf(p)}"`);
}

// AS numbers as "1.10" (bgp asnotation dot) are read as one number: 65546.
const readAsPath = (text: string) =>
	normalizeAsPath(text.replace(/(?<![\d.])(\d{1,5})\.(\d{1,5})(?![\d.])/g, (all, hi, lo) => (Number(hi) <= 65535 && Number(lo) <= 65535 ? String(Number(hi) * 65536 + Number(lo)) : all)));

// --- IOS-XE

// A path starts on the line before its next hop line: the AS path.
function iosBlocks(all: { n: number; text: string }[], out: ParsedOutput): Block[] {
	// A paste can come with an empty line after every line.
	const lines = all.filter((l) => l.text);
	const starts: number[] = [];
	lines.forEach((l, i) => {
		if (isHopLine(l.text) && i > 0) starts.push(i - 1);
	});
	return starts.map((s, k) => ({ start: lines[s].n, lines: lines.slice(s, k + 1 < starts.length ? starts[k + 1] : lines.length) }))
		.filter((b) => {
			if (b.lines.length < 2) {
				out.notes.push(`Line ${b.start}: a path without its next hop line was left out.`);
				return false;
			}
			return true;
		});
}

function readIos(b: Block, id: string, notes: string[]): ParsedPath | null {
	const [asLine, hopLine, ...rest] = b.lines;
	// "64500 64510, (suppressed due to dampening)"; the mark may also follow without a comma.
	const [asText, ...flags] = asLine.text.replace(/,?\s+(?=\((history|suppressed|received)\b)/i, ', ').split(/,\s+/);
	const asPath = /^Local$/i.test(asText) ? '' : readAsPath(asText);
	if (asPath === null) {
		notes.push(`Line ${asLine.n}: "${asLine.text}" was expected to be an AS path; this path was left out.`);
		return null;
	}
	const flagText = flags.join(', ');
	const path = basePath(id, asPath);
	if (/received-only/i.test(flagText)) path.invalid = 'received only (kept by soft reconfiguration, not used)';
	if (/suppressed due to dampening/i.test(flagText)) path.invalid = 'suppressed due to dampening';
	if (/history entry/i.test(flagText)) path.invalid = 'a history entry, withdrawn and kept only for dampening';
	for (const flag of flags) if (!AS_LINE_FLAGS.test(flag)) notes.push(`Line ${asLine.n}: "${flag}" was not read.`);
	if (!readHop(hopLine.text, path, 'ios')) {
		notes.push(`Line ${hopLine.n}: the next hop line "${hopLine.text}" could not be read; this path was left out.`);
		return null;
	}
	let multipath = false;
	let originRead = false;
	let kind = null as PeerKind | null;
	let sourced = false;
	let aggregated = false;
	let valid = false;
	const iosWord = (t: string) => {
		const metric = t.match(/^metric (\d+)$/);
		if (metric) path.med = Number(metric[1]);
		else if (t === 'valid') valid = true;
		else if (t === 'external') kind = 'ebgp';
		else if (t === 'internal' || t === 'confed-internal') kind = 'ibgp';
		else if (t === 'confed-external') kind = 'confed-ebgp';
		else if (t === 'sourced') sourced = true;
		else if (t === 'aggregated') aggregated = true;
		else if (t === 'best') path.routerBest = true;
		else if (/^multipath(\(\w+\))?$/.test(t)) multipath = true;
		else if (t === 'not synchronized') path.invalid ??= 'not synchronized';
		else return IOS_FLAGS.has(t);
		return true;
	};
	for (const l of rest) {
		const u = unmodelledIn(l.text);
		if (u) (path.unmodelled ??= []).push(u);
		if (readOrigin(l, path, notes, iosWord)) {
			originRead = true;
			continue;
		}
		if (readOriginator(l.text, path)) continue;
		if (!u && !IGNORED.some((r) => r.test(l.text))) notes.push(`Line ${l.n}: "${l.text}" was not read.`);
	}
	if (!originRead) {
		notes.push(`Line ${b.start}: the path has no Origin line; it was left out.`);
		return null;
	}
	if (sourced || aggregated) {
		path.kind = 'local';
		path.source = aggregated ? 'aggregate' : 'sourced';
		path.peer = null;
	} else if (kind) path.kind = kind;
	else (path.unmodelled ??= []).push('no "internal" or "external" mark');
	if (!valid) path.invalid ??= 'the router marks it as not valid';
	return { path, multipath, line: b.start };
}

// Marks after the AS path that are known.
const AS_LINE_FLAGS = /^\((received|suppressed due to dampening|history entry|aggregated by|stale|long-lived stale)\b|^imported (safety )?path from /i;

// Marks on the IOS-XE Origin line that do not change the comparison.
const IOS_FLAGS = new Set([
	'local',
	'atomic-aggregate',
	'backup/repair',
	'best-external',
	'group-best',
	'all',
	'best2',
	'best3',
	'stale',
	'recursive-via-connected',
	'recursive-via-host',
	'imported path from base',
]);

// --- NX-OS

function nxosBlocks(lines: { n: number; text: string }[]): Block[] {
	const blocks: Block[] = [];
	for (const l of lines) {
		if (/^Path type:/.test(l.text)) blocks.push({ start: l.n, lines: [l] });
		else if (blocks.length && l.text) blocks.at(-1)?.lines.push(l);
	}
	return blocks;
}

const NXOS_KINDS: Record<string, PeerKind> = {
	external: 'ebgp',
	internal: 'ibgp',
	'confed-external': 'confed-ebgp',
	'confed-internal': 'ibgp',
	local: 'local',
	redist: 'local',
	aggregate: 'local',
};

function readNxos(b: Block, id: string, notes: string[]): ParsedPath | null {
	const [typeLine, ...rest] = b.lines;
	const head = typeLine.text.match(/^Path type:\s*([\w-]+),\s*(.*)$/);
	if (!head) {
		notes.push(`Line ${typeLine.n}: "${typeLine.text}" could not be read; this path was left out.`);
		return null;
	}
	const path = basePath(id, '');
	const kind = NXOS_KINDS[head[1]];
	if (!kind) (path.unmodelled ??= []).push(`the path type "${head[1]}"`);
	else path.kind = kind;
	const status = head[2];
	if (/path is invalid/.test(status)) path.invalid = 'the router marks it as not valid';
	else if (!/path is valid/.test(status)) notes.push(`Line ${typeLine.n}: whether the path is valid was not read.`);
	if (/dampen|suppressed|history/i.test(status)) path.invalid ??= 'suppressed or kept only as history';
	if (/received only/.test(status)) path.invalid = 'received only (kept by soft reconfiguration, not used)';
	if (/is best path/.test(status)) path.routerBest = true;
	const multipath = /is multi-path/.test(status);
	const reason = status.match(/not best reason:\s*(.*?)\s*(?:,.*|\s+AS-Path:.*)?$/)?.[1];
	// In the guide's samples the AS path can follow on the same line.
	let asRead = false;
	let hopRead = false;
	let originRead = false;
	const readAs = (text: string, n: number) => {
		const m = text.match(/AS-Path:\s*(.*?)\s*,\s*path\b/);
		if (!m) return false;
		const as = /^NONE$/i.test(m[1]) ? '' : readAsPath(m[1]);
		if (as === null) notes.push(`Line ${n}: the AS path "${m[1]}" could not be read.`);
		else path.asPath = as;
		asRead = as !== null;
		return true;
	};
	const nxosWord = (t: string) => {
		const med = t.match(/^MED (?:(\d+)|not set)$/);
		if (med) path.med = med[1] ? Number(med[1]) : null;
		return !!med;
	};
	readAs(status, typeLine.n);
	for (const l of rest) {
		const u = unmodelledIn(l.text);
		if (u) (path.unmodelled ??= []).push(u);
		if (!asRead && readAs(l.text, l.n)) continue;
		if (!hopRead && isHopLine(l.text)) {
			hopRead = readHop(l.text, path, 'nxos');
			if (!hopRead) notes.push(`Line ${l.n}: the next hop line could not be read.`);
			continue;
		}
		if (readOrigin(l, path, notes, nxosWord)) {
			originRead = true;
			continue;
		}
		if (readOriginator(l.text, path)) continue;
		if (/^(path )?sourced (external|internal) to AS|^path locally originated|^external to AS$/.test(l.text)) continue;
		if (!u && !IGNORED.some((r) => r.test(l.text))) notes.push(`Line ${l.n}: "${l.text}" was not read.`);
	}
	if (!asRead || !hopRead || !originRead) {
		const missing = [!asRead && 'AS path', !hopRead && 'next hop', !originRead && 'Origin line'].filter(Boolean).join(', ');
		notes.push(`Line ${b.start}: the path’s ${missing} could not be read; it was left out.`);
		return null;
	}
	if (path.kind === 'local') path.peer = null;
	return { path, multipath, line: b.start, ...(reason && { routerReason: reason }) };
}

// --- Shared

function basePath(id: string, asPath: string): BgpPath {
	return {
		id,
		asPath,
		origin: 'igp',
		med: null,
		localPref: null,
		weight: 0,
		kind: 'ibgp',
		igpMetric: 0,
		routerId: null,
		originatorId: null,
		clusterListLength: 0,
		peer: null,
		received: null,
		routerBest: false,
	};
}

function readHop(text: string, path: BgpPath, platform: Platform): boolean {
	const m = text.match(NEXT_HOP);
	if (!m) return false;
	let metric: number | null = null;
	for (const [, inner] of m[2].matchAll(/\(([^)]*)\)/g)) {
		const metricMatch = inner.match(/^metric (\d+)$/);
		if (metricMatch) metric = Number(metricMatch[1]);
		else if (/^inaccessible\b/i.test(inner)) {
			path.invalid = 'next hop inaccessible';
			metric ??= 0;
		}
		// The table the next hop is in: "(via default)", "(via vrf RED)".
		else if (/^via /i.test(inner)) continue;
		else if (!ADDRESS(inner)) return false;
	}
	// IOS-XE leaves the metric out for a connected next hop; NX-OS always shows it.
	if (metric === null && platform === 'nxos') return false;
	path.igpMetric = metric ?? 0;
	// IOS-XE puts a star before a neighbor it learned from a listen range.
	const peer = ADDRESS(m[3].replace(/^\*/, ''));
	const rid = ADDRESS(m[4]);
	if (!peer || !rid || rid.family !== 4) return false;
	path.peer = peer.value === 0n ? null : peer;
	path.routerId = rid.value;
	return true;
}

// "Origin IGP, localpref 100, ...": the origin, and the words after it, which each platform writes
// its own way but for two. `read` takes the others, and says whether it knew the word.
function readOrigin(l: { n: number; text: string }, path: BgpPath, notes: string[], read: (word: string) => boolean): boolean {
	const origin = l.text.match(/^Origin (IGP|EGP|incomplete)(.*)$/i);
	if (!origin) return false;
	path.origin = origin[1].toLowerCase() as BgpPath['origin'];
	for (const word of origin[2].split(',').map((t) => t.trim())) {
		if (!word) continue;
		const number = word.match(/^(localpref|weight) (\d+)$/);
		if (number) path[number[1] === 'weight' ? 'weight' : 'localPref'] = Number(number[2]);
		else if (!read(word)) notes.push(`Line ${l.n}: "${word}" was not read.`);
	}
	return true;
}

// "Originator: 192.0.2.4, Cluster list: 192.0.2.3".
function readOriginator(text: string, path: BgpPath): boolean {
	const m = text.match(/^Originator:\s*(\S+?),?\s+Cluster list:\s*(.*)$/);
	if (!m) return false;
	const originator = ADDRESS(m[1]);
	if (originator?.family === 4) path.originatorId = originator.value;
	path.clusterListLength = m[2].split(/[\s,]+/).filter((c) => ADDRESS(c)).length;
	return true;
}

// IOS-XE lists paths newest first, unless deterministic-med groups the list. Elsewhere the order
// of arrival is not shown.
export function withArrival(parsed: ParsedOutput, s: Settings): BgpPath[] {
	const n = parsed.paths.length;
	const known = parsed.platform === 'ios' && s.platform === 'ios' && !s.deterministicMed;
	return parsed.paths.map((p, i) => ({ ...p.path, received: known ? n - 1 - i : null }));
}

// --- Settings from a router bgp section

export interface ConfigSettings {
	settings: Partial<Settings>;
	notes: string[];
}

type Rule = [RegExp, (m: RegExpMatchArray) => Partial<Settings> | string];

const IOS_RULES: Rule[] = [
	[/^bgp always-compare-med$/, () => ({ alwaysCompareMed: true })],
	[/^bgp deterministic-med$/, () => ({ deterministicMed: true })],
	[
		/^bgp bestpath med((?: confed| missing-as-worst)+)$/,
		(m) => ({ ...(m[1].includes('confed') && { medConfed: true }), ...(m[1].includes('missing-as-worst') && { medMissingAsWorst: true }) }),
	],
	[/^bgp bestpath as-path ignore$/, () => ({ asPathIgnore: true })],
	[/^bgp bestpath compare-routerid$/, () => ({ compareRouterId: true })],
	[/^bgp default local-preference (\d+)$/, (m) => ({ defaultLocalPref: Number(m[1]) })],
	[/^maximum-paths (\d+)$/, (m) => ({ maximumPaths: Number(m[1]) })],
	[/^maximum-paths ibgp (\d+)$/, (m) => ({ maximumPathsIbgp: Number(m[1]) })],
	[/^maximum-paths eibgp \d+/, () => '"maximum-paths eibgp" is not modelled.'],
	[/^bgp bestpath prefix-validate \S+/, (m) => `"${m[0]}" was noted; paths with different RPKI states are not modelled.`],
	[/^bgp bestpath aigp ignore$/, () => '"bgp bestpath aigp ignore" was noted; AIGP is not modelled.'],
	[/^bgp bestpath cost-community ignore$/, () => '"bgp bestpath cost-community ignore" was noted; the cost community is not modelled.'],
	[/^bgp bestpath (igp-metric ignore|as-path multipath-relax)$/, (m) => `"bgp bestpath ${m[1]}" is not in Cisco’s IOS-XE best-path document, so it is not modelled.`],
];

const NXOS_RULES: Rule[] = [
	[/^bestpath always-compare-med$/, () => ({ alwaysCompareMed: true })],
	[/^bestpath med missing-as-worst$/, () => ({ medMissingAsWorst: true })],
	[/^bestpath med confed$/, () => ({ medConfed: true })],
	[/^bestpath med non-deterministic$/, () => ({ deterministicMed: false })],
	[/^bestpath compare-routerid$/, () => ({ compareRouterId: true })],
	[/^bestpath as-path multipath-relax$/, () => ({ multipathRelax: true })],
	[/^bestpath igp-metric ignore$/, () => ({ igpMetricIgnore: true })],
	[/^maximum-paths (mixed|eibgp|local) \d+/, (m) => `"maximum-paths ${m[1]}" is not modelled.`],
	[/^bestpath origin-as \S+/, (m) => `"${m[0]}" is not modelled.`],
	[/^bestpath cost-community ignore$/, () => '"bestpath cost-community ignore" was noted; the cost community is not modelled.'],
	[/^maximum-paths (\d+)$/, (m) => ({ maximumPaths: Number(m[1]) })],
	[/^maximum-paths ibgp (\d+)$/, (m) => ({ maximumPathsIbgp: Number(m[1]) })],
];

// Reads only the router bgp section when there is one, so that OSPF's maximum-paths is not
// taken for BGP's. A setting given two different values (in two address families or VRFs) is
// left unset, with a note: the tool cannot tell which one the prefix is in.
export function settingsFromConfig(text: string, platform: Platform): ConfigSettings {
	const lines = text.replace(/\r\n?/g, '\n').split('\n');
	const hasSection = lines.some((l) => /^router bgp\s/.test(l));
	let inBgp = !hasSection;
	const values = new Map<keyof Settings, Set<number | boolean>>();
	const notes: string[] = [];
	for (const raw of lines) {
		if (hasSection) {
			if (/^router bgp\s/.test(raw)) inBgp = true;
			else if (/^\S/.test(raw) && !/^!/.test(raw)) inBgp = false;
		}
		if (!inBgp) continue;
		const line = raw.trim();
		for (const [re, apply] of platform === 'ios' ? IOS_RULES : NXOS_RULES) {
			const m = line.match(re);
			if (!m) continue;
			const r = apply(m);
			if (typeof r === 'string') notes.push(r);
			else for (const [k, v] of Object.entries(r) as [keyof Settings, number | boolean][]) {
				if (!values.has(k)) values.set(k, new Set());
				values.get(k)?.add(v);
			}
			break;
		}
	}
	const settings: Partial<Settings> = {};
	for (const [k, v] of values) {
		if (v.size > 1) {
			notes.push(`"${k}" has more than one value in the configuration (${[...v].join(', ')}), in different address families or VRFs; set it below.`);
			continue;
		}
		Object.assign(settings, { [k]: [...v][0] });
	}
	return { settings, notes };
}
