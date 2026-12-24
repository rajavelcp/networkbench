// The result of the link config checker: what needs a look, then every setting that was compared.

import { copyButton, make, stat, tableFrame } from '../../lib/dom';
import { listed, numbered } from '../../lib/format';
import type { Comparison, Unread } from '../../lib/link/compare';
import type { Cell, Result, Section } from '../../lib/link/result';
import { NO_MISMATCH, RESULT_LABELS, count, problems, problemsText } from '../../lib/link/words';

const BADGES: Record<Result, string> = { fault: 'bad', warning: 'warn', unknown: '', same: 'ok' };
const badge = (result: Result) => make('span', `badge ${BADGES[result]}`.trim(), RESULT_LABELS[result]);

const value = (c: Cell) => [make('code', '', c.text), c.line !== undefined && make('span', 'at', ` line ${c.line}`)];

export function summary(sections: Section[]) {
	return make(
		'div',
		'stats',
		stat('Settings compared', String(count(sections))),
		stat('Mismatches', String(count(sections, 'fault'))),
		stat('To check', String(count(sections, 'warning'))),
		stat('Cannot tell', String(count(sections, 'unknown'))),
	);
}

export function problemsSection(sections: Section[], a: string, b: string) {
	const found = problems(sections);
	const head = make('div', 'head-row', make('h2', '', 'What needs a look'), found.length ? copyButton(() => problemsText(sections, a, b), 'Copy findings') : '');
	if (!found.length) return make('section', 'block', head, make('p', 'note ok', NO_MISMATCH));
	const side = (name: string, c: Cell) => c.text && [make('dt', '', name), make('dd', '', ...value(c))];
	return make(
		'section',
		'block',
		head,
		make(
			'ol',
			'found',
			...found.map(({ section, row }) =>
				make(
					'li',
					'',
					make('h3', '', badge(row.result), ` ${section}: ${row.setting}`),
					make('dl', 'ends', ...[side(a, row.a), side(b, row.b)].flatMap((s) => s || [])),
					make('p', '', row.message),
				),
			),
		),
	);
}

function cellOf(label: string, className: string, ...content: (string | Node | false)[]) {
	const td = make('td', className, make('span', '', ...content));
	td.dataset.label = label;
	return td;
}

export function comparedSection(sections: Section[], a: string, b: string) {
	const rows = sections.flatMap((s) => {
		const title = make('th', 'part', s.title);
		title.colSpan = 4;
		title.scope = 'colgroup';
		return [
			make('tr', 'part-row', title),
			...s.rows.map((r) => {
				// What is already said above is not said twice; a note on a setting that fits is.
				const note = r.result === 'same' && r.message;
				return make('tr', '', cellOf('Setting', 'setting', r.setting), cellOf(a, 'value', ...value(r.a)), cellOf(b, 'value', ...value(r.b)), cellOf('Result', 'outcome', badge(r.result), note && make('span', 'why', note)));
			}),
		];
	});
	return make('section', 'block', make('h2', '', 'Everything compared'), tableFrame('stack compared', ['Setting', a, b, 'Result'], rows));
}

export function restSection({ unread, absent }: Comparison, a: string, b: string) {
	const lines = (name: string, items: Unread[]) =>
		items.length ? [make('h3', '', name), make('ul', 'unread', ...items.map((u) => make('li', '', make('code', '', u.text), make('span', 'at', ` ${numbered('line', [u.line])}`))))] : [];
	const all = [...lines(a, unread.a), ...lines(b, unread.b)];
	if (!all.length && !absent.length) return '';
	return make(
		'section',
		'block',
		make('h2', '', 'Not compared'),
		absent.length ? make('p', '', `Neither paste has ${absent.length > 1 ? `${listed(absent.slice(0, -1)).replace(/ and /, ', ')} or ${absent.at(-1)}` : absent[0]}.`) : '',
		all.length ? make('p', '', 'These lines are on the interfaces above, and this tool does not compare them:') : '',
		...all,
	);
}
