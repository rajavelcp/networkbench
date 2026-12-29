import { describe, expect, it } from 'vitest';
import { NEXT } from '../src/data/next';
import { findTool } from '../src/data/tools';

describe('the line on the next tool', () => {
	it('is on a tool that exists, and leads to others that do', () => {
		for (const [href, line] of Object.entries(NEXT)) {
			expect(findTool(href), href).toBeDefined();
			const links = [...line.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
			expect(links.length, href).toBeGreaterThan(0);
			for (const link of links) {
				expect(findTool(link), `${href} to ${link}`).toBeDefined();
				expect(link).not.toBe(href);
			}
		}
	});
});
