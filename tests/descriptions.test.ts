import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SITE_DESCRIPTION } from '../src/consts';

// Search results cut a page's description at about 160 characters, so each one says what the page
// does within that (AGENTS.md, "Search and sharing"). The text on the page itself is not limited.
const MAX_DESCRIPTION = 160;

const pages = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? pages(join(dir, e.name)) : e.name.endsWith('.astro') ? [join(dir, e.name)] : [],
	);

describe('page descriptions', () => {
	const found = pages('src/pages').flatMap((file) =>
		[...readFileSync(file, 'utf8').matchAll(/\bdescription="([^"]*)"/g)].map((m) => ({ file, text: m[1] })),
	);

	it('finds the tool pages', () => {
		expect(found.filter((d) => d.file.includes('/tools/')).length).toBeGreaterThan(20);
	});

	it.each(found)('$file fits a search result', ({ text }) => {
		expect(text.length).toBeLessThanOrEqual(MAX_DESCRIPTION);
	});

	it('keeps the home page’s within it too', () => {
		expect(SITE_DESCRIPTION.length).toBeLessThanOrEqual(MAX_DESCRIPTION);
	});
});
