// After the build, adds each page's Content-Security-Policy to dist/_headers as a response
// header (src/lib/csp-headers.ts says why and how). A page without a policy fails the build.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AstroIntegration } from 'astro';
import { type Page, pagePath, policyIn, withPageRules } from '../lib/csp-headers';

function htmlFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return htmlFiles(path);
		return entry.name.endsWith('.html') ? [path] : [];
	});
}

export default function cspHeaders(): AstroIntegration {
	return {
		name: 'csp-headers',
		hooks: {
			'astro:build:done': ({ dir, logger }) => {
				const root = fileURLToPath(dir);
				const pages: Page[] = [];
				for (const file of htmlFiles(root)) {
					const name = relative(root, file);
					const policy = policyIn(readFileSync(file, 'utf8'));
					if (!policy) throw new Error(`${name} has no Content-Security-Policy`);
					const path = pagePath(name);
					if (path) pages.push({ path, policy });
				}
				const headers = join(root, '_headers');
				writeFileSync(headers, withPageRules(readFileSync(headers, 'utf8'), pages));
				logger.info(`Content-Security-Policy headers for ${pages.length} pages`);
			},
		},
	};
}
