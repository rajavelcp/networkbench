// Line-by-line comparison for the config and text compare tool.

export interface DiffOptions {
	// Leave out lines that change on every save: timestamps, sizes, checksums.
	noise: boolean;
	// Treat runs of spaces and tabs as one space, and ignore them at the ends of a line.
	whitespace: boolean;
	ignoreCase: boolean;
	// Leave out empty lines.
	blank: boolean;
}

export interface Line {
	// Line number in the pasted text, from 1.
	n: number;
	text: string;
	// What is compared: the text after the options are applied.
	key: string;
}

export interface Row {
	type: 'same' | 'add' | 'del';
	// The line on the old side (same, del) and on the new side (same, add).
	a?: Line;
	b?: Line;
}

// Lines that differ between two saves of the same configuration without anything having been
// changed, by platform.
const NOISE = [
	// Cisco IOS and IOS XE
	/^Building configuration/i,
	/^Current configuration\s*:/i,
	/^! ?Last configuration change at/i,
	/^! ?NVRAM config last updated/i,
	/^! ?No configuration change since last restart/i,
	/^ntp clock-period\b/i,
	/^Load for five secs/i,
	/^Time source is/i,
	// NX-OS and Arista EOS
	/^! ?Command:/i,
	/^! ?Running configuration last done at:/i,
	/^! ?Startup config saved at:/i,
	/^! ?Startup-config last modified at/i,
	/^! ?Time:/i,
	/^! ?device:/i,
	// IOS XR
	/^!! ?Last configuration change/i,
	/^!! ?IOS XR Configuration/i,
	// Junos
	/^## Last (commit|changed):/i,
	// ASA
	/^: (Saved|Written by|Serial Number|Hardware)\b/i,
	/^Cryptochecksum:/i,
	// FortiOS
	/^#(config-version|conf_file_ver|buildno|global_vdom)=/i,
];

export const isNoise = (line: string) => NOISE.some((pattern) => pattern.test(line.trim()));

// Splits text into the lines to compare. `ignored` counts the lines the options left out.
export function prepare(text: string, options: DiffOptions): { lines: Line[]; ignored: number } {
	const lines: Line[] = [];
	let ignored = 0;
	const all = text.replace(/\r\n?/g, '\n').split('\n');
	// A final newline is not an extra empty line.
	if (all.at(-1) === '') all.pop();
	all.forEach((raw, i) => {
		if ((options.blank && !raw.trim()) || (options.noise && isNoise(raw))) {
			ignored++;
			return;
		}
		let key = raw;
		if (options.whitespace) key = key.replace(/[ \t]+/g, ' ').trim();
		if (options.ignoreCase) key = key.toLowerCase();
		lines.push({ n: i + 1, text: raw, key });
	});
	return { lines, ignored };
}

type Op = [type: Row['type'], a: number, b: number];

// The most edits Myers' algorithm looks for inside one changed region before giving up and
// calling the whole region replaced. Keeps memory bounded on texts that share almost nothing.
const MAX_EDITS = 1500;

// Myers' shortest-edit-script algorithm over a[a0..a1) and b[b0..b1).
function myers(a: Int32Array, b: Int32Array, a0: number, a1: number, b0: number, b1: number, out: Op[]) {
	const n = a1 - a0;
	const m = b1 - b0;
	const max = Math.min(n + m, MAX_EDITS);
	const offset = max;
	const v = new Int32Array(2 * max + 2);
	const trace: Int32Array[] = [];
	let found = -1;

	search: for (let d = 0; d <= max; d++) {
		trace.push(v.slice());
		for (let k = -d; k <= d; k += 2) {
			let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
			let y = x - k;
			while (x < n && y < m && a[a0 + x] === b[b0 + y]) {
				x++;
				y++;
			}
			v[offset + k] = x;
			if (x >= n && y >= m) {
				found = d;
				break search;
			}
		}
	}

	if (found < 0) {
		for (let i = a0; i < a1; i++) out.push(['del', i, -1]);
		for (let j = b0; j < b1; j++) out.push(['add', -1, j]);
		return;
	}

	// Walk back from the end to recover the path, then emit it in order.
	const path: Op[] = [];
	let x = n;
	let y = m;
	for (let d = found; d > 0; d--) {
		const prev = trace[d];
		const k = x - y;
		const prevK = k === -d || (k !== d && prev[offset + k - 1] < prev[offset + k + 1]) ? k + 1 : k - 1;
		const prevX = prev[offset + prevK];
		const prevY = prevX - prevK;
		while (x > prevX && y > prevY) path.push(['same', a0 + --x, b0 + --y]);
		if (x === prevX) path.push(['add', -1, b0 + --y]);
		else path.push(['del', a0 + --x, -1]);
	}
	while (x > 0 && y > 0) path.push(['same', a0 + --x, b0 + --y]);
	for (let i = path.length - 1; i >= 0; i--) out.push(path[i]);
}

// Lines that appear exactly once on each side, kept where they come in the same order on both
// (the longest increasing run, as in patience diff). They pin the comparison to lines such as
// "interface Vlan10" rather than the many "!" and "exit" lines around them.
function anchors(a: Int32Array, b: Int32Array, a0: number, a1: number, b0: number, b1: number): [number, number][] {
	const seen = new Map<number, { count: number; at: number }>();
	for (let i = a0; i < a1; i++) {
		const entry = seen.get(a[i]);
		if (entry) entry.count++;
		else seen.set(a[i], { count: 1, at: i });
	}
	const inB = new Map<number, { count: number; at: number }>();
	for (let j = b0; j < b1; j++) {
		const entry = inB.get(b[j]);
		if (entry) entry.count++;
		else inB.set(b[j], { count: 1, at: j });
	}
	const pairs: [number, number][] = [];
	for (const [id, entry] of seen) {
		const other = inB.get(id);
		if (entry.count === 1 && other?.count === 1) pairs.push([entry.at, other.at]);
	}
	pairs.sort((p, q) => p[0] - q[0]);

	// Longest increasing subsequence on the b positions.
	const tails: number[] = [];
	const previous: number[] = new Array(pairs.length).fill(-1);
	pairs.forEach((pair, index) => {
		let low = 0;
		let high = tails.length;
		while (low < high) {
			const mid = (low + high) >> 1;
			if (pairs[tails[mid]][1] < pair[1]) low = mid + 1;
			else high = mid;
		}
		if (low > 0) previous[index] = tails[low - 1];
		tails[low] = index;
	});
	const chain: [number, number][] = [];
	for (let index = tails.length ? tails[tails.length - 1] : -1; index >= 0; index = previous[index]) chain.push(pairs[index]);
	return chain.reverse();
}

function diffRange(a: Int32Array, b: Int32Array, a0: number, a1: number, b0: number, b1: number, out: Op[]) {
	while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) out.push(['same', a0++, b0++]);
	let suffix = 0;
	while (a1 - suffix > a0 && b1 - suffix > b0 && a[a1 - 1 - suffix] === b[b1 - 1 - suffix]) suffix++;
	a1 -= suffix;
	b1 -= suffix;

	if (a0 === a1) {
		for (let j = b0; j < b1; j++) out.push(['add', -1, j]);
	} else if (b0 === b1) {
		for (let i = a0; i < a1; i++) out.push(['del', i, -1]);
	} else {
		const pins = anchors(a, b, a0, a1, b0, b1);
		if (pins.length) {
			let fromA = a0;
			let fromB = b0;
			for (const [i, j] of pins) {
				diffRange(a, b, fromA, i, fromB, j, out);
				out.push(['same', i, j]);
				fromA = i + 1;
				fromB = j + 1;
			}
			diffRange(a, b, fromA, a1, fromB, b1, out);
		} else {
			myers(a, b, a0, a1, b0, b1, out);
		}
	}
	for (let s = 0; s < suffix; s++) out.push(['same', a1 + s, b1 + s]);
}

// Compares two lists of lines by their keys. Within each changed stretch the removed lines
// come first, then the added ones.
export function diffLines(a: Line[], b: Line[]): Row[] {
	// Each distinct key becomes a number, so lines compare quickly.
	const ids = new Map<string, number>();
	const idOf = (key: string) => {
		let id = ids.get(key);
		if (id === undefined) ids.set(key, (id = ids.size));
		return id;
	};
	const ops: Op[] = [];
	diffRange(Int32Array.from(a, (line) => idOf(line.key)), Int32Array.from(b, (line) => idOf(line.key)), 0, a.length, 0, b.length, ops);

	const rows: Row[] = [];
	let added: Row[] = [];
	for (const [type, i, j] of ops) {
		if (type === 'add') {
			added.push({ type, b: b[j] });
			continue;
		}
		if (type === 'same') {
			rows.push(...added);
			added = [];
			rows.push({ type, a: a[i], b: b[j] });
		} else {
			rows.push({ type, a: a[i] });
		}
	}
	rows.push(...added);
	return rows;
}

// A piece of a line, and whether it differs from the line it is compared with.
export type Segment = [text: string, changed: boolean];

// Words, numbers, runs of spaces, and every other character on its own, so that one octet of
// an address or one item in a list can be marked without the rest.
const tokens = (text: string) => text.match(/[A-Za-z0-9_]+|\s+|./g) ?? [];

function segments(parts: [string, boolean][]): Segment[] {
	const out: Segment[] = [];
	parts.forEach(([text, changed], i) => {
		// A space between two changed words joins them into one mark.
		if (!changed && !text.trim() && parts[i - 1]?.[1] && parts[i + 1]?.[1]) changed = true;
		const last = out.at(-1);
		if (last && last[1] === changed) last[0] += text;
		else out.push([text, changed]);
	});
	return out;
}

// For a removed line and the added line that replaced it: each line split into the parts
// that stayed and the parts that changed, so the changed words can be highlighted. Null when
// the lines have too little in common for that to help.
export function changedParts(before: string, after: string): { before: Segment[]; after: Segment[] } | null {
	const line = (text: string, n: number): Line => ({ n, text, key: text });
	const rows = diffLines(tokens(before).map(line), tokens(after).map(line));
	const length = (type: Row['type']) => rows.filter((r) => r.type === type).reduce((sum, r) => sum + (r.b ?? r.a!).text.trim().length, 0);
	const kept = length('same');
	if (!kept || kept / (kept + Math.max(length('del'), length('add'))) < 0.4) return null;
	return {
		before: segments(rows.filter((r) => r.type !== 'add').map((r) => [r.a!.text, r.type === 'del'])),
		after: segments(rows.filter((r) => r.type !== 'del').map((r) => [r.b!.text, r.type === 'add'])),
	};
}

// An unchanged row, or a changed stretch: its removed rows, and the added ones that took their
// place.
export type Hunk = { same: Row } | { removed: Row[]; added: Row[] };

export function hunks(rows: Row[]): Hunk[] {
	const out: Hunk[] = [];
	for (const row of rows) {
		if (row.type === 'same') {
			out.push({ same: row });
			continue;
		}
		let last = out.at(-1);
		if (!last || 'same' in last) out.push((last = { removed: [], added: [] }));
		(row.type === 'del' ? last.removed : last.added).push(row);
	}
	return out;
}

// Within each changed stretch, the first removed line is matched with the first added line and
// so on, so the part that differs inside the line can be marked.
export function changedSegments(rows: Row[]): Map<Row, Segment[]> {
	const marks = new Map<Row, Segment[]>();
	for (const hunk of hunks(rows)) {
		if ('same' in hunk) continue;
		hunk.removed.slice(0, hunk.added.length).forEach((removed, k) => {
			const added = hunk.added[k];
			const part = changedParts(removed.a!.text, added.b!.text);
			if (!part) return;
			marks.set(removed, part.before);
			marks.set(added, part.after);
		});
	}
	return marks;
}

const indentOf = (text: string) => text.length - text.trimStart().length;

// Which rows to show when unchanged lines are hidden: the changes, `context` lines either side
// of each, and with `sections` the lines a change sits under, such as its "interface" line.
export function visibleRows(rows: Row[], context: number, sections: boolean): boolean[] {
	const show: boolean[] = new Array(rows.length).fill(false);
	const text = (row: Row) => (row.b ?? row.a!).text;
	rows.forEach((row, index) => {
		if (row.type === 'same') return;
		for (let i = Math.max(0, index - context); i <= Math.min(rows.length - 1, index + context); i++) show[i] = true;
		if (!sections) return;
		// Walk up: each earlier line that is indented less than the last one found is a parent.
		let indent = indentOf(text(row));
		for (let i = index - 1; i >= 0 && indent > 0; i--) {
			const line = text(rows[i]);
			if (!line.trim()) continue;
			if (indentOf(line) < indent) {
				indent = indentOf(line);
				show[i] = true;
			}
		}
	});
	return show;
}

// The comparison as text, in the style of `diff -u` without the headers: a space, + or -
// before each line.
export function toText(rows: Row[]): string {
	return rows.map((row) => `${row.type === 'add' ? '+' : row.type === 'del' ? '-' : ' '}${(row.b ?? row.a!).text}`).join('\n');
}
