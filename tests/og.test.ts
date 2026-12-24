import { describe, expect, it } from 'vitest';
import { toolGroups } from '../src/data/tools';
import { MAX_TEXT, MAX_TITLE, MAX_WHERE, OG_COLORS, OG_HEIGHT, OG_WIDTH, groupLine, groupOf, ogAlt, ogPath, renderSite, renderTool, siteImage, slugOf, toolImage, whereOf } from '../src/lib/og';

const tools = toolGroups.flatMap((group) => group.tools);
const find = (href: string) => tools.find((t) => t.href === href)!;

describe('preview images', () => {
	it('have one path per tool, named after its page', () => {
		expect(ogPath(find('/tools/dns/'))).toBe('/og/dns.png');
		expect(slugOf(find('/tools/acl-analyzer/'))).toBe('acl-analyzer');
		expect(new Set(tools.map(ogPath)).size).toBe(tools.length);
	});

	it('keep every text within the lengths the layout was checked with', () => {
		for (const tool of tools) {
			expect(tool.title.length, `${tool.href} title`).toBeLessThanOrEqual(MAX_TITLE);
			expect(tool.text.length, `${tool.href} text`).toBeLessThanOrEqual(MAX_TEXT);
			expect(whereOf(tool).length, `${tool.href} label`).toBeLessThanOrEqual(MAX_WHERE);
			expect(groupLine(tool).length, `${tool.href} group`).toBeLessThanOrEqual(36);
		}
	});

	it('say where the tool runs and describe the card for screen readers', () => {
		expect(whereOf(find('/tools/subnet/'))).toBe('Runs in your browser');
		expect(whereOf(find('/tools/health/'))).toBe('Queries Cloudflare or Google DNS, IANA, RDAP and crt.sh');
		expect(groupOf(find('/tools/dns/'))).toBe('Domains and email');
		expect(groupLine(find('/tools/dns/'))).toBe('! Domains and email');
		expect(ogAlt(find('/tools/dns/'))).toBe(`DNS lookup: ${find('/tools/dns/').text}`);
	});

	it('draw the site card for pages that are not tools at the same size', async () => {
		const view = new DataView((await siteImage()).buffer);
		expect([view.getUint32(16), view.getUint32(20)]).toEqual([OG_WIDTH, OG_HEIGHT]);
	});

	it('are 1200 × 630 PNG files', async () => {
		const png = await toolImage(find('/tools/dns/'));
		expect([...png.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const view = new DataView(png.buffer, png.byteOffset);
		expect([view.getUint32(16), view.getUint32(20)]).toEqual([OG_WIDTH, OG_HEIGHT]);
	});

	// Looks at the pixels: the logo's block at the top, the divider line across the card, and the
	// domain under it, so a layout change that pushes the footer off the card fails here.
	it('draw every part inside the card, for the longest texts too', async () => {
		const longest = (key: 'title' | 'text') => tools.reduce((a, b) => (b[key].length > a[key].length ? b : a));
		const cards = [find('/tools/dns/'), longest('title'), longest('text')].map((tool) => ({ href: tool.href, draw: () => renderTool(tool) }));
		for (const tool of [...cards, { href: 'site card', draw: renderSite }]) {
			const image = await tool.draw();
			const { width, height } = image;
			const pixels = image.pixels;
			const near = (x: number, y: number, color: number) => {
				const i = (y * width + x) * 4;
				return Math.abs(pixels[i] - (color >> 16)) + Math.abs(pixels[i + 1] - ((color >> 8) & 255)) + Math.abs(pixels[i + 2] - (color & 255)) < 24;
			};
			const some = (x0: number, y0: number, x1: number, y1: number, color: number) => {
				for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (near(x, y, color)) return true;
				return false;
			};
			const hex = (color: string) => Number.parseInt(color.slice(1), 16);
			const [BG, TEXT, MUTED, RULE, LED] = [OG_COLORS.bg, OG_COLORS.text, OG_COLORS.muted, OG_COLORS.rule, OG_COLORS.led].map(hex);
			expect([width, height]).toEqual([OG_WIDTH, OG_HEIGHT]);
			expect(some(300, 60, 420, 130, LED), `${tool.href}: the logo's block`).toBe(true);
			// The divider: a row in the rule color from one side of the text column to the other.
			const divider = [...Array(height).keys()].find((y) => [100, 400, 700, 1099].every((x) => near(x, y, RULE)));
			expect(divider, `${tool.href}: divider`).toBeDefined();
			expect(divider!, `${tool.href}: divider above the footer`).toBeLessThan(height - 100);
			expect(some(300, divider! + 10, 420, height - 40, MUTED), `${tool.href}: the domain under the divider`).toBe(true);
			expect(some(0, height - 30, width, height, BG) && !some(0, height - 30, width, height, TEXT), `${tool.href}: empty bottom margin`).toBe(true);
		}
	});
});
