// Python's truth and text rules, for the playground's Jinja2 behaviour. JavaScript differs in
// ways that change a template's output without an error: an empty list or dict is true in
// JavaScript and false in Python, and a list prints as "1,a" rather than "[1, 'a']".

// Python's bool(): None, False, 0, '', and empty lists and dicts are false; everything else is
// true. Undefined (a missing variable, when not strict) is false too, as Jinja2's Undefined is.
export function pyTruth(value: unknown): boolean {
	if (value === undefined || value === null) return false;
	switch (typeof value) {
		case 'boolean':
			return value;
		case 'number':
			return value !== 0;
		case 'bigint':
			return value !== 0n;
		case 'string':
			return value.length > 0;
		case 'object':
			// Nunjucks' SafeString, a macro's output, is a String object.
			if (value instanceof String) return value.length > 0;
			if (Array.isArray(value)) return value.length > 0;
			if (value instanceof Map || value instanceof Set) return value.size > 0;
			if (isPlainObject(value)) return Object.keys(value).length > 0;
			return true;
		default:
			return true;
	}
}

const isPlainObject = (value: object) => {
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
};

// How Python writes a float that JavaScript writes otherwise.
const pyNumber = (n: number) => (Number.isNaN(n) ? 'nan' : n === Infinity ? 'inf' : n === -Infinity ? '-inf' : String(n));

// Python's repr() of a string: single quotes, unless the string has a single quote and no
// double quote; backslashes and control characters escaped.
export function pyStringRepr(s: string): string {
	const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
	const body = s.replace(/[\\\n\r\t\x00-\x1f\x7f]/g, (c) => {
		switch (c) {
			case '\\':
				return '\\\\';
			case '\n':
				return '\\n';
			case '\r':
				return '\\r';
			case '\t':
				return '\\t';
			default:
				return `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`;
		}
	});
	return `${quote}${quote === "'" ? body.replace(/'/g, "\\'") : body}${quote}`;
}

// Python's repr(): how a value looks inside a printed list or dict. A list or dict that holds
// itself prints as [...] or {...}, as in Python, rather than overflowing the stack.
export function pyRepr(value: unknown, seen = new Set<object>()): string {
	if (value === undefined || value === null) return 'None';
	if (value === true) return 'True';
	if (value === false) return 'False';
	if (typeof value === 'number') return pyNumber(value);
	if (typeof value === 'string') return pyStringRepr(value);
	if (value instanceof String) return pyStringRepr(String(value));
	if (typeof value !== 'object') return String(value);
	if (Array.isArray(value)) {
		if (seen.has(value)) return '[...]';
		seen.add(value);
		const text = `[${value.map((item) => pyRepr(item, seen)).join(', ')}]`;
		seen.delete(value);
		return text;
	}
	if (isPlainObject(value)) {
		if (seen.has(value)) return '{...}';
		seen.add(value);
		const text = `{${Object.entries(value)
			.map(([key, item]) => `${pyStringRepr(key)}: ${pyRepr(item, seen)}`)
			.join(', ')}}`;
		seen.delete(value);
		return text;
	}
	return String(value);
}

// Python's str(): strings as they are, everything else as repr() writes it. Used for "~", join
// and the string filter. Undefined is '', as Jinja2's Undefined prints.
export function pyStr(value: unknown): string {
	if (value === undefined) return '';
	if (typeof value === 'string') return value;
	if (value instanceof String) return String(value);
	return pyRepr(value);
}

// What {{ value }} prints. Ansible's templar turns None into '' before Jinja2 prints it (its
// finalize hook); the rest prints as str() would.
export function pyOutput(value: unknown): unknown {
	if (value === undefined || value === null) return value;
	if (typeof value === 'boolean' || Array.isArray(value) || (typeof value === 'object' && !(value instanceof String) && isPlainObject(value))) return pyStr(value);
	if (typeof value === 'number') return pyNumber(value);
	return value;
}

// Python's type names, for the errors Python raises when two values cannot be compared.
function pyTypeName(value: unknown): string {
	if (value === undefined) return 'Undefined';
	if (value === null) return 'NoneType';
	if (typeof value === 'boolean') return 'bool';
	if (typeof value === 'number') return Number.isInteger(value) ? 'int' : 'float';
	if (typeof value === 'string' || value instanceof String) return 'str';
	if (Array.isArray(value)) return 'list';
	if (typeof value === 'object' && isPlainObject(value)) return 'dict';
	return typeof value;
}

const isText = (value: unknown): value is string | String => typeof value === 'string' || value instanceof String;
// Python counts True and False as the numbers 1 and 0.
const isNumeric = (value: unknown): value is number | boolean => typeof value === 'number' || typeof value === 'boolean';

// Python's ==: lists equal item by item, dicts by their keys and values in any order, 1 == 1.0
// and True == 1, and never a string equal to a number ('10' == 10 is false). JavaScript's ==
// compares lists and dicts by identity and turns strings into numbers.
export function pyEq(a: unknown, b: unknown): boolean {
	if (a === undefined || a === null || b === undefined || b === null) return a === b;
	if (isNumeric(a) && isNumeric(b)) return Number(a) === Number(b);
	if (isText(a) && isText(b)) return String(a) === String(b);
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		return a.every((item, i) => pyEq(item, b[i]));
	}
	if (typeof a === 'object' && typeof b === 'object' && isPlainObject(a) && isPlainObject(b)) {
		const keys = Object.keys(a);
		if (keys.length !== Object.keys(b).length) return false;
		return keys.every((key) => Object.hasOwn(b, key) && pyEq((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
	}
	return a === b;
}

// Python's order for <, <=, > and >=: numbers by value, strings by code point, lists item by item
// and then by length. Anything else raises a TypeError in Python, as here.
function pyOrder(a: unknown, b: unknown, op: string): number {
	if (isNumeric(a) && isNumeric(b)) return Math.sign(Number(a) - Number(b));
	if (isText(a) && isText(b)) {
		const x = [...String(a)];
		const y = [...String(b)];
		for (let i = 0; i < Math.min(x.length, y.length); i++) {
			const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
			if (d !== 0) return Math.sign(d);
		}
		return Math.sign(x.length - y.length);
	}
	if (Array.isArray(a) && Array.isArray(b)) {
		for (let i = 0; i < Math.min(a.length, b.length); i++) if (!pyEq(a[i], b[i])) return pyOrder(a[i], b[i], op);
		return Math.sign(a.length - b.length);
	}
	throw new TypeError(`'${op}' is not supported between instances of '${pyTypeName(a)}' and '${pyTypeName(b)}'.`);
}

export function pyCompareOp(op: string, a: unknown, b: unknown): boolean {
	switch (op) {
		case '==':
		case '===':
			return pyEq(a, b);
		case '!=':
		case '!==':
			return !pyEq(a, b);
		case '<':
			return pyOrder(a, b, op) < 0;
		case '<=':
			return pyOrder(a, b, op) <= 0;
		case '>':
			return pyOrder(a, b, op) > 0;
		case '>=':
			return pyOrder(a, b, op) >= 0;
		default:
			throw new Error(`Unknown comparison ${op}.`);
	}
}

// Python's + as sum() uses it: numbers, or a list and a list.
export function pyAdd(a: unknown, b: unknown): unknown {
	if (isNumeric(a) && isNumeric(b)) return Number(a) + Number(b);
	if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
	throw new TypeError(`unsupported operand types for +: '${pyTypeName(a)}' and '${pyTypeName(b)}'.`);
}

// Python's "in": an item of a list by ==, a substring of a string, a key of a dict.
export function pyIn(key: unknown, container: unknown): boolean {
	if (Array.isArray(container)) return container.some((item) => pyEq(key, item));
	if (isText(container)) {
		if (!isText(key)) throw new TypeError(`'in <string>' requires a string as left operand, not ${pyTypeName(key)}.`);
		return String(container).includes(String(key));
	}
	if (typeof container === 'object' && container !== null) return Object.hasOwn(container, String(key));
	throw new TypeError(`'${pyTypeName(container)}' is not a list, string or dict, so "in" cannot search it.`);
}
