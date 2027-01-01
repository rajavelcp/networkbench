// General filters for the playground that Ansible templates use and Nunjucks does not have.
// Names and arguments follow Ansible, so a template can move between the two.
import { pyStr, pyTruth } from './python';
import { loadYaml, toYaml } from './variables';

const isMapping = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

function sortKeys(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortKeys);
	if (!isMapping(value)) return value;
	return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
}

// The regex filters follow Ansible's own code (lib/ansible/plugins/filter/core.py, devel, read
// 2026-11-21), including where their arguments differ from one another:
//   regex_replace(pattern, replacement, ignorecase, multiline, count, mandatory_count)
//   regex_search(pattern, '\\1', '\\g<name>', ..., ignorecase=, multiline=): extra positional
//     arguments pick groups, and the flags are keywords only
//   regex_findall(pattern, multiline, ignorecase): multiline comes first
// Each takes its options by keyword too, which Nunjucks passes as a last object marked __keywords.

// Python's re syntax is close to JavaScript's. The differences templates run into are named
// groups, (?P<name>...) and (?P=name), the anchors \A and \Z, which JavaScript takes for the letters,
// and the replacement syntax (pyTemplate).
function pyRegex(pattern: string, flags: string): RegExp {
	const anchors: Record<string, string> = { '\\A': '(?<![^])', '\\Z': '(?![^])' };
	const source = String(pattern).replace(/\(\?P</g, '(?<').replace(/\(\?P=(\w+)\)/g, '\\k<$1>');
	return new RegExp(source.replace(/\\[^]/g, (escape) => anchors[escape] ?? escape), flags);
}

const regexFlags = (ignorecase: unknown, multiline: unknown) => `${pyTruth(ignorecase) ? 'i' : ''}${pyTruth(multiline) ? 'm' : ''}`;

// Splits off keyword arguments and reads each option by name or by position.
function options(args: unknown[], names: string[]): Record<string, unknown> {
	const last = args.at(-1);
	const keywords = isMapping(last) && last.__keywords ? last : {};
	const positional = keywords === last ? args.slice(0, -1) : args;
	return Object.fromEntries(names.map((name, i) => [name, name in keywords ? keywords[name] : positional[i]]));
}

// Ansible's match, search and regex tests: (pattern, ignorecase, multiline), and for regex also how to
// match. Python's match() anchors at the start of the text, also with multiline.
export function regexTest(how: 'match' | 'search', value: unknown, pattern: string, ...args: unknown[]): boolean {
	const o = options(args, ['ignorecase', 'multiline', 'match_type']);
	const type = o.match_type ?? how;
	const flags = regexFlags(o.ignorecase, o.multiline);
	if (type === 'fullmatch') return pyRegex(`(?:${pattern})\\Z`, `${flags}y`).test(textOf(value));
	return pyRegex(pattern, type === 'match' ? `${flags}y` : flags).test(textOf(value));
}

// Ansible reads a value that is not text as Python's str() writes it.
const textOf = (value: unknown) => (value === undefined ? '' : pyStr(value));

// How many groups a pattern has, and their names.
function groupsOf(re: RegExp): { count: number; names: Set<string> } {
	const match = new RegExp(`(?:${re.source})|`).exec('')!;
	return { count: match.length - 1, names: new Set(Object.keys(match.groups ?? {})) };
}

type Part = string | { group: number | string };
const ESCAPES: Record<string, string> = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\' };

// Python's re.sub replacement: \1 to \99 and \g<1> or \g<name> for groups, octal escapes (\0,
// \012), and \n, \t and the other escapes Python knows. A backslash before any other ASCII letter
// is an error, as in Python; before anything else it is kept as it is.
function pyTemplate(replacement: string, re: RegExp): Part[] {
	const { count, names } = groupsOf(re);
	const parts: Part[] = [];
	const text = (s: string) => (typeof parts.at(-1) === 'string' ? (parts[parts.length - 1] += s) : parts.push(s));
	const group = (ref: string) => {
		const number = /^\d+$/.test(ref) ? Number(ref) : null;
		if (number === null ? !names.has(ref) : number > count) throw new Error(`regex_replace: the replacement refers to group ${ref}, which the pattern does not have.`);
		parts.push({ group: number ?? ref });
	};
	for (let i = 0; i < replacement.length; i++) {
		const c = replacement[i];
		if (c !== '\\') {
			text(c);
			continue;
		}
		const rest = replacement.slice(i + 1);
		const next = rest[0];
		const named = /^g<([^>]*)>/.exec(rest);
		const octal = /^(0[0-7]{0,2}|[0-7]{3})/.exec(rest);
		const number = /^\d\d?/.exec(rest);
		if (named) group(named[1]);
		else if (octal) text(String.fromCharCode(parseInt(octal[0], 8) & 0xff));
		else if (number) group(number[0]);
		else if (next === undefined) throw new Error('regex_replace: the replacement ends with a lone backslash.');
		else if (Object.hasOwn(ESCAPES, next)) text(ESCAPES[next]);
		else if (/[A-Za-z]/.test(next)) throw new Error(`regex_replace: "\\${next}" in the replacement is not an escape Python knows.`);
		else text(`\\${next}`);
		i += (named ?? octal ?? number)?.[0].length ?? 1;
	}
	return parts;
}

export function regex_replace(value: unknown, pattern: string, ...args: unknown[]): string {
	const o = options(args, ['replacement', 'ignorecase', 'multiline', 'count', 'mandatory_count']);
	const re = pyRegex(pattern, `g${regexFlags(o.ignorecase, o.multiline)}`);
	const parts = pyTemplate(o.replacement === undefined || o.replacement === null ? '' : textOf(o.replacement), re);
	const limit = Number(o.count ?? 0) || Infinity;
	let subs = 0;
	const output = textOf(value).replace(re, (...found: unknown[]) => {
		const whole = found[0] as string;
		if (subs >= limit) return whole;
		subs++;
		const named = found.at(-1);
		return parts
			.map((part) => {
				if (typeof part === 'string') return part;
				const got = typeof part.group === 'number' ? found[part.group] : (named as Record<string, unknown>)[part.group];
				// A group that took no part in the match gives '', as in Python 3.5 and later.
				return typeof got === 'string' ? got : '';
			})
			.join('');
	});
	const mandatory = Number(o.mandatory_count ?? 0);
	if (mandatory && mandatory !== subs) throw new Error(`regex_replace: '${pattern}' should match ${mandatory} times, but matches ${subs} times in '${textOf(value)}'.`);
	return output;
}

// The first match, or the groups that '\\1' or '\\g<name>' arguments pick, as a list; null
// (None) when there is no match.
export function regex_search(value: unknown, pattern: string, ...args: unknown[]): string | (string | null)[] | null {
	const last = args.at(-1);
	const keywords = isMapping(last) && last.__keywords ? last : {};
	const picks = (keywords === last ? args.slice(0, -1) : args).map((arg) => {
		const text = String(arg);
		const named = /^\\g<(\S+)>/.exec(text);
		if (named) return /^\d+$/.test(named[1]) ? Number(named[1]) : named[1];
		const number = /^\\(\d+)/.exec(text);
		if (number) return Number(number[1]);
		throw new Error(`regex_search: "${text}" is not a group to pick; use '\\\\1' or '\\\\g<name>', and ignorecase=true or multiline=true for the options.`);
	});
	const match = pyRegex(pattern, regexFlags(keywords.ignorecase, keywords.multiline)).exec(textOf(value));
	if (!match) return null;
	if (!picks.length) return match[0];
	return picks.map((pick) => {
		const got = typeof pick === 'number' ? match[pick] : match.groups?.[pick];
		if (typeof pick === 'number' ? pick >= match.length : !match.groups || !(pick in match.groups)) throw new Error(`regex_search: the pattern has no group ${pick}.`);
		return got ?? null;
	});
}

// Like Python's re.findall: whole matches when the pattern has no groups, the group when it has
// one, and a list of groups when it has several; a group that did not take part is ''.
export function regex_findall(value: unknown, pattern: string, ...args: unknown[]): unknown[] {
	const o = options(args, ['multiline', 'ignorecase']);
	const matches = [...textOf(value).matchAll(pyRegex(pattern, `g${regexFlags(o.ignorecase, o.multiline)}`))];
	return matches.map((m) => {
		const groups = m.slice(1).map((g) => g ?? '');
		return m.length === 1 ? m[0] : m.length === 2 ? groups[0] : groups;
	});
}

export function ternary(value: unknown, whenTrue: unknown, whenFalse: unknown, whenNone?: unknown): unknown {
	if ((value === null || value === undefined) && whenNone !== undefined) return whenNone;
	return pyTruth(value) ? whenTrue : whenFalse;
}

// Fails the render when a variable is missing, with a message the template author chooses.
export function mandatory(value: unknown, message?: string): unknown {
	if (value === undefined) throw new Error(message || 'A mandatory variable is not defined.');
	return value;
}

// Ansible's bool filter (to_bool in core.py): "yes", "on", "true" and "1" are true, in any case
// but not with spaces around them; True and the number 1 are true; everything else is false,
// lists, None and 2 included (Ansible warns that those last ones are not booleans).
export function bool(value: unknown): boolean {
	if (typeof value === 'string') return ['yes', 'on', 'true', '1'].includes(value.toLowerCase());
	return value === true || value === 1;
}

function merge(base: Record<string, unknown>, extra: Record<string, unknown>, recursive: boolean) {
	const out: Record<string, unknown> = { ...base };
	for (const [key, value] of Object.entries(extra)) {
		out[key] = recursive && isMapping(out[key]) && isMapping(value) ? merge(out[key] as Record<string, unknown>, value, true) : value;
	}
	return out;
}

// {{ defaults | combine(site, recursive=true) }}. Nunjucks passes keyword arguments as a last
// object marked __keywords.
export function combine(value: unknown, ...rest: unknown[]): Record<string, unknown> {
	let recursive = false;
	const last = rest.at(-1);
	if (isMapping(last) && last.__keywords) {
		recursive = !!last.recursive;
		rest = rest.slice(0, -1);
	}
	const dicts = [value, ...rest].flatMap((d) => (Array.isArray(d) ? d : [d]));
	return dicts.reduce<Record<string, unknown>>((out, d) => {
		if (!isMapping(d)) throw new Error('combine only joins mappings.');
		return merge(out, d, recursive);
	}, {});
}

export function dict2items(value: unknown, key_name = 'key', value_name = 'value'): Record<string, unknown>[] {
	if (!isMapping(value)) throw new Error('dict2items needs a mapping.');
	return Object.entries(value).map(([k, v]) => ({ [key_name]: k, [value_name]: v }));
}

export function items2dict(value: unknown, key_name = 'key', value_name = 'value'): Record<string, unknown> {
	if (!Array.isArray(value)) throw new Error('items2dict needs a list.');
	return Object.fromEntries(
		value.map((item) => {
			if (!isMapping(item)) throw new Error('items2dict needs a list of mappings.');
			return [String(item[key_name]), item[value_name]];
		}),
	);
}

export function unique(value: unknown): unknown[] {
	if (!Array.isArray(value)) throw new Error('unique needs a list.');
	const seen = new Set<string>();
	return value.filter((item) => {
		const key = JSON.stringify(item);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

// flatten(levels=None, skip_nulls=True), as in core.py: None and the strings "None" and "null"
// are left out at every level it opens, unless skip_nulls is false.
export function flatten(value: unknown, ...args: unknown[]): unknown[] {
	if (!Array.isArray(value)) throw new Error('flatten needs a list.');
	const o = options(args, ['levels', 'skip_nulls']);
	const skipNulls = o.skip_nulls === undefined ? true : pyTruth(o.skip_nulls);
	const open = (list: unknown[], levels: number): unknown[] =>
		list.flatMap((item) => {
			if (skipNulls && (item === null || item === undefined || item === 'None' || item === 'null')) return [];
			if (Array.isArray(item)) return levels >= 1 ? open(item, levels - 1) : [item];
			return [item];
		});
	return open(value, o.levels === undefined || o.levels === null ? Infinity : Number(o.levels));
}

export function from_yaml(value: unknown): unknown {
	try {
		return loadYaml(String(value));
	} catch (error) {
		throw new Error(`from_yaml: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
	}
}

// Python's json.dumps without an indent: ", " between items and ": " after keys, where
// JavaScript writes neither. With an indent the two agree.
function compactJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map((item) => compactJson(item ?? null)).join(', ')}]`;
	if (isMapping(value)) {
		const entries = Object.entries(value).filter(([, item]) => item !== undefined);
		return `{${entries.map(([key, item]) => `${JSON.stringify(key)}: ${compactJson(item)}`).join(', ')}}`;
	}
	return JSON.stringify(value) ?? 'null';
}

// The indent given as to_json(2) or to_json(indent=2): Nunjucks passes keyword arguments as a
// last object marked __keywords.
const indentOf = (arg: unknown, fallback?: number): number | undefined => {
	const indent = isMapping(arg) && arg.__keywords ? arg.indent : arg;
	return indent === undefined || indent === null ? fallback : Number(indent);
};

export const commonFilters = {
	to_json: (value: unknown, indent?: unknown) => {
		const spaces = indentOf(indent);
		return spaces === undefined ? compactJson(value) : JSON.stringify(value, null, spaces);
	},
	// Ansible sorts the keys and indents by four.
	to_nice_json: (value: unknown, indent?: unknown) => JSON.stringify(sortKeys(value), null, indentOf(indent, 4)),
	from_json: (value: unknown) => JSON.parse(String(value)),
	to_yaml: (value: unknown) => toYaml(value),
	to_nice_yaml: (value: unknown, indent = 4) => toYaml(value, indent),
	from_yaml,
	regex_replace,
	regex_search,
	regex_findall,
	ternary,
	mandatory,
	bool,
	combine,
	dict2items,
	items2dict,
	unique,
	flatten,
};
