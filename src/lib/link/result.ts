// What a comparison of the two ends of a link gives: a row for each setting, in sections.

import type { Value } from './read';

// "unknown": the pastes do not hold what decides it, or the documents read do not say.
// "same" also covers settings that differ and still work together, which the message then says.
export type Result = 'fault' | 'warning' | 'unknown' | 'same';

export interface Cell {
	text: string;
	line?: number;
}

export interface Row {
	setting: string;
	a: Cell;
	b: Cell;
	result: Result;
	message: string;
}

export interface Section {
	title: string;
	rows: Row[];
}

// "9216", or "1500 (default)" when no line sets it.
export function cell<T>(v: Value<T> | null | undefined, show: (value: T) => string = String, missing = 'not set'): Cell {
	if (!v) return { text: missing };
	return v.line === undefined ? { text: `${show(v.value)} (default)` } : { text: show(v.value), line: v.line };
}

// A section being filled: a row a call.
export class Rows {
	readonly rows: Row[] = [];
	constructor(readonly title: string) {}
	add(setting: string, a: Cell, b: Cell, result: Result, message = '') {
		this.rows.push({ setting, a, b, result, message });
	}
	// A row for a setting the two ends must share.
	same(setting: string, a: Cell, b: Cell, equal: boolean, message: string, result: Result = 'fault') {
		this.add(setting, a, b, equal ? 'same' : result, equal ? '' : message);
	}
}
