// The settings of a form and the address bar, for the calculators: a link carries each setting that
// is not at its default, and nothing for the rest.

type Field = HTMLInputElement | HTMLSelectElement;

const isCheckbox = (el: Field): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === 'checkbox';

// `fields`: the form's named inputs, as they are when the page opens. `off`: what a cleared
// checkbox is written as, for a form where some are ticked by default. `trim`: leave out the
// spaces around typed text.
export function formState(fields: Iterable<Field>, { off = '', trim = false } = {}) {
	const byName = new Map([...fields].map((el) => [el.name, el]));
	const read = (el: Field) => (isCheckbox(el) ? (el.checked ? '1' : off) : trim ? el.value.trim() : el.value);
	const get = (name: string) => read(byName.get(name)!);
	const set = (name: string, value: string) => {
		const el = byName.get(name)!;
		if (isCheckbox(el)) el.checked = value === '1';
		else el.value = value;
	};
	const map = (value: (name: string) => string) => Object.fromEntries([...byName.keys()].map((name) => [name, value(name)]));
	const defaults = map(get);
	return {
		names: [...byName.keys()],
		get,
		set,
		reset: (name: string) => set(name, defaults[name]),
		values: () => map(get),
		// For setParams: '' clears what is at its default.
		toParams: () => map((name) => (get(name) === defaults[name] ? '' : get(name))),
		fromParams: (params: URLSearchParams) => {
			for (const name of byName.keys()) if (params.has(name)) set(name, params.get(name)!);
		},
	};
}
