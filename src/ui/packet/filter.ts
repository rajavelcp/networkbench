// The display filter's box: what is typed, read back in plain words or with the reason it cannot
// be read.

import { debounce } from '../../lib/debounce';
import { $, make } from '../../lib/dom';
import { type Node as FilterNode, describeFilter, parseFilter } from '../../lib/packet-filter';
import { filterFlows, flowWords } from '../../lib/packet-handoff';

// Past this many characters, a reading that can be said as flows is.
const LONG_READING = 160;

// `onChange` gets each new filter, or null once the box is empty.
export function filterBox(onChange: (filter: FilterNode | null) => void) {
	const input = $<HTMLInputElement>('#filter');
	const reading = $('#filter-reading');
	const notes = $('#filter-notes');
	const flowList = $('#filter-flows');
	const words = $('#filter-words');
	// The last filter that could be read.
	let filter: FilterNode | null = null;

	// The reading under the box, or why the filter cannot be read.
	function read() {
		const text = input.value;
		notes.replaceChildren();
		flowList.replaceChildren();
		notes.hidden = flowList.hidden = words.hidden = true;
		if (!text.trim()) {
			input.removeAttribute('aria-invalid');
			reading.className = 'hint';
			reading.textContent = '';
			return;
		}
		const parsed = parseFilter(text);
		if (!parsed.ok) {
			input.setAttribute('aria-invalid', 'true');
			reading.className = 'hint error';
			const part = text.slice(parsed.start, parsed.end).trim();
			const kept = filter ? ' The list still shows the last filter that could be read.' : '';
			reading.textContent = `${parsed.error}${part && !parsed.error.includes(`“${part}”`) ? ` (at “${part}”)` : ''}${kept}`;
			return;
		}
		input.removeAttribute('aria-invalid');
		const said = describeFilter(parsed.filter);
		reading.className = 'hint reading';
		reading.textContent = said.text;
		// A long reading of a filter that is exactly some capture flows leads with the flows; the
		// reading itself, exact in tunnels and ICMP errors too, stays in the fold.
		const flows = said.text.length > LONG_READING ? filterFlows(parsed.filter) : null;
		if (flows?.ok) {
			reading.textContent = `Shows each packet in ${flows.flows.length === 1 ? 'this flow' : 'these flows'}:`;
			flowList.append(...flows.flows.map((flow) => make('li', '', flowWords(flow))));
			flowList.hidden = false;
			words.querySelector('p')!.textContent = said.text;
			words.hidden = false;
		}
		if (said.notes.length) {
			notes.append(...said.notes.map((note) => make('li', '', note)));
			notes.hidden = false;
		}
	}

	const apply = debounce(() => onChange(filter), 150);
	// While a filter is being typed it is often unreadable: say so only after a pause, and
	// keep the last one that could be read until then.
	const readLater = debounce(read, 700);
	input.addEventListener('input', () => {
		apply.cancel();
		readLater.cancel();
		const empty = !input.value.trim();
		const parsed = empty ? null : parseFilter(input.value);
		if (parsed && !parsed.ok) {
			readLater();
			return;
		}
		filter = parsed && parsed.filter;
		read();
		if (empty) onChange(null);
		else apply();
	});
	input.addEventListener('keydown', (event) => {
		if (event.key === 'Escape' && input.value) {
			event.preventDefault();
			input.value = '';
			input.dispatchEvent(new Event('input'));
		}
	});

	return {
		get filter() {
			return filter;
		},
		// Fills the box from a link. False, and the box as it was, for text that cannot be read.
		set(text: string): boolean {
			const parsed = parseFilter(text);
			if (!parsed.ok) return false;
			input.value = text;
			filter = parsed.filter;
			read();
			return true;
		},
	};
}
