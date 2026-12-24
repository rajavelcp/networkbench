// The tools index's one-line descriptions, and the featured tools' samples, whose rows the home page
// shows. Each sample is compared with what the tool's own engine gives for the example it links to,
// so the site cannot show output a tool does not produce.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyzeAcl } from '../src/lib/acl/analyze';
import { type Acl, parseConfig } from '../src/lib/acl/cisco';
import { SAMPLE_CONFIG } from '../src/lib/acl/examples';
import { explain, FINDING_WORD } from '../src/lib/acl/words';
import { EXAMPLES } from '../src/lib/automation/examples';
import { render } from '../src/lib/automation/render';
import { SIMPLE_AUDIT } from '../src/lib/config/examples';
import { REMEDIATION_SAMPLES } from '../src/lib/config/remediate-examples';
import { handle as remediation } from '../src/lib/config/remediate-job';
import { handle as audit } from '../src/lib/config/report';
import { buildCapture } from '../src/lib/capture/build';
import { EXAMPLES as CAPTURE_EXAMPLES } from '../src/lib/capture/state';
import { SIMPLE_POLICY } from '../src/lib/policy/examples';
import { handle as policy } from '../src/lib/policy/report';
import { parseRouteLine } from '../src/lib/policy/routes';
import { defaultSettings } from '../src/lib/bestpath/decide';
import { BEST_PATH_SAMPLES } from '../src/lib/bestpath/examples';
import { parseBgpOutput, settingsFromConfig } from '../src/lib/bestpath/parse';
import { explain as bestPath } from '../src/lib/bestpath/view';
import { decodePacket } from '../src/lib/packet';
import { PACKET_EXAMPLES } from '../src/lib/packet-examples';
import { explain as packetExplain } from '../src/lib/packet-explain';
import { FEATURED, type SampleRow } from '../src/data/featured';
import { findTool, toolGroups } from '../src/data/tools';

// The longest line that stays on one line in a column of the index at full width, checked by eye.
// Between the one-column width (34rem) and about 46rem the columns are narrower and some lines
// wrap; that was accepted rather than dropping to one column sooner. Raise it only after looking
// at the page at full width.
const MAX_SHORT = 46;
// What a tool takes, in the mono type under its short line: shorter, as mono is wider.
const MAX_TAKES = 34;
// The sentence naming a tool's sources (`source`), after "Runs in your browser" or the services it
// queries under its title: with the longest of those, two lines on a laptop and four on a phone.
const MAX_SOURCE = 120;

// The home page shows a few rows of each sample under the tool's name: at most this many, and
// commands no longer than MAX_HOME_CODE characters, so each stays on one line in the home page's
// column at full width (checked by eye).
const MAX_HOME_ROWS = 3;
const MAX_HOME_CODE = 64;
// The line the tools index shows after "prints": at most two lines in a column at full width.
const MAX_LISTED = 80;

const sample = (href: string) => FEATURED.find((item) => item.href === href)!;
const codes = (rows: SampleRow[]) => rows.filter((row) => row.code !== undefined).map((row) => row.code!);
const example = (href: string) => new URLSearchParams(sample(href).example);

describe('the tools index', () => {
	it('has a one-line description for every tool', () => {
		for (const tool of toolGroups.flatMap((group) => group.tools)) {
			expect(tool.short.length, tool.href).toBeGreaterThan(0);
			expect(tool.short.length, tool.href).toBeLessThanOrEqual(MAX_SHORT);
			expect(tool.short, tool.href).not.toMatch(/\.$/);
			expect(tool.takes.length, tool.href).toBeGreaterThan(0);
			expect(tool.takes.length, tool.href).toBeLessThanOrEqual(MAX_TAKES);
		}
	});

	// The home page, the tools index and About promise that every tool names its sources on its
	// page: one sentence, naming documents, services or the arithmetic.
	it('names every tool’s sources in one sentence', () => {
		for (const tool of toolGroups.flatMap((group) => group.tools)) {
			expect(tool.source, tool.href).toMatch(/^[A-Z].*\.$/);
			expect(tool.source.length, tool.href).toBeLessThanOrEqual(MAX_SOURCE);
			expect(tool.source, tool.href).not.toMatch(/n’t|n't|'/);
		}
	});

	// A source that links to the page's own section on its sources needs that section.
	it('links each source to a section its page has', () => {
		for (const tool of toolGroups.flatMap((group) => group.tools)) {
			if (!tool.sourceRef) continue;
			const page = readFileSync(new URL(`../src/pages${tool.href.replace(/\/$/, '')}.astro`, import.meta.url), 'utf8');
			expect(page, tool.href).toContain(`id="${tool.sourceRef}"`);
		}
	});

	it('features tools that exist, each once, with a sample', () => {
		expect(new Set(FEATURED.map((item) => item.href)).size).toBe(FEATURED.length);
		for (const item of FEATURED) {
			expect(findTool(item.href), item.href).toBeDefined();
			expect(item.rows.length, item.href).toBeGreaterThan(0);
			expect(item.example, item.href).toMatch(/^\?\w+=/);
			expect(item.does, item.href).toMatch(/\.$/);
			expect(item.follows, item.href).not.toMatch(/\.$/);
		}
	});

	it('shows on the home page a few rows of each sample, in order, with something the tool prints', () => {
		for (const item of FEATURED) {
			expect(item.home.length, item.href).toBeGreaterThan(0);
			expect(item.home.length, item.href).toBeLessThanOrEqual(MAX_HOME_ROWS);
			item.home.forEach((at, i) => {
				expect(item.rows[at], `${item.href} row ${at}`).toBeDefined();
				if (i > 0) expect(at, item.href).toBeGreaterThan(item.home[i - 1]);
			});
			const rows = item.home.map((at) => item.rows[at]);
			// Not only what the visitor gives it: a verdict or a line of its output.
			expect(rows.some((row) => !row.input && (row.code !== undefined || row.tone)), item.href).toBe(true);
			for (const row of rows) if (row.code) expect(row.code.length, row.code).toBeLessThanOrEqual(MAX_HOME_CODE);
		}
	});

	it('lists on the tools index one line each tool prints, not one it is given', () => {
		for (const item of FEATURED) {
			const row = item.rows[item.listed];
			expect(row, item.href).toBeDefined();
			expect(row.input, item.href).toBeUndefined();
			const text = (row.code ?? row.note)!.trim();
			expect(text.length, item.href).toBeGreaterThan(0);
			expect(text.length, text).toBeLessThanOrEqual(MAX_LISTED);
		}
	});
});

describe('the featured samples', () => {
	it('config remediation: the commands for the simple pair, in order', () => {
		const pair = REMEDIATION_SAMPLES.find((x) => x.id === example('/tools/config-remediation/').get('example'))!;
		const result = remediation({ running: pair.running, intended: pair.intended, platform: 'auto' });
		if (result.kind !== 'done') throw new Error(result.message);
		const lines = result.lines.map((line) => line.text);
		// The sample leaves lines out, but never reorders them.
		let at = -1;
		for (const code of codes(sample('/tools/config-remediation/').rows)) {
			const next = lines.indexOf(code, at + 1);
			expect(next, code).toBeGreaterThan(at);
			at = next;
		}
		// The one line the sample says is marked to check is the only one that is, with the tool's
		// own words under it.
		const marked = result.lines.filter((line) => line.note);
		expect(marked.map((line) => [line.text, line.note!.level])).toEqual([[' no ip verify unicast source reachable-via rx', 'check']]);
		const rows = sample('/tools/config-remediation/').rows;
		const noted = rows.findIndex((row) => row.note);
		expect(rows[noted - 1].code).toBe(marked[0].text);
		expect(rows[noted]).toEqual({ note: marked[0].note!.message, tone: 'warn' });
	});

	it('config reference audit: findings of the simple configuration, word for word', () => {
		expect(example('/tools/config-references/').get('example')).toBe('simple');
		const result = audit({ text: SIMPLE_AUDIT, platform: 'auto' });
		if (result.kind !== 'audited') throw new Error(result.message);
		const rows = sample('/tools/config-references/').rows;
		expect(rows.length % 2).toBe(0);
		for (let i = 0; i < rows.length; i += 2) {
			const finding = result.audit.findings.find((f) => f.text === rows[i].code);
			expect(finding, rows[i].code).toBeDefined();
			expect(finding!.message.startsWith(rows[i + 1].note!), finding!.message).toBe(true);
			expect(rows[i + 1].tone).toBe(finding!.level === 'bad' ? 'bad' : 'warn');
		}
	});

	it('route policy simulator: what the simple route-map does with each route', () => {
		expect(example('/tools/route-policy/').get('example')).toBe('simple');
		const expected: SampleRow[] = [];
		for (const row of sample('/tools/route-policy/').rows.filter((r) => r.input)) {
			const input = parseRouteLine(row.code!);
			if (typeof input === 'string') throw new Error(input);
			const result = policy({ text: SIMPLE_POLICY, platform: 'auto', map: 'FROM-CUSTOMER', routes: [input] });
			if (result.kind !== 'evaluated') throw new Error(result.message);
			const e = result.results[0];
			if (typeof e === 'string') throw new Error(e);
			// The route, the page's verdict sentence, and the set lines its trace shows as applied.
			expected.push(row, { note: e.reason, tone: e.permitted ? 'ok' : 'bad' });
			for (const t of e.trace) if (t.status === 'matched') for (const set of t.sets) expected.push({ code: set.text });
		}
		expect(sample('/tools/route-policy/').rows).toEqual(expected);
	});

	it('ACL analyzer: the findings in the complex access list, word for word', () => {
		expect(example('/tools/acl-analyzer/').get('example')).toBe('complex');
		const acl = parseConfig(SAMPLE_CONFIG).lists[0] as Acl;
		const findings = analyzeAcl(acl);
		const config = SAMPLE_CONFIG.split('\n').map((line) => line.trim());
		// The badge colors on the analyzer's page.
		const TONES: Record<string, string> = { shadowed: 'bad', redundant: 'warn', unneeded: 'warn' };
		const rows = sample('/tools/acl-analyzer/').rows;
		const said: [string, string][] = [];
		rows.forEach((row, i) => {
			if (!row.code) return;
			expect(config, row.code).toContain(row.code);
			const index = acl.entries.findIndex((e) => e.seq === Number(row.code!.split(' ')[0]));
			const message = explain(acl, acl.entries[index], findings[index]);
			const next = rows[i + 1];
			// A line the sample says nothing about has no finding; one it does, the finding's word and
			// the page's sentence, so the two notes differ by more than their color.
			if (!next || next.code !== undefined) expect(message, row.code).toBe('');
			else {
				const status = findings[index].status;
				expect(next, row.code).toEqual({ note: `${FINDING_WORD[status]}. ${message}`, ...(TONES[status] && { tone: TONES[status] }) });
				said.push([findings[index].status, row.code.split(' ')[0]]);
			}
		});
		expect(said).toEqual([
			['redundant', '132'],
			['unknown', '133'],
		]);
	});

	it('automation playground: the rendered BGP example', () => {
		const picked = EXAMPLES.find((x) => x.id === example('/tools/automation-playground/').get('example'))!;
		const result = render({ template: picked.template, variables: picked.variables, deviceKey: picked.deviceKey });
		if (!result.ok) throw new Error(result.error.message);
		const rows = sample('/tools/automation-playground/').rows;
		expect(rows.find((row) => row.note)!.note).toBe(result.outputs.map((o) => o.name).join(', '));
		for (const row of rows.filter((r) => r.code)) {
			if (row.input) expect(picked.template, row.code).toContain(row.code);
			else for (const output of result.outputs) expect(output.text.split('\n'), row.code).toContain(row.code);
		}
		// The example the home page names: the variables hold two /25s, and the output one /24 in their place.
		expect(picked.variables).toContain('198.51.100.0/25');
		expect(picked.variables).toContain('198.51.100.128/25');
	});

	it('packet capture builder: the simple example on IOS-XE and tcpdump, line for line', () => {
		const picked = CAPTURE_EXAMPLES.find((x) => x.id === example('/tools/capture/').get('example'))!;
		const result = buildCapture(picked.settings);
		expect(result.errors).toEqual([]);
		// Each platform's name, as on its tab, then lines it prints, in the order it prints them.
		const rows = sample('/tools/capture/').rows;
		let lines: string[] = [];
		let at = -1;
		for (const row of rows) {
			if (row.note !== undefined) {
				const platform = result.platforms.find((p) => p.platform === row.note);
				expect(platform, row.note).toBeDefined();
				lines = platform!.blocks.flatMap((b) => b.text.split('\n'));
				at = -1;
				continue;
			}
			const next = lines.indexOf(row.code!, at + 1);
			expect(next, row.code).toBeGreaterThan(at);
			at = next;
		}
	});

	it('BGP best-path explainer: the simple output, its best path and why others lost', () => {
		const picked = BEST_PATH_SAMPLES.find((x) => x.id === example('/tools/bgp-best-path/').get('example'))!;
		const parsed = parseBgpOutput(picked.config);
		const config = settingsFromConfig(picked.bgp, parsed.platform);
		const view = bestPath(parsed, { ...defaultSettings(parsed.platform), ...config.settings }, config.notes);
		const rows = sample('/tools/bgp-best-path/').rows;
		// The input lines are the best path's lines of the output, in order.
		const output = picked.config.split('\n').map((line) => line.trim());
		let at = -1;
		for (const row of rows.filter((r) => r.input)) {
			const next = output.indexOf(row.code!, at + 1);
			expect(next, row.code).toBeGreaterThan(at);
			at = next;
		}
		expect(output[at]).toMatch(/, best$/);
		// Then the page's headline, and some of its sentences, word for word.
		const notes = rows.filter((r) => r.note);
		expect(notes[0]).toEqual({ note: view.headline.text, tone: 'ok' });
		for (const row of notes.slice(1)) {
			expect(view.sentences, row.note).toContain(row.note);
			expect(row.tone).toBeUndefined();
		}
	});

	it('packet decoder: the VXLAN example layers, then sentences its Explain view says of them', () => {
		const picked = PACKET_EXAMPLES.find((x) => x.id === example('/tools/packet/').get('example'))!;
		const packet = decodePacket(picked.packets[0]);
		const [path, ...notes] = sample('/tools/packet/').rows;
		// The layers, as the page writes them above the first packet's fields.
		expect(path).toEqual({ code: packet.path.join(' \u203a ') });
		// Then whole sentences from the start of its Explain sentences, in their order: the sample
		// may stop a sentence group early, never cut a sentence or join two.
		const said = packetExplain(packet).links.map((link) => link.text);
		let at = -1;
		for (const row of notes) {
			expect(row.tone, row.note).toBeUndefined();
			const next = said.findIndex((text, i) => i > at && (text === row.note || text.startsWith(`${row.note} `)));
			expect(next, row.note).toBeGreaterThan(at);
			expect(row.note, row.note).toMatch(/\.$/);
			at = next;
		}
	});
});
