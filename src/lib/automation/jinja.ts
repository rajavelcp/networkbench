// Jinja2 filters and tests that Nunjucks lacks, or has in a smaller form that gives wrong output
// without an error: its selectattr ignores a test ('vlan', 'equalto', 10 keeps every item with
// a vlan), sum(attribute=...) gives NaN and map does not exist. Ansible network templates lean
// on all of these, so they follow Jinja2 here.
import type nunjucks from 'nunjucks';
import { pyCompareOp, pyStr, pyTruth } from './python';

type Kwargs = Record<string, unknown> & { __keywords: true };

const isKwargs = (value: unknown): value is Kwargs =>
	typeof value === 'object' && value !== null && (value as Kwargs).__keywords === true;

// Splits off Nunjucks' keyword arguments, which arrive as a last object marked __keywords.
function split(args: unknown[]): [positional: unknown[], keywords: Record<string, unknown>] {
	const last = args.at(-1);
	return isKwargs(last) ? [args.slice(0, -1), last] : [args, {}];
}

// Jinja's attribute lookup: "mgmt.ip" walks into nested mappings, and a number indexes a list.
function attribute(item: unknown, path: unknown): unknown {
	let value = item;
	for (const part of String(path).split('.')) {
		if (value === null || value === undefined) return undefined;
		value = (value as Record<string, unknown>)[/^\d+$/.test(part) && Array.isArray(value) ? Number(part) : part];
	}
	return value;
}

function asList(value: unknown, filter: string): unknown[] {
	if (Array.isArray(value)) return value;
	if (typeof value === 'object' && value !== null) return Object.keys(value);
	throw new Error(`${filter} needs a list.`);
}

// Nunjucks has addTest and getTest; @types/nunjucks leaves them out.
type TestFn = (value: unknown, ...args: never[]) => boolean;
type Env = nunjucks.Environment & {
	addTest(name: string, fn: TestFn): void;
	getTest(name: string): TestFn;
};

export function installJinja(nunjucksEnv: nunjucks.Environment) {
	const env = nunjucksEnv as Env;
	const test = (name: unknown) => env.getTest(String(name)) as (value: unknown, ...args: unknown[]) => boolean;

	function pick(value: unknown, args: unknown[], keep: boolean, filter: string) {
		const [[attr, testName, ...testArgs]] = split(args);
		if (attr === undefined) throw new Error(`${filter} needs the name of an attribute.`);
		return asList(value, filter).filter((item) => {
			const v = attribute(item, attr);
			return (testName === undefined ? pyTruth(v) : test(testName)(v, ...testArgs)) === keep;
		});
	}

	// {{ ports | selectattr('vlan', 'equalto', 10) }} or just selectattr('enabled').
	env.addFilter('selectattr', (value: unknown, ...args: unknown[]) => pick(value, args, true, 'selectattr'));
	env.addFilter('rejectattr', (value: unknown, ...args: unknown[]) => pick(value, args, false, 'rejectattr'));

	// select() and reject() without a test keep the items Python finds true; Nunjucks runs its
	// "truthy" and "falsy" tests for them, so those follow Python too.
	env.addTest('truthy', (value: unknown) => pyTruth(value));
	env.addTest('falsy', (value: unknown) => !pyTruth(value));

	// default(value, fallback, boolean=false): with boolean, an empty list or string falls back too.
	const fallback = (value: unknown, ...args: unknown[]) => {
		const [[def = '', positional = false], keywords] = split(args);
		const boolean = 'boolean' in keywords ? keywords.boolean : positional;
		return value === undefined || (boolean && !pyTruth(value)) ? def : value;
	};
	env.addFilter('default', fallback);
	env.addFilter('d', fallback);

	// join turns each item into text as Python's str() does: True, not "true".
	env.addFilter('join', (value: unknown, ...args: unknown[]) => {
		const [[separator = '', attr], keywords] = split(args);
		const path = 'attribute' in keywords ? keywords.attribute : attr;
		return asList(value, 'join')
			.map((item) => pyStr(path === undefined ? item : attribute(item, path)))
			.join(String(separator ?? ''));
	});
	env.addFilter('string', (value: unknown) => (value instanceof String ? value : pyStr(value)));

	// {{ ports | map(attribute='name') }}, or map('upper') to run a filter on each item.
	env.addFilter('map', (value: unknown, ...args: unknown[]) => {
		const [[name, ...rest], keywords] = split(args);
		const items = asList(value, 'map');
		if ('attribute' in keywords) {
			return items.map((item) => attribute(item, keywords.attribute) ?? keywords.default);
		}
		if (name === undefined) throw new Error("map needs a filter name or attribute='...'.");
		const fn = env.getFilter(String(name)) as (...a: unknown[]) => unknown;
		return items.map((item) => fn(item, ...rest));
	});

	env.addFilter('sum', (value: unknown, ...args: unknown[]) => {
		const [, keywords] = split(args);
		const items = asList(value, 'sum').map((item) => ('attribute' in keywords ? attribute(item, keywords.attribute) : item));
		return items.reduce<number>((total, n) => total + Number(n), Number(keywords.start ?? 0));
	});

	for (const [name, better] of [
		['min', -1],
		['max', 1],
	] as const) {
		env.addFilter(name, (value: unknown, ...args: unknown[]) => {
			const [, keywords] = split(args);
			const items = asList(value, name);
			if (items.length === 0) return undefined;
			const key = (item: unknown) => ('attribute' in keywords ? attribute(item, keywords.attribute) : item) as number | string;
			return items.reduce((best, item) => ((key(item) > key(best) ? 1 : key(item) < key(best) ? -1 : 0) === better ? item : best));
		});
	}

	// Ansible's regex tests. match anchors at the start, as Python's re.match does.
	env.addTest('match', (value: unknown, pattern: string, ignorecase = false) =>
		new RegExp(`^(?:${pattern})`, ignorecase ? 'i' : '').test(String(value ?? '')),
	);
	env.addTest('search', (value: unknown, pattern: string, ignorecase = false) =>
		new RegExp(pattern, ignorecase ? 'i' : '').test(String(value ?? '')),
	);
	env.addTest('regex', (value: unknown, pattern: string, ignorecase = false, multiline = false, match_type = 'search') =>
		new RegExp(match_type === 'match' ? `^(?:${pattern})` : pattern, `${ignorecase ? 'i' : ''}${multiline ? 'm' : ''}`).test(String(value ?? '')),
	);
	// Jinja2's comparison tests, with Python's == and order (Nunjucks uses JavaScript's ===, <, >).
	// sameas stays Nunjucks' ===, which is Python's "is" for lists and dicts.
	for (const [op, names] of [
		['==', ['eq', 'equalto', '==']],
		['!=', ['ne', '!=']],
		['<', ['lt', 'lessthan', '<']],
		['<=', ['le', '<=']],
		['>', ['gt', 'greaterthan', '>']],
		['>=', ['ge', '>=']],
	] as const)
		for (const name of names) env.addTest(name, (value: unknown, other: unknown) => pyCompareOp(op, value, other));
	// No 'in' test: Nunjucks reads "is in" as a syntax error. The `x in list` operator works.
	env.addTest('none', (value: unknown) => value === null);
	env.addTest('boolean', (value: unknown) => typeof value === 'boolean');
	env.addTest('integer', (value: unknown) => Number.isInteger(value));
	env.addTest('float', (value: unknown) => typeof value === 'number' && !Number.isInteger(value));
	env.addTest('sequence', (value: unknown) => Array.isArray(value) || typeof value === 'string');
}
