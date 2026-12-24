// The results of the QoS policy analyzer: the counts, the problems, and a table for each policy-map
// with its classes and what was found about them.

import { copyButton, link, make } from '../../lib/dom';
import { capital } from '../../lib/format';
import type { ClassFinding, QosAnalysis } from '../../lib/qos/analyze';
import { type Check, type CheckReport, type HardwareChoice, SOURCES } from '../../lib/qos/checks';
import type { PolicyClass, PolicyMap, QosConfig } from '../../lib/qos/cisco';
import {
	CHECK_FAILS,
	type CountKey,
	LINE_CHANGES_NOTHING,
	NO_FINDINGS,
	checkedAgainst,
	childSentence,
	classSentence,
	findingsText,
	inventory,
	missingPolicy,
	summaryOf,
} from '../../lib/qos/words';

export interface Report {
	config: QosConfig;
	analysis: QosAnalysis;
	checks: CheckReport;
	hardware: HardwareChoice | null;
}

export function linkTo(content: string | Node, id: string, className = '') {
	const a = link(content, `#${id}`);
	if (className) a.className = className;
	return a;
}

// Policies from the top down, the way a packet meets them: attached ones first, then the other
// policies no class names as its child, each followed by its children in class order.
export function policyOrder(config: QosConfig): PolicyMap[] {
	const policies = [...config.policyMaps.values()];
	const childrenOf = (p: PolicyMap) => p.classes.flatMap((c) => (c.child && config.policyMaps.get(c.child)) || []);
	const children = new Set(policies.flatMap(childrenOf));
	const attached = config.attachments.map((a) => a.policy);
	const rank = (p: PolicyMap) => (attached.includes(p.name) ? attached.indexOf(p.name) : attached.length);
	const roots = policies.filter((p) => !children.has(p)).sort((a, b) => rank(a) - rank(b));
	const out = new Set<PolicyMap>();
	const visit = (p: PolicyMap) => {
		if (out.has(p)) return;
		out.add(p);
		childrenOf(p).forEach(visit);
	};
	roots.forEach(visit);
	// Policies only reached through a loop.
	policies.forEach(visit);
	return [...out];
}

// Where each policy's section and class rows are, so counts, links and the tester can point at them.
export interface Layout {
	section: (policy: string) => string | undefined;
	row: (policy: string, index: number) => string;
	// The rows of each policy, once drawn.
	rows: Map<string, HTMLTableRowElement[]>;
	// Where the first finding of each kind is.
	first: Partial<Record<CountKey, string>>;
}

export function layoutOf(order: PolicyMap[]): Layout {
	const ids = new Map(order.map((p, i) => [p.name, `policy-${i}`]));
	return { section: (policy) => ids.get(policy), row: (policy, index) => `${ids.get(policy)}-class-${index}`, rows: new Map(), first: {} };
}

// --- The lists above the policies

const issues = (title: string, items: { line: number; text: string; words: string }[], tone = '') =>
	make(
		'div',
		'issues',
		make('h2', '', title),
		make(
			'ul',
			'',
			...items.map(({ line, text, words }) =>
				make('li', '', make('span', 'ref', make('span', 'muted', `Line ${line}: `), make('code', '', text)), make('span', tone ? `line-note ${tone}` : 'line-note', words)),
			),
		),
	);

export function issueLists({ config, analysis, checks }: Report, layout: Layout): HTMLElement[] {
	const lists: HTMLElement[] = [];
	const problems = [...analysis.problems.map((p) => ({ ...p, words: p.message })), ...checks.missing.map((m) => ({ ...m, words: missingPolicy(m.policy) }))];
	if (problems.length) {
		const block = issues('Problems', problems, 'bad');
		block.id = 'problems';
		layout.first.problems = block.id;
		lists.push(block);
	}
	const notes = [...analysis.notes.map((n) => ({ ...n, words: n.message })), ...config.skipped.map((s) => ({ ...s, words: s.reason }))];
	if (notes.length) lists.push(issues('How lines are read', notes));
	return lists;
}

// --- The counts

// Class-maps that no policy and no other class-map names.
function unusedClassMaps(config: QosConfig): string[] {
	const used = new Set([...config.policyMaps.values()].flatMap((p) => p.classes.map((c) => c.name)));
	for (const map of config.classMaps.values()) for (const { criterion } of map.matches) if (criterion.kind === 'class') used.add(criterion.name);
	return [...config.classMaps.keys()].filter((name) => !used.has(name));
}

// The counts, as links to the first row they count, under one line of what was read. For after the
// policies are drawn, which is when the layout knows those rows.
export function summaryBlock({ config, analysis, checks, hardware }: Report, layout: Layout) {
	const summary = summaryOf(analysis, checks);
	const tile = (label: string, value: string, id: string | undefined, className = '') => {
		const parts = [make('span', '', label), make('b', '', value)];
		return id ? linkTo(make('span', 'stat-in', ...parts), id, `stat stat-link ${className}`) : make('div', `stat ${className}`, ...parts);
	};
	const tiles = summary.counts.map((c) => tile(c.label, c.n.toLocaleString('en'), layout.first[c.key]));
	if (summary.checksNotRun) tiles.push(tile('Checks', 'not run', 'hardware', 'not-run'));
	const against = checkedAgainst(config.platform, hardware);
	const unused = unusedClassMaps(config);
	return make(
		'div',
		'summary',
		make('div', 'summary-head', make('p', 'inventory', `${inventory(config)}.`), copyButton(() => findingsText(config, analysis, checks), 'Copy findings')),
		tiles.length > 0 && make('div', 'stats', ...tiles),
		summary.clean && make('p', 'clean', NO_FINDINGS, against ? ` No line under a class goes against ${against}.` : ''),
		checks.notChecked && make('p', 'not-run-line', checks.notChecked),
		// Named, not a finding.
		unused.length > 0 && make('p', 'muted unused', `Not used by any policy-map here: ${unused.join(', ')}.`),
	);
}

// The same in a sentence, for a screen reader.
export function summaryText({ config, analysis, checks }: Report): string {
	const summary = summaryOf(analysis, checks);
	const found = summary.counts.map((c) => `${c.label.toLowerCase()}: ${c.n}`).join(', ');
	return `${inventory(config)}. ${found ? `${capital(found)}.` : NO_FINDINGS}${summary.checksNotRun ? ' The lines under each class were not checked.' : ''}`;
}

// --- One policy

// A check's words: the line it is about, when that is not the class or policy itself, then the
// message and the document it follows. A note is set apart from a finding by its word.
function checkNote(c: Check, withLine: boolean) {
	const lead = c.kind === 'finding' ? [linkTo(CHECK_FAILS, 'checks', 'badge bad'), ' '] : [make('span', 'note-word', 'Note: ')];
	return make('span', `line-note${c.kind === 'note' ? ' aside' : ''}`, ...lead, withLine ? `“${c.text}”: ` : '', c.message, ' ', make('span', 'source-doc', `(${SOURCES[c.source]})`));
}

const STATUS_BADGES: Record<Exclude<ClassFinding['status'], 'ok'>, { key: CountKey; label: string; tone: string }> = {
	covered: { key: 'covered', label: 'Never matches', tone: 'bad' },
	empty: { key: 'empty', label: 'Matches nothing', tone: 'bad' },
	'too complex': { key: 'complex', label: 'Not analyzed', tone: '' },
};

// A class as written: its class-map with the lines that change nothing dimmed, its actions and its
// child policy.
function classCell(config: QosConfig, cls: PolicyClass, idleLines: Set<number>, layout: Layout) {
	const cell = make('td', 'class', make('code', 'name', cls.name));
	const code = (text: string) => make('code', '', text.trim());
	const map = config.classMaps.get(cls.name);
	if (map) {
		// On NX-OS a match-all is read as match-any, and says so here.
		const written = map.written ?? map.mode;
		cell.append(make('span', 'muted mode', ` match-${written}`));
		if (written !== map.mode) cell.append(make('span', 'mode read-as', `, read as match-${map.mode}`));
		cell.append(...map.matches.map((m) => make('span', idleLines.has(m.line) ? 'match changes' : 'match', code(m.text))));
	}
	for (const { action, text, sub = [] } of cls.actions)
		cell.append(make('span', action.kind === 'unread' ? 'action unread' : 'action', code(text)), ...sub.map((s) => make('span', 'action sub', code(s.text))));
	if (cls.child) {
		const target = layout.section(cls.child);
		const line = code(`service-policy ${cls.child}`);
		cell.append(make('span', 'action', target ? linkTo(line, target) : line));
	}
	return cell;
}

// What was found about a class, and noted.
function whatCell({ config, analysis, checks }: Report, policy: PolicyMap, index: number, idleLines: Set<number>, count: (key: CountKey) => void) {
	const cls = policy.classes[index];
	const map = config.classMaps.get(cls.name);
	const finding = analysis.policies.get(policy.name)?.[index];
	const cell = make('td', 'what');
	if (finding && finding.status !== 'ok') {
		const { key, label, tone } = STATUS_BADGES[finding.status];
		count(key);
		cell.append(linkTo(label, 'findings', `badge ${tone}`), ' ', classSentence(finding, policy.classes.map((c) => c.name)));
	}
	const found = (key: CountKey, label: string, reference: string, badge: string, words: string) => {
		count(key);
		cell.append(make('span', 'line-note', linkTo(label, reference, badge), ` ${words}`));
	};
	if (idleLines.size) {
		const lines = map!.matches.filter((m) => idleLines.has(m.line)).map((m) => `“${m.text.trim()}”`);
		found('lines', 'Changes nothing', 'findings', 'badge warn', `${lines.join(', ')}: ${LINE_CHANGES_NOTHING}`);
	}
	for (const c of analysis.children) if (c.child === policy.name && c.childClass === index) found('children', 'Out of reach', 'findings', 'badge bad', childSentence(c, config));
	for (const c of checks.checks) {
		if (c.policy !== policy.name || c.className !== cls.name) continue;
		if (c.kind === 'finding') count('unsupported');
		cell.append(checkNote(c, !c.text.startsWith('class ')));
	}
	for (const u of checks.unread) if (u.policy === policy.name && u.className === cls.name) found('unread', 'Not read', 'checks', 'badge', `“${u.text}”: ${u.reason}`);
	for (const note of map?.notes ?? []) cell.append(make('span', 'line-note aside', make('span', 'note-word', 'Note: '), note));
	return { cell, dimmed: finding?.status === 'covered' || finding?.status === 'empty' };
}

// Where the policy runs: on an interface, or under a parent's class.
function whereRun(config: QosConfig, policy: PolicyMap, layout: Layout) {
	const parts: (string | Node)[] = [`from line ${policy.line}`];
	for (const a of config.attachments) if (a.policy === policy.name) parts.push(`, ${a.direction} on ${a.interface}`);
	for (const parent of config.policyMaps.values())
		for (const c of parent.classes) if (c.child === policy.name) parts.push(', child of ', linkTo(parent.name, layout.section(parent.name)!), `, class ${c.name}`);
	return make('span', 'muted', ...parts);
}

// The table's parts keep their roles where the page's styles lay it out as blocks.
function withRole<T extends HTMLElement>(role: string, el: T): T {
	el.setAttribute('role', role);
	return el;
}

export function policySection(report: Report, policy: PolicyMap, layout: Layout) {
	const { config, analysis, checks } = report;
	const id = layout.section(policy.name)!;
	const countAt = (at: string) => (key: CountKey) => void (layout.first[key] ??= at);

	// Checks about the policy as a whole sit above its classes.
	const whole = checks.checks.filter((c) => c.policy === policy.name && !c.className);
	if (whole.some((c) => c.kind === 'finding')) countAt(id)('unsupported');

	const rows = policy.classes.map((cls, i) => {
		// The lines of its class-map that change nothing.
		const idleLines = new Set(analysis.lines.filter((l) => l.classMap === cls.name).map((l) => l.line.line));
		const rowId = layout.row(policy.name, i);
		const { cell, dimmed } = whatCell(report, policy, i, idleLines, countAt(rowId));
		const cells = [make('td', 'num', String(i + 1)), classCell(config, cls, idleLines, layout), cell];
		const row = withRole('row', make('tr', dimmed ? 'shadowed' : '', ...cells.map((c) => withRole('cell', c))));
		row.id = rowId;
		row.tabIndex = -1;
		return row;
	});
	layout.rows.set(policy.name, rows);

	const heading = (text: string, className = '') => {
		const th = withRole('columnheader', make('th', className, text));
		th.scope = 'col';
		return th;
	};
	const table = make(
		'table',
		'data entries',
		withRole('rowgroup', make('thead', '', withRole('row', make('tr', '', heading('#', 'num'), heading('Class'), heading('Finding or note'))))),
		withRole('rowgroup', make('tbody', '', ...rows)),
	);
	const section = make(
		'section',
		'list-report',
		make('div', 'list-head', make('h2', '', policy.name), whereRun(config, policy, layout)),
		whole.length > 0 && make('ul', 'policy-checks', ...whole.map((c) => make('li', '', checkNote(c, false)))),
		make('div', 'scroll', withRole('table', table)),
	);
	section.id = id;
	return section;
}
