// The preview image for each tool, shown when a link to it is shared: the tool's title, its
// description and its group from src/data/tools.ts, and where it runs. Drawn at build time by
// src/pages/og/[tool].png.ts with satori (layout to SVG) and resvg (SVG to PNG). Pages that are
// not tools share one card for the site, drawn the same way as /og.png (src/pages/og.png.ts).
// Tests: tests/og.test.ts.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';
import { SITE_DOMAIN, SITE_NAME } from '../consts';
import { type Tool, toolGroups } from '../data/tools';

export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

// The longest title, description and "Queries …" label the layout has been checked with; the
// tests keep every tool within them, so no text runs off the card.
export const MAX_TITLE = 34;
export const MAX_TEXT = 170;
export const MAX_WHERE = 60;

export const slugOf = (tool: Tool) => tool.href.replace(/^\/tools\/|\/$/g, '');
export const ogPath = (tool: Tool) => `/og/${slugOf(tool)}.png`;
export const groupOf = (tool: Tool) => toolGroups.find((group) => group.tools.some((t) => t.href === tool.href))!.title;
export const whereOf = (tool: Tool) => (tool.lookup ? `Queries ${tool.lookup}` : 'Runs in your browser');
export const ogAlt = (tool: Tool) => `${tool.title}: ${tool.text}`;

// The site's colors (src/styles/global.css, dark theme), exported for the tests.
export const OG_COLORS = { bg: '#171b19', text: '#e4e7e3', muted: '#a6aca8', faint: '#8f9591', rule: '#2e3431', accent: '#6cc6a0', led: '#45b886' };
const { bg: BG, text: TEXT, muted: MUTED, faint: FAINT, rule: RULE, accent: ACCENT, led: LED } = OG_COLORS;

const root = process.cwd();
const fontFile = (pkg: string, file: string) => readFileSync(join(root, 'node_modules', '@fontsource', pkg, 'files', file));
let fonts: Parameters<typeof satori>[1]['fonts'] | undefined;
const loadFonts = () =>
	(fonts ??= [
		{ name: 'Plex Sans', data: fontFile('ibm-plex-sans', 'ibm-plex-sans-latin-400-normal.woff'), weight: 400, style: 'normal' },
		{ name: 'Plex Sans', data: fontFile('ibm-plex-sans', 'ibm-plex-sans-latin-600-normal.woff'), weight: 600, style: 'normal' },
		{ name: 'Plex Mono', data: fontFile('ibm-plex-mono', 'ibm-plex-mono-latin-400-normal.woff'), weight: 400, style: 'normal' },
		{ name: 'Plex Mono', data: fontFile('ibm-plex-mono', 'ibm-plex-mono-latin-500-normal.woff'), weight: 500, style: 'normal' },
	]);

type Style = Record<string, string | number>;
interface Element {
	type: string;
	props: { style?: Style; children?: Child | Child[]; [key: string]: unknown };
}
type Child = Element | string;
const h = (type: string, style: Style, ...children: Child[]): Element => ({ type, props: { style, children: children.length === 1 ? children[0] : children } });

// The logo as the header draws it (src/components/Header.astro): the name, a fainter "#", and a
// block 0.6em wide from 0.9em above the baseline to 0.2em below, 0.12em after the "#". At line
// height 1, Plex Mono's baseline (ascent 1.025em, descent 0.275em) sits 0.125em above the text's
// box, so the block reaches 0.075em below it.
export const LOGO_SIZE = 34;
const logo = () =>
	h(
		'div',
		{ display: 'flex', alignItems: 'flex-end', fontFamily: 'Plex Mono', fontWeight: 500, fontSize: LOGO_SIZE, lineHeight: 1 },
		h('span', {}, SITE_NAME.toLowerCase().replace(/\s+/g, '')),
		h('span', { color: FAINT }, '#'),
		h('div', { width: 0.6 * LOGO_SIZE, height: 1.1 * LOGO_SIZE, marginLeft: 0.12 * LOGO_SIZE, marginBottom: -0.075 * LOGO_SIZE, background: LED }, ''),
	);
// The domain in the footer, plain: the logo above already carries the green.
const domain = () => h('div', { display: 'flex', fontFamily: 'Plex Mono', fontSize: 28, color: MUTED }, SITE_DOMAIN);
// A tool's group as the tools index writes it: a config comment, "! Routing and security".
export const groupLine = (tool: Tool) => `! ${groupOf(tool)}`;

export function cardOf(tool: Tool): Element {
	const local = !tool.lookup;
	return h(
		'div',
		{ width: OG_WIDTH, height: OG_HEIGHT, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', padding: '72px 100px 64px', background: BG, color: TEXT, fontFamily: 'Plex Sans' },
		logo(),
		h(
			'div',
			// Fills the space between the top line and the footer, with the text at its bottom.
			{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', flexGrow: 1, flexShrink: 1, minHeight: 0 },
			h('div', { fontFamily: 'Plex Mono', fontSize: 26, color: FAINT, marginBottom: 20 }, groupLine(tool)),
			h('div', { fontSize: tool.title.length > 26 ? 64 : 76, fontWeight: 600, lineHeight: 1.1, letterSpacing: -1 }, tool.title),
			h('div', { fontSize: 30, lineHeight: 1.45, color: MUTED, marginTop: 24, maxWidth: 960 }, tool.text),
		),
		h('div', { display: 'flex', flexShrink: 0, height: 1, background: RULE, marginTop: 44, marginBottom: 30 }, ''),
		h(
			'div',
			{ display: 'flex', flexShrink: 0, justifyContent: 'space-between', alignItems: 'center', fontSize: 26 },
			domain(),
			h(
				'div',
				{ display: 'flex', alignItems: 'center', gap: 12, color: local ? ACCENT : MUTED },
				h('div', { width: 10, height: 10, borderRadius: 5, background: local ? LED : '#737974' }, ''),
				whereOf(tool),
			),
		),
	);
}

// The card drawn as pixels; the tests look at them to check every part is on the card.
export async function renderTool(tool: Tool) {
	// satori takes the same plain objects React would build; its types ask for a ReactNode.
	return render(cardOf(tool));
}

// The card for every page that is not a tool: the home page's headline and what the tools cover.
export const SITE_HEADLINE = 'A workbench for network engineers';
// Where the headline breaks on the card: as on the home page, after “for”, so “network engineers” stays together.
const HEADLINE_BREAK = 'A workbench for ';
export const SITE_TEXT = 'ACL and prefix-list analysis, BGP route policy and best path, config audit and remediation, plus everyday calculators and lookups.';
export const SITE_ALT = `${SITE_NAME}: ${SITE_HEADLINE.toLowerCase()}. ${SITE_TEXT}`;

export function siteCard(): Element {
	return h(
		'div',
		{ width: OG_WIDTH, height: OG_HEIGHT, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', padding: '72px 100px 64px', background: BG, color: TEXT, fontFamily: 'Plex Sans' },
		logo(),
		h(
			'div',
			{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', flexGrow: 1, flexShrink: 1, minHeight: 0 },
			h(
				'div',
				{ display: 'flex', flexDirection: 'column', fontSize: 76, fontWeight: 600, lineHeight: 1.1, letterSpacing: -1 },
				h('div', {}, HEADLINE_BREAK.trim()),
				h('div', {}, SITE_HEADLINE.slice(HEADLINE_BREAK.length)),
			),
			h('div', { fontSize: 30, lineHeight: 1.45, color: MUTED, marginTop: 24, maxWidth: 960 }, SITE_TEXT),
		),
		h('div', { display: 'flex', flexShrink: 0, height: 1, background: RULE, marginTop: 44, marginBottom: 30 }, ''),
		h('div', { display: 'flex', flexShrink: 0, justifyContent: 'space-between', alignItems: 'center', fontSize: 26 }, domain(), h('div', { color: MUTED }, 'For engineers, operators and students')),
	);
}

const render = async (card: Element) => {
	const svg = await satori(card as unknown as Parameters<typeof satori>[0], { width: OG_WIDTH, height: OG_HEIGHT, fonts: loadFonts() });
	return new Resvg(svg, { fitTo: { mode: 'width', value: OG_WIDTH } }).render();
};
export const renderSite = () => render(siteCard());
export const siteImage = async (): Promise<Uint8Array> => (await renderSite()).asPng();

export const toolImage = async (tool: Tool): Promise<Uint8Array> => (await renderTool(tool)).asPng();
