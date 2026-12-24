// The box that adds a zone: a list of the zones and cities that match what is typed, chosen with
// the arrow keys and Enter or with the pointer.

import { $, make } from '../../lib/dom';
import { type ZoneEntry, formatOffset, offsetAt, searchZones, zoneIndex } from '../../lib/time';
import { withOffset } from '../../lib/time-plan';

// `timeIn`: the time in a zone at the moment being shown. `onChoose` gets the zone to add.
export function zoneSearch({ at, timeIn, onChoose }: { at: () => Date; timeIn: (zone: string) => string; onChoose: (entry: ZoneEntry) => void }) {
	const input = $<HTMLInputElement>('#add');
	const list = $('#matches');
	const noMatch = $('#nomatch');
	let found: ZoneEntry[] = [];
	let active = 0;

	// Every zone the browser knows, plus large cities that share a zone. Built the first time
	// the box is used.
	let index: ZoneEntry[] | null = null;
	const zones = () => (index ??= zoneIndex((Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone') ?? []));

	function mark() {
		[...list.children].forEach((item, i) => {
			item.classList.toggle('active', i === active);
			item.setAttribute('aria-selected', String(i === active));
		});
		input.setAttribute('aria-activedescendant', `match-${active}`);
		list.children[active]?.scrollIntoView({ block: 'nearest' });
	}

	function close() {
		list.hidden = true;
		noMatch.hidden = true;
		input.setAttribute('aria-expanded', 'false');
		input.removeAttribute('aria-activedescendant');
	}

	// Each match shows its zone's full name and the time there at the moment being shown.
	function option(entry: ZoneEntry, i: number) {
		const item = make(
			'li',
			'',
			make('span', 'who', make('b', '', entry.name), make('small', '', withOffset(entry.long ?? '', formatOffset(offsetAt(at(), entry.zone))))),
			make('span', 'when', timeIn(entry.zone)),
		);
		item.id = `match-${i}`;
		item.setAttribute('role', 'option');
		item.dataset.index = String(i);
		return item;
	}

	function show() {
		close();
		const typed = input.value.trim();
		if (!typed) return;
		found = searchZones(zones(), typed);
		active = 0;
		if (!found.length) {
			// A plain status under the box says so: not an option in the list, which would look like
			// one to choose.
			noMatch.replaceChildren(
				make('b', '', `No match for “${typed}”`),
				make('small', '', 'Only time zones and larger cities are listed. Try a nearby large city, a zone name such as Indiana, or an abbreviation such as EST.'),
			);
			noMatch.hidden = false;
			return;
		}
		list.replaceChildren(...found.map(option));
		list.hidden = false;
		input.setAttribute('aria-expanded', 'true');
		mark();
	}

	function choose(entry: ZoneEntry) {
		input.value = '';
		close();
		onChoose(entry);
	}

	input.addEventListener('input', show);
	input.addEventListener('focus', show);
	input.addEventListener('blur', close);
	input.addEventListener('keydown', (event) => {
		if (event.key === 'Escape') return close();
		if (list.hidden || !found.length) return;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			active = (active + (event.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length;
			mark();
		} else if (event.key === 'Enter') {
			event.preventDefault();
			choose(found[active]);
		}
	});
	// mousedown, not click, so the choice is made before the box loses focus and the list closes.
	list.addEventListener('mousedown', (event) => {
		event.preventDefault();
		const item = (event.target as HTMLElement).closest<HTMLElement>('li[data-index]');
		if (item) choose(found[Number(item.dataset.index)]);
	});
}
