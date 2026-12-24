// What the readers of an OSPFv2 and an OSPFv3 database (parse.ts and parse3.ts) share: the shape
// of the result, and the lines both versions print alike.
import { parseAddress } from '../ip';
import { type ExternalLsa, MAX_AGE } from './spf';

export interface ParseNote {
	// Counted from 1; null for a note about the whole output.
	line: number | null;
	text: string;
}

export interface ParsedAreaOf<Database> {
	// As the output writes it ("0", "0.0.0.0").
	name: string;
	// The area as a number, so "0" and "0.0.0.0" are one area.
	id: bigint;
	db: Database;
	// LSAs of other types in this area's sections, not read ("Opaque Area": 4).
	skipped: Record<string, number>;
}

export interface ParsedDatabaseOf<Database> {
	// From "OSPF Router with ID (X)": the router the output was taken on.
	routerId: bigint | null;
	areas: ParsedAreaOf<Database>[];
	// Type 5 LSAs, which belong to no one area.
	externals: ExternalLsa[];
	notes: ParseNote[];
	// Why the result may miss paths, like the engine's `limits`.
	limits: string[];
	// Why the output cannot be used at all.
	problems: string[];
}

const addressOf = (family: 4 | 6) => (text: string): bigint | null => {
	const a = parseAddress(text);
	return a && a.family === family ? a.value : null;
};
export const v4 = addressOf(4);
export const v6 = addressOf(6);

// "0", "0.0.0.0" and "10" as an area number.
const areaNumber = (text: string) => (/^\d+$/.test(text) ? BigInt(text) : v4(text));

// "MAXAGE(3601)" or "12 (DoNotAge)", after "LS age:".
export const ageOf = (text: string) => (/MAXAGE/i.test(text) ? MAX_AGE : Number(/\d+/.exec(text)?.[0] ?? 0));

// "Router Link States (Area 0)": the kind of LSA, and the area where there is one.
export function sectionLine(line: string): { kind: string; area?: string } | null {
	const m = /^(?:Displaying\s+)?(.+?)\s*Link States(?:\s*\((?:Area\s+([^)]+?))?\))?\s*$/i.exec(line);
	return m && !/^Link connected/i.test(line) ? { kind: m[1].trim(), area: m[2]?.trim() } : null;
}

// Lines of both versions that carry nothing the calculation uses.
export const IGNORED = [
	/^LS Seq Number:/i,
	/^Checksum:/i,
	/^Length:/i,
	/^Routing Bit Set/i,
	/^Adv Router is not-reachable/i,
	/^Delete flag/i,
	/^Do Not Age/i,
	// A prompt and command pasted with the output ("R1#show ip ospf database network").
	/^\S+[#>]\s*show\b/i,
	// The prompt after the output ("R1#", "SW1(5)#"), and a comment line, as Cisco's documents have.
	/^[\w.()-]+[#>]$/,
	/^!/,
	/^Unconditional NSSA translator$/i,
];

// A result being filled as the lines are read. `emptyDatabase` makes the database of a new area.
export class DatabaseText<Database> {
	routerId: bigint | null = null;
	readonly areas = new Map<bigint, ParsedAreaOf<Database>>();
	readonly externals: ExternalLsa[] = [];
	readonly notes: ParseNote[] = [];
	readonly limits: string[] = [];
	readonly problems: string[] = [];

	constructor(private readonly emptyDatabase: () => Database) {}

	note(line: number | null, text: string) {
		this.notes.push({ line, text });
	}

	// The output was taken on the first router named; another means a second process.
	router(text: string, line: number) {
		const id = v4(text);
		if (id !== null && this.routerId !== null && id !== this.routerId)
			this.note(line, `A second router ID, ${text}: the output holds more than one process; the first router is the one it was taken on.`);
		this.routerId ??= id;
	}

	area(name: string, line: number): ParsedAreaOf<Database> | null {
		const id = areaNumber(name);
		if (id === null) {
			this.note(line, `Area "${name}" is not an area number; its LSAs are not read.`);
			return null;
		}
		let area = this.areas.get(id);
		if (!area) {
			area = { name, id, db: this.emptyDatabase(), skipped: {} };
			this.areas.set(id, area);
		}
		return area;
	}

	// A line no rule reads: named, unless it has nothing to read or is known to be of no use.
	unread(line: string, n: number, ignored: RegExp[]) {
		if (ignored.some((re) => re.test(line))) return;
		if (/\w/.test(line)) this.note(n, `Line ${n} was not read: "${line}".`);
	}

	// "2 Opaque Area LSAs, 1 Type-10 LSA", for an area's skipped LSAs; empty without any.
	skippedWords({ skipped }: ParsedAreaOf<Database>) {
		return Object.entries(skipped).map(([kind, n]) => `${n} ${kind} LSA${n === 1 ? '' : 's'}`).join(', ');
	}

	result(areas: ParsedAreaOf<Database>[]): ParsedDatabaseOf<Database> {
		const { routerId, externals, notes, limits, problems } = this;
		return { routerId, areas, externals, notes, limits, problems };
	}
}

// The rules for an LSA's lines, tried in order: what a line that matches says. A rule that returns
// false leaves the line to the ones after it.
export type LineRule = [pattern: RegExp, read: (match: RegExpExecArray, n: number) => void | boolean];
export const readLine = (rules: LineRule[], line: string, n: number) =>
	rules.some(([pattern, read]) => {
		const match = pattern.exec(line);
		return match !== null && read(match, n) !== false;
	});

export const skip = ({ skipped }: ParsedAreaOf<unknown>, kind: string) => {
	skipped[kind] = (skipped[kind] ?? 0) + 1;
};
