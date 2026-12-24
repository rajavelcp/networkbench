// Reads the variables for the automation playground: YAML or JSON text into a plain object.
// The YAML rules follow what Ansible (PyYAML) does where it matters for templates, so the same
// group_vars file behaves the same here.
import { CORE_SCHEMA, NOT_RESOLVED, YAMLException, defineScalarTag, dump, load, mergeTag } from 'js-yaml';
import { capital } from '../format';

export type Format = 'auto' | 'yaml' | 'json';

// Where a problem is, 1-based, as the editor shows it.
export interface Position {
	line: number;
	column?: number;
}

export type Parsed =
	| { ok: true; format: 'yaml' | 'json'; data: Record<string, unknown> }
	| { ok: false; format: 'yaml' | 'json'; message: string; position?: Position };

// PyYAML reads these words as booleans, as YAML 1.1 does, so `shutdown: no` is false in Ansible.
// js-yaml's own YAML 1.1 schema goes further (y and n as booleans, MAC addresses as base-60
// numbers), which PyYAML does not do, so only the booleans are borrowed.
const TRUE = ['true', 'True', 'TRUE', 'yes', 'Yes', 'YES', 'on', 'On', 'ON'];
const FALSE = ['false', 'False', 'FALSE', 'no', 'No', 'NO', 'off', 'Off', 'OFF'];

const boolTag = defineScalarTag('tag:yaml.org,2002:bool', {
	implicit: true,
	implicitFirstChars: ['t', 'T', 'f', 'F', 'y', 'Y', 'n', 'N', 'o', 'O'],
	resolve: (source: string) => (TRUE.includes(source) ? true : FALSE.includes(source) ? false : NOT_RESOLVED),
	identify: (value: unknown) => typeof value === 'boolean',
	represent: (value: unknown) => (value ? 'true' : 'false'),
});

// "<<: *defaults" merge keys are common in group_vars, so they are on. js-yaml limits aliases,
// depth and merge keys by default, which stops the usual "billion laughs" inputs.
const SCHEMA = CORE_SCHEMA.withTags(mergeTag, boolTag);

export function detectFormat(text: string): 'yaml' | 'json' {
	return /^\s*[{[]/.test(text) ? 'json' : 'yaml';
}

export function parseVariables(text: string, format: Format = 'auto'): Parsed {
	const actual = format === 'auto' ? detectFormat(text) : format;
	// js-yaml refuses an empty document, but an empty file, or one with only comments, simply
	// means no variables. Read line by line: one expression over the whole text took seconds on a
	// few dozen blank lines.
	if (text.split(/\r\n?|\n/).every((line) => /^\s*(#|$)/.test(line))) return { ok: true, format: actual, data: {} };
	let data: unknown;
	try {
		data = actual === 'json' ? (text.trim() ? JSON.parse(text) : {}) : load(text, { schema: SCHEMA });
	} catch (error) {
		return { ok: false, format: actual, ...describe(error, text) };
	}

	// An empty file, or one with only comments, is no variables at all.
	if (data === null || data === undefined) data = {};
	if (typeof data !== 'object' || Array.isArray(data)) {
		const found = Array.isArray(data) ? 'a list' : `a single ${typeof data}`;
		return {
			ok: false,
			format: actual,
			message: `The variables must be a mapping of names to values, such as "hostname: sw1", but this is ${found}.`,
		};
	}
	return { ok: true, format: actual, data: data as Record<string, unknown> };
}

function describe(error: unknown, text: string): { message: string; position?: Position } {
	if (error instanceof YAMLException) {
		const mark = error.mark;
		return {
			message: capital(error.reason),
			position: mark ? { line: mark.line + 1, column: mark.column + 1 } : undefined,
		};
	}
	const message = error instanceof Error ? error.message : String(error);
	// V8 says "... (line 3 column 5)", older engines only "at position 42".
	const lineColumn = message.match(/line (\d+) column (\d+)/);
	if (lineColumn) return { message: cleanJsonMessage(message), position: { line: +lineColumn[1], column: +lineColumn[2] } };
	const at = message.match(/position (\d+)/);
	if (at) return { message: cleanJsonMessage(message), position: positionOf(text, +at[1]) };
	return { message: cleanJsonMessage(message) };
}

const cleanJsonMessage = (message: string) => message.replace(/\s*\(line \d+ column \d+\)/, '').replace(/ in JSON at position \d+/, '');

export function positionOf(text: string, offset: number): Position {
	const before = text.slice(0, offset).split('\n');
	return { line: before.length, column: before.at(-1)!.length + 1 };
}

// For the from_yaml filter: any YAML value, not only a mapping.
export const loadYaml = (text: string) => load(text, { schema: SCHEMA });

// For the to_yaml filters: the same schema, so booleans and merge keys round-trip.
export const toYaml = (value: unknown, indent = 2) =>
	dump(value, { schema: SCHEMA, indent, noRefs: true, skipInvalid: true });
