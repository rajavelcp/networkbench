// Every object of the config reference audit, with a filter by name and kind.

import { type Audit, type ConfigObject, KIND_NAMES, REPORT_UNUSED } from '../../lib/config/references';
import { make } from '../../lib/dom';
import { capital, plural } from '../../lib/format';

// The plural of a kind's name: "prefix-lists", "key chains".
const pluralOf = (name: string) => (name.endsWith('s') ? `${name}es` : `${name}s`);

// Every object, with its definition and the lines that use it.
export function objectsSection(a: Audit) {
	const kinds = [...new Set(a.objects.map((o) => o.kind))];
	const search = make('input', 'mono-input');
	search.type = 'search';
	search.placeholder = 'Filter by name';
	search.setAttribute('aria-label', 'Filter objects by name');
	const kindSelect = make('select');
	kindSelect.setAttribute('aria-label', 'Kind of object');
	const option = (value: string, text: string) => Object.assign(make('option', '', text), { value });
	kindSelect.append(option('', 'All kinds'), ...kinds.map((k) => option(k, `${capital(pluralOf(KIND_NAMES[k]))} (${a.objects.filter((o) => o.kind === k).length})`)));

	const items = a.objects.map(objectItem);
	const empty = make('p', 'muted', 'No object matches.');
	empty.hidden = true;
	const filter = () => {
		const q = search.value.trim().toLowerCase();
		let shown = 0;
		items.forEach((item, i) => {
			const o = a.objects[i];
			item.hidden = (!!kindSelect.value && o.kind !== kindSelect.value) || (!!q && !(o.display ?? o.name).toLowerCase().includes(q) && !o.name.includes(q));
			if (!item.hidden) shown++;
		});
		empty.hidden = shown > 0;
	};
	search.addEventListener('input', filter);
	kindSelect.addEventListener('change', filter);
	return make('section', 'block', make('h2', '', 'Objects and where they are used'), make('div', 'fields object-filters', search, kindSelect), make('div', 'objects', ...items), empty);
}

function objectItem(o: ConfigObject) {
	const usedBy = o.uses.length ? plural(o.uses.length, 'use') : REPORT_UNUSED.has(o.kind) ? 'not used' : 'no lines refer to it';
	return make(
		'details',
		'object',
		make('summary', '', make('span', 'badge', KIND_NAMES[o.kind]), ' ', make('code', '', o.display ?? o.name), make('span', 'muted', ` line ${o.line}, ${usedBy}`)),
		make(
			'ul',
			'',
			make('li', '', make('span', 'muted', `Line ${o.line}, defined: `), make('code', '', o.text)),
			...o.uses.map((u) => make('li', '', make('span', 'muted', `Line ${u.line}: `), make('code', '', u.text))),
		),
	);
}
