// The words the link config checker's page prints for its results, and the same as plain text. Kept
// out of the page's script so the tests can check them.
import type { Cell, Result, Row, Section } from './result';

export const RESULT_LABELS: Record<Result, string> = { fault: 'Mismatch', warning: 'Check', unknown: 'Cannot tell', same: 'Fits' };

export const NO_MISMATCH = 'Every setting this tool compares fits between the two ends, as far as the pastes show.';

const ORDER: Result[] = ['fault', 'warning', 'unknown'];

export interface Found {
	section: string;
	row: Row;
}

// What needs a look, the mismatches first and then in the order of the sections.
export function problems(sections: Section[]): Found[] {
	const all = sections.flatMap((s) => s.rows.map((row) => ({ section: s.title, row })));
	return ORDER.flatMap((result) => all.filter((f) => f.row.result === result));
}

export const count = (sections: Section[], result?: Result) => sections.flatMap((s) => s.rows).filter((r) => !result || r.result === result).length;

export const cellText = (c: Cell) => (c.line === undefined ? c.text : `${c.text} (line ${c.line})`);

// Everything that needs a look as plain text, for a ticket or the engineer at the other end.
export function problemsText(sections: Section[], a: string, b: string): string {
	const found = problems(sections);
	if (!found.length) return `${a} to ${b}: ${NO_MISMATCH}`;
	const side = (name: string, c: Cell) => (c.text ? [`  ${name}: ${cellText(c)}`] : []);
	return [`${a} to ${b}`, ...found.flatMap(({ section, row }) => ['', `${RESULT_LABELS[row.result]}: ${section}, ${row.setting}`, ...side(a, row.a), ...side(b, row.b), `  ${row.message}`])].join('\n');
}
