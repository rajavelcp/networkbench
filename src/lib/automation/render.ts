// The automation playground's renderer: variables (YAML or JSON) and a Jinja-style template in,
// one rendered text per device out. It runs inside a Web Worker (render.worker.ts) in the
// browser, and directly in the tests.
//
// Nunjucks is close to Jinja2 but not the same. Its Jinja compatibility mode adds True, False,
// None, slices and Python's dict and list methods; this file adds the Python string methods,
// Ansible's handling of undefined values, and the filters in filters.ts and ipaddr.ts.
//
// Templates are untrusted: a shared one could be written by someone else. Nunjucks templates
// can reach JavaScript's Function constructor through .constructor, so those lookups are
// blocked here, and the worker removes network access as a second line of defence.
import nunjucks from 'nunjucks';
import { capital } from '../format';
import { commonFilters } from './filters';
import { networkFilters } from './ipaddr';
import { installJinja } from './jinja';
import { pyCompareOp, pyIn, pyOutput, pyStr, pyTruth } from './python';
import { type Format, type Position, parseVariables } from './variables';

export interface RenderOptions {
	// Fail on a variable that is not defined, as Ansible does, instead of printing nothing.
	strict: boolean;
	// Jinja's trim_blocks and lstrip_blocks. Ansible turns on trim_blocks by default.
	trimBlocks: boolean;
	lstripBlocks: boolean;
}

export const DEFAULT_OPTIONS: RenderOptions = { strict: true, trimBlocks: true, lstripBlocks: false };

export interface RenderRequest {
	template: string;
	variables: string;
	format?: Format;
	options?: Partial<RenderOptions>;
	// Render once per item of this list (or mapping) in the variables, e.g. "devices". Each
	// render sees all the variables, with the device's own on top. null renders once.
	deviceKey?: string | null;
}

export interface Output {
	name: string;
	text: string;
}

export interface RenderError {
	source: 'template' | 'variables';
	message: string;
	position?: Position;
	device?: string;
}

export type RenderResult =
	| { ok: true; format: 'yaml' | 'json'; outputs: Output[] }
	| { ok: false; format: 'yaml' | 'json'; error: RenderError };

// Limits that keep a render from filling the browser's memory before the time limit stops it.
export const MAX_DEVICES = 2000;
export const MAX_OUTPUT = 20_000_000;

// --- Runtime patches. They change the shared Nunjucks module, which only this file uses.

type Lookup = (...args: unknown[]) => unknown;
const runtime = nunjucks.runtime as unknown as Record<string, Lookup>;
const TemplateError = (nunjucks as unknown as { lib: { TemplateError: new (message: string, line: number, column: number) => Error } }).lib
	.TemplateError;

nunjucks.installJinjaCompat();

// Names that lead from any value to Function, and from there to running arbitrary code.
const BLOCKED = new Set([
	'constructor',
	'__proto__',
	'prototype',
	'__defineGetter__',
	'__defineSetter__',
	'__lookupGetter__',
	'__lookupSetter__',
]);

// Python's str methods, for templates that call them: name.upper(), line.split(), and so on.
const STRING_METHODS: Record<string, (s: string, ...args: never[]) => unknown> = {
	upper: (s) => s.toUpperCase(),
	lower: (s) => s.toLowerCase(),
	title: (s) => s.toLowerCase().replace(/(^|[^a-z0-9])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase()),
	capitalize: (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(),
	strip: (s, chars?: string) => stripChars(s, chars, true, true),
	lstrip: (s, chars?: string) => stripChars(s, chars, true, false),
	rstrip: (s, chars?: string) => stripChars(s, chars, false, true),
	split: (s, sep?: string | null, maxsplit?: number) => pySplit(s, sep, maxsplit),
	splitlines: (s) => s.split(/\r\n|\r|\n/).filter((line, i, all) => i < all.length - 1 || line !== ''),
	startswith: (s, prefix: string) => s.startsWith(prefix),
	endswith: (s, suffix: string) => s.endsWith(suffix),
	replace: (s, old: string, value: string, count?: number) => pyReplace(s, String(old), String(value), count),
	find: (s, sub: string) => s.indexOf(sub),
	count: (s, sub: string) => (sub === '' ? s.length + 1 : s.split(sub).length - 1),
	join: (s, items: unknown[]) => [...items].map(String).join(s),
	zfill: (s, width: number) => (/^[+-]/.test(s) ? s[0] + s.slice(1).padStart(width - 1, '0') : s.padStart(width, '0')),
	isdigit: (s) => /^\d+$/.test(s),
	isalpha: (s) => /^[a-z]+$/i.test(s),
	isalnum: (s) => /^[a-z0-9]+$/i.test(s),
	ljust: (s, width: number, fill = ' ') => s.padEnd(width, fill),
	rjust: (s, width: number, fill = ' ') => s.padStart(width, fill),
	center: (s, width: number, fill = ' ') => s.padStart(Math.floor((width + s.length) / 2), fill).padEnd(width, fill),
};

function stripChars(s: string, chars: string | undefined, left: boolean, right: boolean) {
	if (chars === undefined || chars === null) return left && right ? s.trim() : left ? s.trimStart() : s.trimEnd();
	const set = new Set(String(chars));
	let start = 0;
	let end = s.length;
	if (left) while (start < end && set.has(s[start])) start++;
	if (right) while (end > start && set.has(s[end - 1])) end--;
	return s.slice(start, end);
}

function pySplit(s: string, sep?: string | null, maxsplit = -1): string[] {
	if (sep === undefined || sep === null) {
		const parts = s.trim().split(/\s+/).filter(Boolean);
		if (maxsplit < 0 || parts.length <= maxsplit + 1) return parts;
		// Python keeps the rest of the string, spacing and all, in the last part.
		const out: string[] = [];
		let rest = s.trimStart();
		for (let i = 0; i < maxsplit; i++) {
			const m = rest.match(/^(\S+)\s+/)!;
			out.push(m[1]);
			rest = rest.slice(m[0].length);
		}
		return [...out, rest];
	}
	const parts = s.split(String(sep));
	if (maxsplit < 0 || parts.length <= maxsplit + 1) return parts;
	return [...parts.slice(0, maxsplit), parts.slice(maxsplit).join(String(sep))];
}

function pyReplace(s: string, old: string, value: string, count = -1) {
	if (count < 0) return s.split(old).join(value);
	const parts = s.split(old);
	return parts.slice(0, count + 1).join(value) + (parts.length > count + 1 ? old + parts.slice(count + 1).join(old) : '');
}

// Python's list methods that change the list return None, so {{ l.append(x) }} prints nothing.
// The compatibility mode returns what JavaScript returns (the new length) instead.
const LIST_METHODS: Record<string, (l: unknown[], ...args: never[]) => unknown> = {
	append: (l, item: unknown) => {
		l.push(item);
		return null;
	},
	extend: (l, items: unknown[]) => {
		l.push(...items);
		return null;
	},
	insert: (l, index: number, item: unknown) => {
		l.splice(index, 0, item);
		return null;
	},
};

// The blocked names are only dangerous when inherited (every value's .constructor leads to
// Function). A key the variables really have, such as a VRF called "prototype", is just data.
const blocked = (obj: unknown, key: unknown) =>
	typeof key === 'string' &&
	BLOCKED.has(key) &&
	!(typeof obj === 'object' && obj !== null && Object.hasOwn(obj, key));

const compatMemberLookup = runtime.memberLookup;
runtime.memberLookup = function memberLookup(this: unknown, ...args: unknown[]) {
	const [obj, key] = args;
	if (blocked(obj, key)) return undefined;
	if (args.length < 4 && typeof key === 'string') {
		if (typeof obj === 'string' && Object.hasOwn(STRING_METHODS, key)) return (...rest: never[]) => STRING_METHODS[key](obj, ...rest);
		if (Array.isArray(obj) && Object.hasOwn(LIST_METHODS, key)) return (...rest: never[]) => LIST_METHODS[key](obj, ...rest);
	}
	return compatMemberLookup.apply(this, args);
};

// A bare name such as {{ constructor }} is looked up on the template's context object, which
// inherits from Object like any other, so the same rule applies to the variables given.
const compatContextLookup = runtime.contextOrFrameLookup;
runtime.contextOrFrameLookup = function contextOrFrameLookup(this: unknown, ...args: unknown[]) {
	const [context, , name] = args as [{ ctx?: object } | undefined, unknown, unknown];
	if (blocked(context?.ctx, name)) return undefined;
	return compatContextLookup.apply(this, args);
};

// Nunjucks' own strict mode also fails on None. Ansible fails only on undefined and prints None
// as nothing, so that is what this does. The environment always asks for the check; this flag
// decides whether it fails. Only one render runs at a time, in the worker or in a test.
let strict = true;
runtime.ensureDefined = function ensureDefined(value: unknown, line: unknown, column: unknown) {
	if (value === undefined && strict) {
		throw new TemplateError(
			'This value is not defined. A variable, or a key inside one, is missing or misspelled.',
			Number(line) + 1,
			Number(column) + 1,
		);
	}
	return value;
};

// Jinja2 applies trim_blocks and lstrip_blocks to {# comments #} as well as {% blocks %}, so a
// commented line leaves no trace in Ansible's output. Nunjucks' lexer does it for blocks only,
// which leaves a blank line for every comment. This wraps its tokenizer to do the same for
// comments. Tokens keep their own line and column, so error positions do not move.
interface Token {
	type: string;
	value: string;
}
interface Tokenizer {
	trimBlocks: boolean;
	lstripBlocks: boolean;
	colno: number;
	tags: { COMMENT_START: string };
	nextToken(): Token | null;
	current(): string;
	forward(): void;
	back(): void;
	_matches(s: string): boolean;
}
const lexer = (nunjucks as unknown as { lexer: { lex(src: string, opts: object): Tokenizer } }).lexer;
const tokenizer = Object.getPrototypeOf(lexer.lex('', {})) as Tokenizer;
const lexNext = tokenizer.nextToken;
tokenizer.nextToken = function nextToken(this: Tokenizer): Token | null {
	const token = lexNext.call(this);
	if (!token) return token;

	if (token.type === 'comment' && this.trimBlocks) {
		if (this.current() === '\n') this.forward();
		else if (this.current() === '\r') {
			this.forward();
			if (this.current() === '\n') this.forward();
			else this.back();
		}
	}

	// Indentation before a comment that starts a line goes too, as Nunjucks does for blocks.
	if (token.type === 'data' && this.lstripBlocks && this._matches(this.tags.COMMENT_START) && this.colno > 0 && this.colno <= token.value.length) {
		const lastLine = token.value.slice(-this.colno);
		if (/^[ \t]+$/.test(lastLine)) {
			token.value = token.value.slice(0, -this.colno);
			if (!token.value) return this.nextToken();
		}
	}
	return token;
};

// Error positions. Nunjucks notes the current line only before function calls, not filters, so
// an error from a filter (mandatory, ipaddr, combine...) had no line at all. Its runtime also
// keeps lines 0-based and prints them as they are, one too low, and the template's start looks
// the same as line 1. These patches note the line before every filter, start each template at
// "unknown" (-1), and report 1-based lines, or none when unknown.
interface CompilerNode {
	lineno: number;
	colno: number;
	typename?: string;
}
interface Compiler {
	_emit(code: string): void;
	_emitLine(code: string): void;
	compileFilter(node: CompilerNode, frame: unknown): void;
	_emitFuncBegin(node: CompilerNode, name: string): void;
}
const compiler = (nunjucks as unknown as { compiler: { Compiler: { prototype: Compiler } } }).compiler.Compiler.prototype;
const compileFilter = compiler.compileFilter;
compiler.compileFilter = function (this: Compiler, node: CompilerNode, frame: unknown) {
	this._emit(`(lineno = ${node.lineno}, colno = ${node.colno}, `);
	compileFilter.call(this, node, frame);
	this._emit(')');
};
const emitFuncBegin = compiler._emitFuncBegin;
compiler._emitFuncBegin = function (this: Compiler, node: CompilerNode, name: string) {
	emitFuncBegin.call(this, node, name);
	if (node.typename === 'Root') this._emitLine('lineno = -1;');
};
const handleError = runtime.handleError;
runtime.handleError = function (this: unknown, error: unknown, line: unknown, column: unknown) {
	if ((error as { lineno?: number }).lineno) return handleError.call(this, error, line, column);
	if (typeof line !== 'number' || line < 0) return handleError.call(this, error, undefined, undefined);
	return handleError.call(this, error, line + 1, Number(column) + 1);
};

// Python's truth and text rules (python.ts). Nunjucks compiles conditions to JavaScript, where an
// empty list or dict is true, and prints a list as "1,a". These patches make `if`, inline `if`,
// `not`, `and`, `or`, `~` and {{ }} follow Python. `and` and `or` return one of their operands,
// as in Python, and only work out the right one when they need it.
interface AstNode {
	lineno: number;
	colno: number;
	typename: string;
	[field: string]: unknown;
}
type NodeClass = (new (lineno: number, colno: number, ...fields: unknown[]) => AstNode) & { extend(name: string): NodeClass };
interface TruthCompiler extends Compiler {
	compile(node: unknown, frame: unknown): void;
	_compileExpression(node: unknown, frame: unknown): void;
	_tmpid(): string;
	_compileAggregate(node: unknown, frame: unknown, start: string, end: string): void;
	[method: string]: unknown;
}
const nodes = (nunjucks as unknown as { nodes: Record<'Not' | 'InlineIf', NodeClass> }).nodes;
const truthCompiler = compiler as unknown as TruthCompiler;

// Wrappers made from Not, so the compiler's checks on expression types accept them.
const PyTruth = nodes.Not.extend('PyTruth');
const LoopFilter = nodes.Not.extend('LoopFilter');
const truthOf = (cond: AstNode) => Object.assign(new PyTruth(cond.lineno, cond.colno), { target: cond });

runtime.pyTruth = (value) => pyTruth(value);
runtime.pyOr = (left, right) => (pyTruth(left) ? left : (right as () => unknown)());
runtime.pyAnd = (left, right) => (pyTruth(left) ? (right as () => unknown)() : left);
runtime.pyConcat = (left, right) => pyStr(left) + pyStr(right);

const suppressValue = runtime.suppressValue;
runtime.suppressValue = function (this: unknown, value: unknown, autoescape: unknown) {
	return suppressValue.call(this, pyOutput(value), autoescape);
};

truthCompiler.compilePyTruth = function (this: TruthCompiler, node: AstNode, frame: unknown) {
	this._emit('runtime.pyTruth(');
	this.compile(node.target, frame);
	this._emit(')');
};
for (const kind of ['compileIf', 'compileInlineIf'] as const) {
	const original = truthCompiler[kind] as (this: TruthCompiler, node: AstNode, ...rest: unknown[]) => void;
	truthCompiler[kind] = function (this: TruthCompiler, node: AstNode, ...rest: unknown[]) {
		const cond = node.cond as AstNode;
		node.cond = truthOf(cond);
		try {
			original.call(this, node, ...rest);
		} finally {
			node.cond = cond;
		}
	};
}
truthCompiler.compileNot = function (this: TruthCompiler, node: AstNode, frame: unknown) {
	this._emit('!runtime.pyTruth(');
	this.compile(node.target, frame);
	this._emit(')');
};
for (const [kind, call] of [
	['compileOr', 'runtime.pyOr('],
	['compileAnd', 'runtime.pyAnd('],
] as const) {
	truthCompiler[kind] = function (this: TruthCompiler, node: AstNode, frame: unknown) {
		this._emit(call);
		this.compile(node.left, frame);
		this._emit(', function() { return ');
		this.compile(node.right, frame);
		this._emit('; })');
	};
}
// Comparisons as Python makes them (python.ts): == on lists and dicts by their contents, no
// string equal to a number, and a < b < c as a < b and b < c, each operand evaluated at most once
// and only while the chain holds.
runtime.pyCompare = (first, ...rest) => {
	let left = first;
	for (let i = 0; i < rest.length; i += 2) {
		const right = (rest[i + 1] as () => unknown)();
		if (!pyCompareOp(rest[i] as string, left, right)) return false;
		left = right;
	}
	return true;
};
runtime.inOperator = (key, container) => pyIn(key, container);
truthCompiler.compileCompare = function (this: TruthCompiler, node: AstNode, frame: unknown) {
	this._emit('runtime.pyCompare(');
	this.compile(node.expr, frame);
	for (const op of node.ops as AstNode[]) {
		this._emit(`, ${JSON.stringify(op.type)}, function() { return `);
		this.compile(op.expr, frame);
		this._emit('; }');
	}
	this._emit(')');
};
// Nunjucks leaves out the commas between a test's arguments: {{ x is match('gi', ignorecase=true) }}.
const compileIs = truthCompiler.compileIs as (this: TruthCompiler, node: AstNode, frame: unknown) => void;
truthCompiler.compileIs = function (this: TruthCompiler, node: AstNode, frame: unknown) {
	const { name, args } = node.right as { name?: { value: unknown }; args?: unknown };
	if (!name || !args) return compileIs.call(this, node, frame);
	this._emit(`env.getTest(${JSON.stringify(String(name.value))}).call(context, `);
	this.compile(node.left, frame);
	this._compileAggregate(args, frame, ', ', ') === true');
};
truthCompiler.compileConcat = function (this: TruthCompiler, node: AstNode, frame: unknown) {
	this._emit('runtime.pyConcat(');
	this.compile(node.left, frame);
	this._emit(', ');
	this.compile(node.right, frame);
	this._emit(')');
};

// {% for x in items if x.enabled %}: Jinja2 leaves out the items the condition rejects before
// the loop starts, so loop.index, loop.length and {% else %} count only the items kept. Nunjucks
// has no such syntax: it reads "items if x.enabled" as an inline if, which loops over nothing
// when the condition is false. The parser patch takes that inline if (one without "else", which
// Jinja2 does not allow in a for loop's list) as the loop's condition instead.
const parserProto = (nunjucks as unknown as { parser: { Parser: { prototype: Record<string, unknown> } } }).parser.Parser.prototype;
const parseFor = parserProto.parseFor as (this: unknown) => AstNode;
parserProto.parseFor = function (this: unknown) {
	const node = parseFor.call(this);
	const arr = node.arr as AstNode;
	if (node.typename === 'For' && arr instanceof nodes.InlineIf && arr.else_ === null) {
		node.loopCondition = arr.cond;
		node.arr = arr.body;
	}
	return node;
};

// The items a loop condition keeps: from a list, the items; from a mapping, the keys and values.
runtime.loopFilter = (items, test) => {
	const keep = test as (a: unknown, b: unknown, mapping: boolean) => unknown;
	if (Array.isArray(items)) return items.filter((item) => pyTruth(keep(item, undefined, false)));
	if (typeof items === 'object' && items !== null && !(items instanceof String))
		return Object.fromEntries(Object.entries(items).filter(([key, value]) => pyTruth(keep(key, value, true))));
	return items;
};

const compileFor = truthCompiler.compileFor as (this: TruthCompiler, node: AstNode, frame: unknown) => void;
truthCompiler.compileFor = function (this: TruthCompiler, node: AstNode, frame: unknown) {
	if (!node.loopCondition) return compileFor.call(this, node, frame);
	const arr = node.arr as AstNode;
	node.arr = Object.assign(new LoopFilter(arr.lineno, arr.colno), { target: arr, cond: node.loopCondition, names: node.name });
	try {
		compileFor.call(this, node, frame);
	} finally {
		node.arr = arr;
	}
};
// runtime.loopFilter(items, function(a, b, mapping) { var x = ...; return <condition>; }), with
// the loop's names bound in the compiler's frame to the function's variables, as the loop binds them.
truthCompiler.compileLoopFilter = function (this: TruthCompiler, node: AstNode, frame: { push(): { set(name: string, id: string): void } }) {
	const [a, b, mapping] = [this._tmpid(), this._tmpid(), this._tmpid()];
	this._emit('runtime.loopFilter(');
	this._compileExpression(node.target, frame);
	this._emit(`, function(${a}, ${b}, ${mapping}) { `);
	const inner = frame.push();
	const names = node.names as AstNode;
	if (names.typename === 'Array') {
		(names.children as AstNode[]).forEach((child, u) => {
			const id = this._tmpid();
			this._emit(`var ${id} = ${mapping} ? ${u === 0 ? a : u === 1 ? b : 'undefined'} : ${a}[${u}]; `);
			inner.set(String(child.value), id);
		});
	} else {
		inner.set(String(names.value), a);
	}
	this._emit('return ');
	this._compileExpression(node.cond, inner);
	this._emit('; })');
};

function environment(options: RenderOptions) {
	// No loader, so {% include %}, {% import %} and {% extends %} cannot read anything.
	// Configs are not HTML, so nothing is escaped; whatever shows the output must treat it as text.
	const env = new nunjucks.Environment(null, {
		autoescape: false,
		throwOnUndefined: true,
		trimBlocks: options.trimBlocks,
		lstripBlocks: options.lstripBlocks,
	});
	for (const [name, filter] of Object.entries({ ...commonFilters, ...networkFilters })) {
		env.addFilter(name, filter as (...args: unknown[]) => unknown);
	}
	installJinja(env);
	return env;
}

// --- Devices

interface Device {
	name: string;
	vars: Record<string, unknown>;
}

const isMapping = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

function devicesOf(data: Record<string, unknown>, key: string): Device[] | string {
	const list = data[key];
	if (list === undefined) return `There is no "${key}" in the variables to render one file per device from.`;

	let devices: Device[];
	if (Array.isArray(list)) {
		const bad = list.findIndex((item) => !isMapping(item));
		if (bad >= 0) return `Item ${bad + 1} of "${key}" is not a mapping. Each device needs its own variables, such as "hostname: sw1".`;
		devices = list.map((vars: Record<string, unknown>, i) => {
			const name = [vars.hostname, vars.inventory_hostname, vars.name].find((v) => typeof v === 'string' || typeof v === 'number');
			return { name: name === undefined ? `device-${i + 1}` : String(name), vars };
		});
	} else if (isMapping(list)) {
		const bad = Object.entries(list).find(([, vars]) => !isMapping(vars));
		if (bad) return `"${key}.${bad[0]}" is not a mapping. Each device needs its own variables.`;
		devices = Object.entries(list).map(([name, vars]) => ({ name, vars: vars as Record<string, unknown> }));
	} else {
		return `"${key}" must be a list of devices, or a mapping of device names to their variables.`;
	}

	if (devices.length === 0) return `"${key}" has no devices in it.`;
	if (devices.length > MAX_DEVICES) return `"${key}" has ${devices.length} devices; the limit is ${MAX_DEVICES}.`;

	// Two devices with the same name would overwrite each other's file.
	const seen = new Map<string, number>();
	for (const device of devices) {
		const n = (seen.get(device.name) ?? 0) + 1;
		seen.set(device.name, n);
		if (n > 1) device.name = `${device.name} (${n})`;
	}
	return devices;
}

// --- Errors

// Nunjucks puts the place in the message: "(unknown path) [Line 3, Column 5]\n  Error: ...".
export function templateError(error: unknown): { message: string; position?: Position } {
	const raw = error instanceof Error ? error.message : String(error);
	const at = raw.match(/\[Line (\d+)(?:, Column (\d+))?\]/);
	const message =
		raw
			.split('\n')
			.map((line) =>
				line
					.replace(/\(unknown path\)(\s*\[Line \d+(, Column \d+)?\])?/g, '')
					.replace(/^\s*(Template render error:|Error:|TypeError:)\s*/g, '')
					.trim(),
			)
			.filter(Boolean)
			.at(-1) ?? 'The template could not be rendered.';
	return {
		message: friendly(message),
		position: at ? { line: +at[1], column: at[2] ? +at[2] : undefined } : undefined,
	};
}

function friendly(message: string) {
	const call = message.match(/^Unable to call `(.+)`, which is undefined or falsey$/);
	if (call) {
		const name = call[1].replace(/\["([^"]+)"\]/g, '.$1');
		return `${name} is not a function or method that exists here. The playground supports the Python string, list and dict methods most templates use, but not all of them.`;
	}
	const filter = message.match(/^filter not found: (\w+)$/);
	if (filter) return `There is no filter called "${filter[1]}" in the playground.`;
	if (/^template not found/.test(message)) return 'Templates cannot include, import or extend other templates in the playground yet.';
	return capital(message);
}

// --- Render

export function render(request: RenderRequest): RenderResult {
	const options = { ...DEFAULT_OPTIONS, ...request.options };
	const parsed = parseVariables(request.variables, request.format ?? 'auto');
	const format = parsed.format;
	if (!parsed.ok) return { ok: false, format, error: { source: 'variables', message: parsed.message, position: parsed.position } };

	let devices: Device[] | null = null;
	if (request.deviceKey) {
		const found = devicesOf(parsed.data, request.deviceKey);
		if (typeof found === 'string') return { ok: false, format, error: { source: 'variables', message: found } };
		devices = found;
	}

	const env = environment(options);
	let template: nunjucks.Template;
	try {
		template = new nunjucks.Template(request.template, env, undefined, true);
	} catch (error) {
		return { ok: false, format, error: { source: 'template', ...templateError(error) } };
	}

	strict = options.strict;
	const outputs: Output[] = [];
	let total = 0;
	for (const device of devices ?? [{ name: 'output', vars: {} }]) {
		// Each render gets its own copy, so a template that changes a list with .append() does
		// not change what the next device sees.
		const context = structuredClone(
			devices ? { ...parsed.data, ...device.vars, inventory_hostname: device.name } : parsed.data,
		);
		try {
			const text = template.render(context);
			total += text.length;
			if (total > MAX_OUTPUT) {
				return { ok: false, format, error: { source: 'template', message: `The output is over ${MAX_OUTPUT / 1_000_000} million characters, which is more than the playground handles.` } };
			}
			outputs.push({ name: device.name, text });
		} catch (error) {
			return { ok: false, format, error: { source: 'template', ...templateError(error), device: devices ? device.name : undefined } };
		}
	}
	return { ok: true, format, outputs };
}
