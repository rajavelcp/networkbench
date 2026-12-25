// The commands of the config remediation tool, as lines to paste or as an Ansible playbook, with
// those that undo the change.

import { type AnsibleOptions, DEFAULT_OPTIONS, toYaml } from '../../lib/config/remediate-ansible';
import type { Remediation, ScriptLine } from '../../lib/config/remediate';
import { checkbox, chipSwitch, copyButton, download, make, makeButton, scrollRegion } from '../../lib/dom';

interface Result {
	fix: Remediation;
	lines: ScriptLine[];
	undo: Remediation;
	undoLines: ScriptLine[];
}

// The commands, with each marked line's note under it. Each command has a number; a long
// command that wraps on a narrow screen continues without one, indented under its own text,
// so a wrapped command can never read as two. Copy takes the text, not the screen.
function script(lines: ScriptLine[]) {
	return make(
		'div',
		'script',
		...lines.flatMap(({ text, note }, i) => {
			const words = text.trimStart();
			const line = make('span', 'script-text', words);
			line.style.paddingLeft = `${text.length - words.length + 2}ch`;
			// Not "check", which tools.css has for a checkbox's label.
			const level = note?.level === 'warning' ? 'warning' : 'to-check';
			const row = make('div', note ? `script-line ${level}` : 'script-line', make('span', 'script-number', String(i + 1)), line);
			if (!note) return [row];
			const badge = note.level === 'warning' ? make('span', 'badge bad', 'warning') : make('span', 'badge warn', 'check');
			return [row, make('div', `script-note ${level}`, badge, ' ', note.message)];
		}),
	);
}
const plainScript = (text: string) => script(text.split('\n').map((line) => ({ text: line })));

const headRow = (words: string, ...actions: Node[]) => make('div', 'head-row', make('span', 'muted', words), ...actions);
// Folded, so its title says when there is a warning inside.
const undoFold = (title: string, { undo, undoLines }: Result, actions: Node, ...body: Node[]) => {
	const warned = undo.warnings.length > 0 || undoLines.some((l) => l.note?.level === 'warning');
	return make('details', 'block undo', make('summary', '', warned ? `${title} (with warnings)` : title), headRow('From the intended configuration back to the running one', actions), ...body);
};

const commandsView = (result: Result): Node[] => {
	const { fix, lines, undo, undoLines } = result;
	const warnings = undo.warnings.map((w) => make('p', 'note warn', w));
	return [
		headRow('Paste in configuration mode', copyButton(() => fix.text)),
		script(lines),
		undoFold('Commands to undo the change', result, copyButton(() => undo.text), ...(warnings.length ? [make('div', 'notes', ...warnings)] : []), script(undoLines)),
	];
};

// A playbook shown with numbered lines, as the commands are, so a long line that wraps on a phone
// is not cut off or read as two. Copy and Download take the text itself.
function playbook(name: string, fileName: string, render: () => string) {
	let text = '';
	const shown = make('div', 'yaml');
	const getText = () => text;
	return {
		shown,
		actions: make('span', 'file-actions', copyButton(getText), makeButton('btn-quiet', 'Download', () => download(fileName, text, 'text/yaml'))),
		refresh() {
			text = render();
			shown.replaceChildren(scrollRegion(plainScript(text.replace(/\n$/, '')), name));
		},
	};
}

function ansibleView(result: Result, options: AnsibleOptions): Node[] {
	const { fix, undo } = result;
	const apply = playbook('Playbook', 'remediation.yml', () => toYaml(fix, options, 'Apply the remediation'));
	const back = playbook('Playbook to undo the change', 'undo.yml', () => toYaml(undo, options, 'Undo the remediation'));
	const hosts = make('input', 'mono-input');
	hosts.value = options.hosts;
	hosts.placeholder = 'CHANGE_ME';
	hosts.autocomplete = 'off';
	hosts.spellcheck = false;
	const refresh = () => {
		apply.refresh();
		back.refresh();
		hosts.disabled = options.tasksOnly;
	};
	hosts.addEventListener('input', () => {
		options.hosts = hosts.value;
		refresh();
	});
	const option = (words: string, key: 'tasksOnly' | 'backup' | 'save') => {
		const { box, label } = checkbox(words);
		box.checked = options[key];
		box.addEventListener('change', () => {
			options[key] = box.checked;
			refresh();
		});
		return label;
	};
	refresh();
	return [
		make(
			'div',
			'fields ansible-options',
			make('label', 'field', make('span', '', 'Hosts'), hosts),
			option('Tasks only, to include in a role', 'tasksOnly'),
			option('Back up first', 'backup'),
			option('Save at the end', 'save'),
		),
		headRow(`${fix.platform === 'nxos' ? 'cisco.nxos.nxos_config' : 'cisco.ios.ios_config'}, match: none`, apply.actions),
		apply.shown,
		undoFold('Playbook to undo the change', result, back.actions, back.shown),
	];
}

// Returns what draws the section for a result. The view and the options are kept while the
// configurations change, so they do not jump back.
export function commandsPanel() {
	let view: 'commands' | 'ansible' = 'commands';
	const options: AnsibleOptions = { ...DEFAULT_OPTIONS };
	return (result: Result) => {
		const body = make('div');
		const views = chipSwitch<typeof view>(
			[['commands', 'Commands'], ['ansible', 'Ansible']],
			view,
			(chosen) => {
				view = chosen;
				render();
			},
			{ name: 'Show as', className: 'chips view-switch' },
		);
		const render = () => {
			views.press(view);
			body.replaceChildren(...(view === 'commands' ? commandsView(result) : ansibleView(result, options)));
		};
		render();
		return make('section', 'block', make('div', 'head-row', make('h2', '', 'Commands'), views.row), body);
	};
}
