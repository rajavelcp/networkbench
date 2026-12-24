// Draws the comparison of show output: a table of changes for each table that was read.
import { make, table } from '../../lib/dom';
import { pluralCount } from '../../lib/format';
import { CHANGE_WORD, type Change, type ShowResult, tableSummary } from '../../lib/show/compare';
import type { Field } from '../../lib/show/parse';

const fields = (list: Field[], none: string): Node =>
	list.length
		? make('span', 'show-fields', ...list.map(([label, value]) => make('span', '', make('span', 'faint', `${label} `), value || 'none')))
		: make('span', 'faint', none);

const row = ({ type, name, before, after }: Change) => [
	[CHANGE_WORD[type], `change ${type}`] as [string, string],
	[name, 'mono'] as [string, string],
	[fields(before, type === 'added' ? 'Not there' : 'No value'), 'mono'] as [Node, string],
	[fields(after, type === 'lost' ? 'Not there' : 'No value'), 'mono'] as [Node, string],
];

// `limit` is the most rows drawn in all; the copied text has every one.
export function showTables(result: ShowResult, limit: number): Node[] {
	let left = limit;
	const sections = result.tables.map((each) => {
		const drawn = each.changes.slice(0, left);
		left -= drawn.length;
		const cut = each.changes.length - drawn.length;
		return make(
			'section',
			'breakout show-table',
			make('h2', '', each.title),
			make('p', 'show-count', `${tableSummary(each)}.`),
			drawn.length > 0 && table(['Change', 'Name', 'Before', 'After'], drawn.map(row), [], { stack: true }),
			cut > 0 && make('p', 'note warn', `${pluralCount(cut, 'more change')} not drawn. Copy the result to get all of it.`),
			...each.notes.map((note) => make('p', 'note', note)),
		);
	});
	return [...sections, ...result.notes.map((note) => make('p', 'note warn', note))];
}
