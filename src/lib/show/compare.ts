// Compares the tables in show output from before and after a change: what was lost, what was added
// and what changed. Tables are matched by what they hold (routes of a VRF, neighbors of an address
// family) and their rows by name, so the order of the output does not matter.
import { listed, pluralCount } from '../format';
import { type Field, type Format, type Item, type Kind, type Reading, type Run, type ShowTable, readShow, sameCommand } from './parse';

export type ChangeType = 'lost' | 'down' | 'changed' | 'up' | 'added';

export interface Change {
	type: ChangeType;
	name: string;
	// Everything known for a row on one side only; otherwise just the fields that differ.
	before: Field[];
	after: Field[];
}

export interface TableResult {
	title: string;
	changes: Change[];
	same: number;
	notes: string[];
}

export interface ShowResult {
	tables: TableResult[];
	// Tables found on one side only, which are not compared.
	notes: string[];
	lost: number;
	added: number;
	// Rows on both sides that differ, with those that went down or came up.
	changed: number;
	same: number;
	// Lines on each side that the tables account for.
	readBefore: Set<number>;
	readAfter: Set<number>;
}

const TITLE: Record<Kind, string> = {
	route4: 'IPv4 routes',
	route6: 'IPv6 routes',
	bgp: 'BGP neighbors',
	ospf: 'OSPF neighbors',
	ospf3: 'OSPFv3 neighbors',
	status: 'Interface status',
	brief: 'Interfaces',
	ip: 'IP interfaces',
	ip6: 'IPv6 interfaces',
	description: 'Interface descriptions',
	channel: 'Port channels',
	vpc: 'vPC',
	hsrp: 'HSRP groups',
	vrrp: 'VRRP groups',
	cdp: 'CDP neighbors',
	lldp: 'LLDP neighbors',
};
const KINDS = Object.keys(TITLE) as Kind[];
const ORDER: ChangeType[] = ['lost', 'down', 'changed', 'up', 'added'];
export const CHANGE_WORD: Record<ChangeType, string> = { lost: 'Lost', down: 'Went down', changed: 'Changed', up: 'Came up', added: 'Added' };

const PLATFORM: Record<Format, string> = { ios: 'IOS', nxos: 'NX-OS' };

const devicesOf = (reading: Reading) => [...new Set(reading.runs.filter((run) => run.tables.size).flatMap((run) => run.device ?? []))];

interface Pair {
	before: ShowTable;
	after: ShowTable;
	// The side whose output leaves this table out, though the command is there and printed others.
	without?: 'Before' | 'After';
}

// The same command on the other side, which printed nothing or left this table out, such as that of
// a VRF or address family without neighbors: an empty table, not a missing one.
function emptyRun(table: ShowTable, other: Reading, byDevice: boolean): Run | undefined {
	return other.runs.find(
		(run) =>
			run.command !== null &&
			(run.tables.size > 0 || !run.other) &&
			(!byDevice || run.device === table.device) &&
			[...table.runs].some((own) => sameCommand(own.command, run.command)),
	);
}

function pairUp(before: Reading, after: Reading, byDevice: boolean) {
	const pairs: Pair[] = [];
	const left = new Set(before.tables);
	const right = new Set(after.tables);
	const pair = (a: ShowTable, b: ShowTable) => {
		pairs.push({ before: a, after: b });
		left.delete(a);
		right.delete(b);
	};
	const alike = (a: ShowTable, b: ShowTable) => a.kind === b.kind && (!byDevice || a.device === b.device);
	for (const a of [...left]) {
		const b = [...right].find((t) => alike(a, t) && a.scope === t.scope);
		if (b) pair(a, b);
	}
	// Output without its command does not always name the address family. With one table left on
	// each side there is only one way to match them.
	for (const a of [...left]) {
		const mine = [...left].filter((t) => alike(a, t));
		const theirs = [...right].filter((t) => alike(a, t));
		if (mine.length === 1 && theirs.length === 1 && (a.scope === null || theirs[0].scope === null)) pair(a, theirs[0]);
	}
	const empty = (table: ShowTable, run: Run): ShowTable => ({ ...table, items: new Map(), runs: new Set([run]), rerun: false, repeated: 0, facts: [] });
	const readEmpty: { before: number[]; after: number[] } = { before: [], after: [] };
	for (const a of [...left]) {
		const run = emptyRun(a, after, byDevice);
		if (!run) continue;
		pairs.push({ before: a, after: empty(a, run), without: run.tables.size ? 'After' : undefined });
		readEmpty.after.push(run.line);
		left.delete(a);
	}
	for (const b of [...right]) {
		const run = emptyRun(b, before, byDevice);
		if (!run) continue;
		pairs.push({ before: empty(b, run), after: b, without: run.tables.size ? 'Before' : undefined });
		readEmpty.before.push(run.line);
		right.delete(b);
	}
	return { pairs, onlyBefore: [...left], onlyAfter: [...right], readEmpty };
}

function changeOf(name: string, a: Item | undefined, b: Item | undefined, presenceOnly: boolean, skip: string[]): Change | null {
	if (!a) return { type: 'added', name, before: [], after: b!.fields };
	if (!b) return { type: 'lost', name, before: a.fields, after: [] };
	if (presenceOnly) return null;
	const labels = [...new Set([...a.fields, ...b.fields].map(([label]) => label))];
	const value = (item: Item, label: string) => item.fields.find((field) => field[0] === label)?.[1] ?? '';
	const differ = labels.filter((label) => value(a, label) !== value(b, label) && !(skip.includes(label) && a.up === b.up));
	if (!differ.length) return null;
	// "Prefixes received" has no value for a session that is down: say nothing, not "none".
	const shown = (item: Item) => differ.flatMap((label): Field[] => (item.fields.some((f) => f[0] === label) ? [[label, value(item, label)]] : []));
	const type = a.up && b.up === false ? 'down' : a.up === false && b.up ? 'up' : 'changed';
	return { type, name, before: shown(a), after: shown(b) };
}

const commandsOf = (table: ShowTable) => [...table.runs].flatMap((run) => run.command ?? []);

function notesOf({ before, after, without }: Pair, ran: { before: string[]; after: string[] }, presenceOnly: boolean, skip: string[]): string[] {
	const notes: string[] = [];
	const [a, b] = [commandsOf(before), commandsOf(after)];
	const covered = (from: string[], by: string[]) => from.every((command) => by.some((other) => sameCommand(command, other)));
	if (a.length && b.length && !(covered(a, ran.after) && covered(b, ran.before)))
		notes.push(`The commands differ: ${listed(a.map((c) => `“${c}”`))} before, ${listed(b.map((c) => `“${c}”`))} after. If one shows less than the other, what it leaves out looks lost or added here.`);
	if (presenceOnly) notes.push(`Before is ${PLATFORM[before.format]} output and After is ${PLATFORM[after.format]}, which describe a route differently. Only whether each route is there is compared.`);
	if (skip.length) notes.push(`Before is ${PLATFORM[before.format]} output and After is ${PLATFORM[after.format]}, which word the status differently. Only up or down is compared.`);
	if (without) notes.push(`${without} has the output of the same command without this table, so it counts as empty there. If that output was cut short, paste all of it.`);
	for (const [side, table] of [['Before', before], ['After', after]] as const) {
		if (table.rerun) notes.push(`${side} holds the output of the same command more than once. The last one is used.`);
		if (table.repeated) notes.push(`${side} lists ${pluralCount(table.repeated, 'entry', 'entries')} under a name that came before. They are numbered and compared in order. If it holds two captures, keep one.`);
	}

	const restarted = [...before.items].flatMap(([key, item]) => {
		const [was, is] = [item.uptime, after.items.get(key)?.uptime];
		return was && is && is.seconds < was.seconds ? [`${item.name} (up ${was.text} before, ${is.text} after)`] : [];
	});
	if (restarted.length) {
		const shown = restarted.slice(0, 5);
		const more = restarted.length - shown.length;
		notes.push(
			`Up in both, but for a shorter time after than before, so ${restarted.length === 1 ? 'it went' : 'they went'} down in between: ${listed(more ? [...shown, `${more} more`] : shown)}. This is not counted as a change.`,
		);
	}
	return notes;
}

// Null when there is nothing to compare as show output, so the texts are compared line by line.
export function compareShow(beforeText: string, afterText: string): ShowResult | null {
	const before = readShow(beforeText);
	if (!before.tables.length && !before.runs.some((run) => run.command)) return null;
	const after = readShow(afterText);
	const [here, there] = [devicesOf(before), devicesOf(after)];
	const byDevice = here.length > 1 || there.length > 1;
	const { pairs, onlyBefore, onlyAfter, readEmpty } = pairUp(before, after, byDevice);
	if (!pairs.length) return null;
	for (const line of readEmpty.before) before.read.add(line);
	for (const line of readEmpty.after) after.read.add(line);

	// A command that printed nothing counts as run, but not one that failed.
	const ranIn = ({ runs }: Reading) => runs.flatMap((run) => (run.command && (run.tables.size || !run.other) ? [run.command] : []));
	const ran = { before: ranIn(before), after: ranIn(after) };
	const title = (table: ShowTable, scope = table.scope) => [byDevice && table.device, TITLE[table.kind], scope].filter(Boolean).join(', ');
	const tables = pairs
		.sort((p, q) => KINDS.indexOf(p.before.kind) - KINDS.indexOf(q.before.kind))
		.map((pair): TableResult => {
			const presenceOnly = pair.before.kind.startsWith('route') && pair.before.format !== pair.after.format;
			// "up" on IOS is "protocol-up/link-up/admin-up" on NX-OS.
			const skip = pair.before.kind === 'ip' && pair.before.format !== pair.after.format ? ['Status', 'Protocol'] : [];
			const changes: Change[] = [];
			let same = 0;
			for (const key of new Set([...pair.before.items.keys(), ...pair.after.items.keys()])) {
				const [a, b] = [pair.before.items.get(key), pair.after.items.get(key)];
				const change = changeOf((b ?? a)!.name, a, b, presenceOnly, skip);
				if (change) changes.push(change);
				else same++;
			}
			changes.sort((p, q) => ORDER.indexOf(p.type) - ORDER.indexOf(q.type));
			return { title: title(pair.before, pair.before.scope ?? pair.after.scope), changes, same, notes: notesOf(pair, ran, presenceOnly, skip) };
		});

	const notes: string[] = [];
	if (!byDevice && here[0] && there[0] && here[0] !== there[0]) notes.push(`Before is from ${here[0]} and After from ${there[0]}.`);
	for (const [side, other, only] of [['Before', 'After', onlyBefore], ['After', 'Before', onlyAfter]] as const)
		for (const table of only.filter((each) => each.items.size))
			notes.push(
				`${title(table)}: only in ${side} (${pluralCount(table.items.size, 'entry', 'entries')}), so not compared. If the command printed nothing on the other side, paste its prompt and command line into ${other} too, and the table counts as empty.`,
			);

	const count = (...types: ChangeType[]) => tables.reduce((sum, table) => sum + table.changes.filter((change) => types.includes(change.type)).length, 0);
	return {
		tables,
		notes,
		lost: count('lost'),
		added: count('added'),
		changed: count('down', 'changed', 'up'),
		same: tables.reduce((sum, table) => sum + table.same, 0),
		readBefore: before.read,
		readAfter: after.read,
	};
}

// "2 lost, 1 went down, 3 changed", or that nothing did.
export function tableSummary({ changes, same }: TableResult): string {
	const counts = ORDER.flatMap((type) => {
		const n = changes.filter((change) => change.type === type).length;
		return n ? [`${n.toLocaleString('en')} ${CHANGE_WORD[type].toLowerCase()}`] : [];
	});
	return [...(counts.length ? counts : ['No changes']), `${same.toLocaleString('en')} the same`].join(', ');
}

export const fieldText = (fields: Field[]) => fields.map(([label, value]) => `${label} ${value || 'none'}`).join(', ');

// The result as text to paste into a change record.
export function showText(result: ShowResult): string {
	const line = ({ type, name, before, after }: Change) => {
		const what = type === 'lost' ? fieldText(before) : type === 'added' ? fieldText(after) : `${fieldText(before)} -> ${fieldText(after)}`;
		return `${CHANGE_WORD[type]}: ${name}: ${what}`;
	};
	const blocks = result.tables.map((table) => [table.title, tableSummary(table), ...table.changes.map(line), ...table.notes.map((note) => `Note: ${note}`)].join('\n'));
	return [...blocks, ...result.notes.map((note) => `Note: ${note}`)].join('\n\n');
}
