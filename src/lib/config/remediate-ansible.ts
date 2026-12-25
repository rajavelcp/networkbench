// The remediation as Ansible tasks for cisco.ios.ios_config and cisco.nxos.nxos_config, as their
// documentation describes them:
//
// - Each block of commands is one task: `parents` names the section lines, in order, and `lines`
//   the commands, so Ansible enters each section itself.
// - `match: none` sends every line without comparing it with the running configuration. With the
//   default `match: line`, a second run would send "no 20" again (it is never in the running
//   configuration) and skip "20 permit ..." (it now is), losing the entry.
// - Banners go to ios_banner or nxos_banner, since `lines` cannot carry their text.
// - The backup is a task of its own before any change, as the nxos_config documentation shows; the
//   save is one of its own after them all, with `save_when: modified`, since a task without lines
//   never counts as changed.
//
// Every value is written by js-yaml with the YAML 1.1 schema, as Ansible reads YAML 1.1: "no",
// "on", ": " and leading "#" or "!" come out quoted. Notes go in as YAML comments above their line.
import { YAML11_SCHEMA, dump } from 'js-yaml';
import { plural } from '../format';
import type { Platform } from './references';
import { type Block, type NoteLevel, type Remediation, opensMode } from './remediate';

export interface AnsibleOptions {
	// The play's hosts; a placeholder when empty.
	hosts: string;
	// Only the tasks, to include in a role, or a whole playbook.
	tasksOnly: boolean;
	backup: boolean;
	save: boolean;
}

export const DEFAULT_OPTIONS: AnsibleOptions = { hosts: '', tasksOnly: false, backup: true, save: false };

interface Note {
	level: NoteLevel;
	message: string;
}

export interface AnsibleTask {
	name: string;
	module: string;
	parents: string[];
	lines: { text: string; note?: Note }[];
	banner?: { banner: string; text?: string; state: 'present' | 'absent'; delimiter?: string };
	// Why a banner cannot be done by the module (empty lines in its text).
	problem?: string;
}

const MODULES: Record<Platform, { config: string; banner: string; banners: string[] }> = {
	ios: { config: 'cisco.ios.ios_config', banner: 'cisco.ios.ios_banner', banners: ['login', 'motd', 'exec', 'incoming', 'slip-ppp'] },
	nxos: { config: 'cisco.nxos.nxos_config', banner: 'cisco.nxos.nxos_banner', banners: ['exec', 'motd'] },
};

// "banner motd ^C\ntext\n^C" as the banner's kind and text.
function readBanner(text: string): { kind: string; body: string } | null {
	const m = /^banner (\S+) (\^C|.)/i.exec(text);
	if (!m) return null;
	const delimiter = m[2];
	const rest = text.slice(m[0].length);
	const end = rest.lastIndexOf(delimiter);
	const body = (end >= 0 ? rest.slice(0, end) : rest).replace(/^\n/, '').replace(/\n$/, '');
	return { kind: m[1].toLowerCase(), body };
}

export function ansibleTasks(remediation: Remediation): AnsibleTask[] {
	const mod = MODULES[remediation.platform];
	const tasks: AnsibleTask[] = [];
	const configTask = (b: Block): AnsibleTask => ({
		name: b.context.length ? `${b.context.join(' > ')}` : 'Global configuration',
		module: mod.config,
		parents: b.context,
		lines: [],
	});

	// A section line followed at once by the section's contents is left out: `parents` creates it.
	const blocks = remediation.blocks.map((b) => ({ context: b.context, lines: [...b.lines] }));
	blocks.forEach((b, i) => {
		const next = blocks[i + 1];
		const last = b.lines.at(-1);
		if (next && last && !last.note && next.context.length === b.context.length + 1 && next.context.at(-1) === last.text && b.context.every((c, k) => next.context[k] === c)) b.lines.pop();
	});

	for (const b of blocks) {
		let current: AnsibleTask | null = null;
		for (const l of b.lines) {
			const banner = !b.context.length && /^(no )?banner\s/i.test(l.text);
			if (banner) {
				current = null;
				const removing = /^no /i.test(l.text);
				const parsed = removing ? { kind: l.text.split(/\s+/)[2]?.toLowerCase() ?? '', body: '' } : readBanner(l.text);
				const kind = parsed?.kind ?? '';
				const task: AnsibleTask = { name: `Banner ${kind}`, module: mod.banner, parents: [], lines: [], banner: { banner: kind, state: removing ? 'absent' : 'present' } };
				if (!mod.banners.includes(kind)) task.problem = `${mod.banner} does not take the "${kind}" banner; configure it by hand.`;
				else if (!removing && parsed) {
					if (/\n\s*\n/.test(parsed.body)) task.problem = `${mod.banner} does not accept a banner with empty lines; configure it by hand.`;
					task.banner!.text = parsed.body;
					// The module's default delimiter is @; pick another if the text has one.
					if (parsed.body.includes('@')) task.banner!.delimiter = ['^', '%', '~', '|'].find((d) => !parsed.body.includes(d)) ?? '@';
				}
				tasks.push(task);
				continue;
			}
			// Consecutive top-level blocks share one task; a section's lines get their own.
			const last = tasks.at(-1);
			// A line that opens a section leaves the device in it, so what follows is a task of its own.
			if (current && opensMode(b.context, current.lines.at(-1)?.text ?? '')) current = null;
			if (!current) {
				current = last && !last.banner && !b.context.length && !last.parents.length ? last : configTask(b);
				if (current !== last) tasks.push(current);
			}
			current.lines.push({ text: l.text, note: l.note });
		}
	}
	for (const t of tasks) if (!t.banner) t.name = `${t.name}: ${plural(t.lines.length, 'line')}`;
	return tasks;
}

// --- YAML

// A value as YAML 1.1 text, indented for its place: plain where that is safe, quoted otherwise,
// and a literal block for text over several lines.
function scalar(value: string, indent: string): string {
	const out = dump(value, { schema: YAML11_SCHEMA, lineWidth: -1 }).replace(/\n$/, '');
	return out.split('\n').join(`\n${indent}`);
}

const comment = (note: Note) => `# ${note.level === 'check' ? 'Check' : 'Warning'}: ${note.message.replace(/\s*\n\s*/g, ' ')}`;

export function toYaml(remediation: Remediation, options: AnsibleOptions, title: string): string {
	const tasks = ansibleTasks(remediation);
	const out: string[] = [];
	const base = options.tasksOnly ? '' : '    ';
	if (!options.tasksOnly) {
		out.push('---', `- name: ${scalar(title, '  ')}`, `  hosts: ${scalar(options.hosts.trim() || 'CHANGE_ME', '  ')}`, '  gather_facts: false', '  tasks:');
	}
	for (const w of remediation.warnings) out.push(`${base}# Warning: ${w}`);
	if (remediation.checks) out.push(`${base}# ${remediation.checks === 1 ? '1 line is' : `${remediation.checks} lines are`} marked "Check": no rule covers ${remediation.checks === 1 ? 'it' : 'them'}. Read ${remediation.checks === 1 ? 'it' : 'them'} before running this.`);
	out.push(`${base}# Made for the running configuration it was compared with. Make it again before running it on one that has changed.`);

	const mod = MODULES[remediation.platform].config;
	if (options.backup) {
		out.push(`${base}- name: Back up the running configuration`, `${base}  ${mod}:`, `${base}    backup: true`);
	}
	tasks.forEach((t) => {
		const pad = `${base}  `;
		const inner = `${pad}  `;
		if (t.problem) out.push(`${base}# Warning: ${t.problem}`);
		out.push(`${base}- name: ${scalar(t.name, pad)}`, `${pad}${t.module}:`);
		if (t.banner) {
			out.push(`${inner}banner: ${scalar(t.banner.banner, inner)}`);
			if (t.banner.text !== undefined) out.push(`${inner}text: ${scalar(t.banner.text, inner)}`);
			if (t.banner.delimiter) out.push(`${inner}multiline_delimiter: ${scalar(t.banner.delimiter, inner)}`);
			out.push(`${inner}state: ${t.banner.state}`);
			return;
		}
		if (t.parents.length) {
			out.push(`${inner}parents:`);
			for (const p of t.parents) out.push(`${inner}  - ${scalar(p, `${inner}    `)}`);
		}
		out.push(`${inner}lines:`);
		for (const l of t.lines) {
			if (l.note) out.push(`${inner}  ${comment(l.note)}`);
			out.push(`${inner}  - ${scalar(l.text, `${inner}    `)}`);
		}
		out.push(`${inner}match: none`);
	});
	if (options.save) {
		out.push(
			`${base}# Saves when the running configuration differs from the startup one, including changes not saved before.`,
			`${base}- name: Save the configuration`,
			`${base}  ${mod}:`,
			`${base}    save_when: modified`,
		);
	}
	return `${out.join('\n')}\n`;
}
