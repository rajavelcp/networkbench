// The colour tokens in src/styles/global.css keep the contrast AGENTS.md promises, in both
// themes, so a change to a background or a token cannot lower it unnoticed.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../src/styles/global.css', import.meta.url), 'utf8');

const tokensIn = (selector: string) => {
	const start = css.indexOf(`${selector} {`);
	const block = css.slice(start, css.indexOf('}', start));
	return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]));
};
const light = tokensIn(':root');
const dark = tokensIn(":root[data-theme='dark']");
const darkForSystem = tokensIn(":root:not([data-theme='light'])");

// WCAG 2.2 relative luminance and contrast ratio.
const luminance = (hex: string) => {
	const [r, g, b] = [1, 3, 5].map((i) => {
		const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
};

// color-mix(in srgb, over percent%, under).
const mix = (over: string, percent: number, under: string) =>
	`#${[1, 3, 5].map((i) => Math.round((Number.parseInt(over.slice(i, i + 2), 16) * percent + Number.parseInt(under.slice(i, i + 2), 16) * (100 - percent)) / 100).toString(16).padStart(2, '0')).join('')}`;

const rules: [string[], string[], number][] = [
	// Text, on the page and code backgrounds.
	[['text', 'muted', 'faint', 'accent', 'warn', 'bad'], ['bg', 'code-bg'], 4.5],
	// Marks and field edges (WCAG 1.4.11).
	[['field-edge', 'mark-warn', 'mark-bad'], ['bg', 'code-bg'], 3],
	// The logo's block and the current page's underline in the header, on the page.
	[['led'], ['bg'], 3],
];

describe('colour tokens', () => {
	it('are the same in the dark theme chosen by the system and by the toggle', () => {
		expect(Object.keys(dark).length).toBeGreaterThan(10);
		expect(darkForSystem).toEqual(dark);
	});

	// Read from the page, so a stronger tint there fails here.
	it('keep line numbers readable on the added and removed lines of the compare tool', () => {
		const page = readFileSync(new URL('../src/pages/tools/diff.astro', import.meta.url), 'utf8');
		const tint = (name: string) => Number(page.match(new RegExp(`diff tr\\.${name} td\\)[^}]*var\\(--${name}\\) (\\d+)%, var\\(--bg\\)`))![1]);
		for (const theme of [light, dark])
			for (const [token, percent] of [['led', tint('add')], ['tint-bad', tint('del')]] as const)
				expect(ratio(theme.muted, mix(theme[token] ?? light[token], percent, theme.bg)), `--muted on --${token} at ${percent}%`).toBeGreaterThanOrEqual(4.5);
	});

	for (const [name, theme] of [
		['light', light],
		['dark', dark],
	] as const) {
		it(`keep their contrast in the ${name} theme`, () => {
			for (const [colors, backgrounds, min] of rules)
				for (const color of colors)
					for (const background of backgrounds) {
						expect(theme[color], `--${color}`).toBeDefined();
						expect(ratio(theme[color], theme[background]), `--${color} on --${background}`).toBeGreaterThanOrEqual(min);
					}
		});
	}
});
