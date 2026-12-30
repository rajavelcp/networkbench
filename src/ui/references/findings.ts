// The findings of the config reference audit, a row for each line, with chips to show one kind.

import type { Audit, AuditFinding, FindingKind } from '../../lib/config/references';
import { NO_FINDINGS, TYPE_LABELS, findingsText } from '../../lib/config/words';
import { copyButton, filterChips, make, showOnly, tableFrame } from '../../lib/dom';
import { curly } from '../../lib/quotes';

const LEVEL_CLASS = { bad: 'bad', warning: 'warn', note: '' };

function findingRow(f: AuditFinding, line: string) {
	const row = make(
		'tr',
		f.level,
		make('td', 'num', String(f.line)),
		make('td', 'mono', line),
		make('td', 'what', make('span', `badge ${LEVEL_CLASS[f.level]}`, TYPE_LABELS[f.type]), f.level !== 'note' && make('span', 'level', f.level === 'bad' ? ' Fault. ' : ' Warning. '), f.level === 'note' && ' ', curly(f.message)),
	);
	row.dataset.filter = f.type;
	return row;
}

// `text`: the configuration, whose lines are shown as written.
export function findingsSection(a: Audit, text: string) {
	const section = make('section', 'block', make('div', 'head-row', make('h2', '', 'Findings'), copyButton(() => findingsText(a, text), 'Copy findings')));
	if (!a.findings.length) {
		section.append(make('p', 'note ok', NO_FINDINGS));
		return section;
	}
	const lines = text.split(/\r?\n/);
	const rows = a.findings.map((f) => findingRow(f, lines[f.line - 1]?.trim() ?? f.text));
	const kinds = (Object.keys(TYPE_LABELS) as FindingKind[])
		.map((kind): [string, string, number] => [kind, TYPE_LABELS[kind], a.findings.filter((f) => f.type === kind).length])
		.filter(([, , count]) => count);
	if (kinds.length > 1) section.append(filterChips('Show findings', kinds, '', (value) => showOnly(rows, value)));
	section.append(tableFrame('findings', [make('th', 'num', 'Line'), 'Line in the configuration', 'Finding'], rows));
	return section;
}
