// Which OSPF version a paste is, and the view of it: OSPFv2 through parse.ts and the V2 adapter,
// OSPFv3 through parse3.ts and V3. The page calls only these.
import { type ParsedDatabase, parseDatabase } from './parse';
import { type ParsedDatabase3, parseDatabase3 } from './parse3';
import { type OspfView, type SweepRow, type ViewOptions, explainWith, lsdbOf, sweepViewWith } from './view';
import { type Sweep, type SweepRequest, V2 } from './whatif';
import { V3 } from './whatif3';

export type ParsedAny = { version: 2; parsed: ParsedDatabase } | { version: 3; parsed: ParsedDatabase3 };

// OSPFv3's header, or lines only OSPFv3 prints.
const V3_SIGNS = /OSPFv3 Router with ID|Intra[- ]Area[- ]Prefix|Link \(Type-8\)|Local Interface ID:|Referenced LSA Type:/i;
const V2_SIGNS = /(^|\s)OSPF Router with ID|\(Link ID\)|TOS 0 Metrics?:/i;

export function parseAny(text: string): ParsedAny {
	const v3 = V3_SIGNS.test(text);
	if (v3 && V2_SIGNS.test(text)) {
		const parsed = parseDatabase('');
		return { version: 2, parsed: { ...parsed, notes: [], problems: ['The paste holds both OSPFv2 and OSPFv3 output. Paste one at a time.'] } };
	}
	return v3 ? { version: 3, parsed: parseDatabase3(text) } : { version: 2, parsed: parseDatabase(text) };
}

export const explainAny = (p: ParsedAny, options: ViewOptions = {}): OspfView =>
	p.version === 3 ? explainWith(V3, p.parsed, options) : explainWith(V2, p.parsed, options);

// What the sweep's worker is asked for an area and a router.
export const sweepRequest = (p: ParsedAny, area: bigint, root: bigint): SweepRequest => ({
	lsdb: p.version === 3 ? lsdbOf(p.parsed) : lsdbOf(p.parsed),
	area,
	root,
	version: p.version,
});

export function sweepViewAny(p: ParsedAny, s: Sweep, area: bigint): { rows: SweepRow[]; summary: string } | null {
	if (p.version === 3) {
		const a = p.parsed.areas.find((x) => x.id === area);
		return a ? sweepViewWith(V3, s, a.db) : null;
	}
	const a = p.parsed.areas.find((x) => x.id === area);
	return a ? sweepViewWith(V2, s, a.db) : null;
}
