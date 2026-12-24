// The number fields of the calculators: what each takes, and what to say when it does not. A
// browser only checks min and max when a form is sent, and these answer as you type, so without
// this 200% packet loss got an answer. Tests: tests/number-field.test.ts.

export interface NumberRange {
	// With its article, as it reads after "Enter": "an underlay MTU".
	what: string;
	min?: number;
	max?: number;
	// More than min, not min itself; less than max, not max itself.
	above?: boolean;
	below?: boolean;
	whole?: boolean;
	unit?: string;
	// Empty is an answer too.
	optional?: boolean;
}

const range = ({ min = 0, max, above, below, unit = '' }: NumberRange) => {
	if (max === undefined) return above ? `more than ${min}${unit}` : `${min}${unit} or more`;
	if (above || below) return `${above ? 'more than' : 'at least'} ${min}${unit} and ${below ? 'less than' : 'at most'} ${max}${unit}`;
	return `${min} to ${max}${unit}`;
};

// What is wrong with the text of a field, or '' when it is a number the tool can use.
export function numberFault(text: string, rule: NumberRange): string {
	const { what, min = 0, max = Infinity, above, below, whole, optional } = rule;
	if (!text.trim() && optional) return '';
	const n = text.trim() ? Number(text) : NaN;
	const ok = Number.isFinite(n) && (above ? n > min : n >= min) && (below ? n < max : n <= max) && (!whole || Number.isInteger(n));
	return ok ? '' : `Enter ${what}, ${whole && Number.isFinite(n) && !Number.isInteger(n) ? 'a whole number, ' : ''}${range(rule)}.`;
}

// Marks each field of `rules` that is wrong, and gives what to say about them, one line each.
// A field that is not in use has no rule (undefined) and is left unmarked.
export function checkNumbers(rules: Record<string, NumberRange | undefined>, field: (name: string) => HTMLInputElement): string[] {
	return Object.entries(rules).flatMap(([name, rule]) => {
		const input = field(name);
		const fault = rule ? numberFault(input.value, rule) : '';
		if (fault) input.setAttribute('aria-invalid', 'true');
		else input.removeAttribute('aria-invalid');
		return fault || [];
	});
}
