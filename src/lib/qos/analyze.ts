// What is wrong in pasted QoS classification, proven with the sets in sets.ts or not reported:
//
//   - a policy class that never matches, because earlier classes surely take everything it
//     might match ("covered"), or because it matches no packet at all ("empty"; for a match-all,
//     the first line, or pair of lines, that cannot hold together is named);
//   - a match line that changes nothing in its class-map: the other lines settle it for every
//     packet, whatever the lines that cannot be read turn out to match. Two lines that cannot be
//     read (“match protocol http”, “match protocol dns”) never make each other needless;
//   - a child policy's class that never sees traffic under one parent class;
//   - references that cannot be read (missing, a near miss in case, another type, loops), and
//     notes from Cisco's documents on how a line is read.
//
// Where the arithmetic grows past MAX_BOXES, the answer is "too complex", never a guess. Unused
// class-maps are left to the config reference audit, and whether a class does the same as a
// later one needs the actions (milestone 5).
import { type Box, type Family, TooComplex, overlaps, subtract } from '../acl/space';
import type { ClassMap, MatchLine, QosConfig } from './cisco';
import { aclLookup, classMapProblem } from './classify';
import { ALL, type Sets, FAMILIES, classSets, combineSets, intersect, isEmpty, matchSets } from './sets';

export type ClassStatus = 'ok' | 'covered' | 'empty' | 'too complex';

export interface ClassFinding {
	// Index into the policy's classes.
	index: number;
	name: string;
	status: ClassStatus;
	// For covered: the earlier classes that take its traffic.
	by: number[];
	// For empty: the line, or the two lines, of its class-map that cannot hold together.
	conflict?: MatchLine[];
}

export interface LineFinding {
	classMap: string;
	line: MatchLine;
}

export interface ChildFinding {
	// The parent policy and its class, and the child policy and its class that never sees traffic.
	parent: string;
	parentClass: number;
	child: string;
	childClass: number;
	// The child's earlier classes that take what does reach it, if any.
	by: number[];
}

export interface Problem {
	line: number;
	text: string;
	message: string;
}

export interface QosAnalysis {
	policies: Map<string, ClassFinding[]>;
	lines: LineFinding[];
	children: ChildFinding[];
	problems: Problem[];
	notes: Problem[];
	// Class-maps whose own lines were too many to check one by one.
	tooComplex: string[];
}

const emptyIn = (sets: Sets, key: 'sure' | 'maybe') => FAMILIES.every((f) => isEmpty(sets[f][key]));

// The packets that may reach each class of a policy, within `within` (every packet, or what a
// parent class lets through): what may match it, less what earlier classes surely take.
function reach(classes: Sets[], within: Sets) {
	return classes.map((own, i) => {
		const out = {} as Record<Family, Box[]>;
		const by = new Set<number>();
		for (const f of FAMILIES) {
			let left = intersect(own[f].maybe, within[f].maybe);
			for (let j = 0; j < i && left.length; j++) {
				if (!overlaps(left, classes[j][f].sure)) continue;
				by.add(j);
				left = subtract(left, classes[j][f].sure);
			}
			out[f] = left;
		}
		return { left: out, by: [...by].sort((a, b) => a - b) };
	});
}

// What a match line says, for comparing two of them: a line that cannot be read by its own words.
const saying = ({ criterion, not, text }: MatchLine) => (criterion.kind === 'unknown' ? text.toLowerCase().split(/\s+/).join(' ') : JSON.stringify({ not, criterion }));

// Whether a line's values are settled by the class-map's other lines of its kind, for a packet no
// document places (an untagged frame's CoS, an IPv6 packet's precedence): “cos 5” beside “cos 5 6”.
function valuesSettled(mode: 'any' | 'all', m: MatchLine, others: MatchLine[]): boolean {
	const c = m.criterion;
	if (c.kind !== 'cos' && c.kind !== 'precedence') return false;
	const lists = others.flatMap((o) => {
		const d = o.criterion;
		const alike = d.kind === c.kind && o.not === m.not && (d.kind === 'cos' || (c.kind === 'precedence' && d.ipv4Only === c.ipv4Only));
		return alike ? [d.values] : [];
	});
	if (!lists.length) return false;
	// “not” turns any into all: either every value is in some other line, or what all the other
	// lines share is in this one.
	if ((mode === 'any') !== m.not) return c.values.every((v) => lists.some((l) => l.includes(v)));
	return lists[0].filter((v) => lists.every((l) => l.includes(v))).every((v) => c.values.includes(v));
}

// Whether the class-map matches the same packets without line k, whatever its unknown lines match.
function changesNothing(map: ClassMap, k: number, sets: Sets[]): boolean {
	const m = map.matches[k];
	const others = map.matches.filter((_, j) => j !== k);
	if (others.some((o) => saying(o) === saying(m)) || valuesSettled(map.mode, m, others)) return true;
	const rest = combineSets(map.mode, sets.filter((_, j) => j !== k));
	return FAMILIES.every((f) => (map.mode === 'any' ? isEmpty(subtract(sets[k][f].maybe, rest[f].sure)) : isEmpty(subtract(rest[f].maybe, sets[k][f].sure))));
}

// The first line of a match-all class-map that matches nothing, or the first pair that cannot
// hold together.
function conflictOf(config: QosConfig, map: ClassMap, memo: Map<string, Sets>): MatchLine[] | undefined {
	const lines = map.matches.map((m) => matchSets(config, m, memo));
	const one = lines.findIndex((l) => emptyIn(l, 'maybe'));
	if (one >= 0) return [map.matches[one]];
	if (map.mode !== 'all') return undefined;
	for (let a = 0; a < lines.length; a++)
		for (let b = a + 1; b < lines.length; b++) if (emptyIn(combineSets('all', [lines[a], lines[b]]), 'maybe')) return [map.matches[a], map.matches[b]];
	return undefined;
}

export function analyzeQos(config: QosConfig): QosAnalysis {
	const memo = new Map<string, Sets>();
	const result: QosAnalysis = { policies: new Map(), lines: [], children: [], problems: [], notes: [], tooComplex: [] };
	const everything: Sets = { 4: { sure: [ALL], maybe: [ALL] }, 6: { sure: [ALL], maybe: [ALL] } };

	// --- References and notes
	const seen = new Set<string>();
	const problem = (line: number, text: string, message: string | undefined) => {
		const key = `${line} ${message}`;
		if (!message || seen.has(key)) return;
		seen.add(key);
		result.problems.push({ line, text, message });
	};
	for (const policy of config.policyMaps.values()) {
		for (const c of policy.classes) {
			if (c.line) problem(c.line, `class ${c.name}`, classMapProblem(config, c.name));
			if (c.child && !config.policyMaps.has(c.child)) problem(c.line, `class ${c.name}`, `Policy-map “${c.child}” is not in the pasted configuration.`);
		}
	}
	for (const map of config.classMaps.values()) {
		for (const note of map.notes) result.notes.push({ line: map.line, text: map.text, message: note });
		if (!map.matches.length) problem(map.line, map.text, `Class-map “${map.name}” has no match lines, and Cisco’s documents do not say what an empty class matches.`);
		for (const m of map.matches) {
			const c = m.criterion;
			if (c.kind === 'unknown') result.notes.push({ line: m.line, text: m.text, message: c.reason });
			if (c.kind === 'class') problem(m.line, m.text, classMapProblem(config, c.name));
			if (c.kind === 'acl') {
				const { lists, problem: missing, notModelled } = aclLookup(config, c.name, c.numbered);
				problem(m.line, m.text, missing);
				for (const reason of notModelled.values()) result.notes.push({ line: m.line, text: m.text, message: reason });
				if (config.platform === 'nxos')
					for (const list of lists) {
						const deny = list.entries.find((e) => !e.implicit && !e.rejected && e.action === 'deny');
						if (deny)
							result.notes.push({
								line: m.line,
								text: m.text,
								message: `Access list “${list.name}” has a deny line (“${deny.text}”), which matches like a permit: Cisco’s Nexus 9000 QoS guide says permit and deny are ignored in a QoS match.`,
							});
					}
			}
		}
	}
	// Loops of match class-map, each reported once, on the line that closes it.
	const visit = (name: string, stack: string[]) => {
		const map = config.classMaps.get(name);
		if (!map) return;
		for (const m of map.matches) {
			if (m.criterion.kind !== 'class') continue;
			if ([...stack, name].includes(m.criterion.name)) problem(m.line, m.text, `Class-map “${m.criterion.name}” contains itself through “match class-map”.`);
			else visit(m.criterion.name, [...stack, name]);
		}
	};
	for (const name of config.classMaps.keys()) visit(name, []);
	const policyLoop = (name: string, stack: string[]) => {
		for (const c of config.policyMaps.get(name)?.classes ?? []) {
			if (!c.child) continue;
			if ([...stack, name].includes(c.child)) problem(c.line, `class ${c.name}`, `Policy-map “${c.child}” contains itself through service-policy.`);
			else if (config.policyMaps.has(c.child)) policyLoop(c.child, [...stack, name]);
		}
	};
	for (const name of config.policyMaps.keys()) policyLoop(name, []);

	// --- Policy classes
	const policySets = new Map<string, Sets[] | null>();
	for (const policy of config.policyMaps.values()) {
		try {
			const sets = policy.classes.map((c) => classSets(config, c.name, [], memo));
			policySets.set(policy.name, sets);
			const reached = reach(sets, everything);
			result.policies.set(
				policy.name,
				policy.classes.map((c, i): ClassFinding => {
					if (emptyIn(sets[i], 'maybe')) {
						const map = config.classMaps.get(c.name);
						const conflict = map ? conflictOf(config, map, memo) : undefined;
						return { index: i, name: c.name, status: 'empty', by: [], ...(conflict ? { conflict } : {}) };
					}
					if (FAMILIES.every((f) => isEmpty(reached[i].left[f]))) return { index: i, name: c.name, status: 'covered', by: reached[i].by };
					return { index: i, name: c.name, status: 'ok', by: [] };
				}),
			);
		} catch (error) {
			if (!(error instanceof TooComplex)) throw error;
			policySets.set(policy.name, null);
			result.policies.set(
				policy.name,
				policy.classes.map((c, i) => ({ index: i, name: c.name, status: 'too complex', by: [] })),
			);
		}
	}

	// --- Lines that change nothing
	for (const map of config.classMaps.values()) {
		if (map.matches.length < 2) continue;
		try {
			const all = map.matches.map((m) => matchSets(config, m, memo));
			map.matches.forEach((m, k) => {
				if (changesNothing(map, k, all)) result.lines.push({ classMap: map.name, line: m });
			});
		} catch (error) {
			if (!(error instanceof TooComplex)) throw error;
			result.tooComplex.push(map.name);
		}
	}

	// --- Child classes that never see traffic under a parent class
	for (const policy of config.policyMaps.values()) {
		const sets = policySets.get(policy.name);
		const findings = result.policies.get(policy.name)!;
		if (!sets) continue;
		let reached: ReturnType<typeof reach>;
		try {
			reached = reach(sets, everything);
		} catch (error) {
			if (!(error instanceof TooComplex)) throw error;
			continue;
		}
		policy.classes.forEach((c, i) => {
			const child = c.child ? config.policyMaps.get(c.child) : undefined;
			const childSets = c.child ? policySets.get(c.child) : null;
			if (!child || !childSets || findings[i].status !== 'ok' || child.name === policy.name) return;
			const childFindings = result.policies.get(child.name)!;
			// What reaches the parent class may be in the child policy's classes.
			const within: Sets = { 4: { sure: [], maybe: reached[i].left[4] }, 6: { sure: [], maybe: reached[i].left[6] } };
			try {
				const inner = reach(childSets, within);
				child.classes.forEach((_, k) => {
					if (childFindings[k].status !== 'ok') return;
					if (FAMILIES.every((f) => isEmpty(inner[k].left[f]))) result.children.push({ parent: policy.name, parentClass: i, child: child.name, childClass: k, by: inner[k].by });
				});
			} catch (error) {
				if (!(error instanceof TooComplex)) throw error;
			}
		});
	}
	return result;
}

