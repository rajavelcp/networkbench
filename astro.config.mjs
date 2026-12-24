// @ts-check

import sitemap from '@astrojs/sitemap';
import { defineConfig, fontProviders } from 'astro/config';
import cspHeaders from './src/integrations/csp-headers';

// https://astro.build/config
export default defineConfig({
	site: 'https://networkbench.net',
	compressHTML: false,
	// The page after the contact form is sent is not for search results (it has noindex too).
	// csp-headers copies each page's Content-Security-Policy into dist/_headers.
	integrations: [sitemap({ filter: (page) => !page.endsWith('/contact/sent/') }), cspHeaders()],
	vite: {
		worker: {
			// Web Workers go in their own folder, so public/_headers can give them a stricter
			// security policy than the pages have.
			rolldownOptions: { output: { entryFileNames: '_astro/workers/[name]-[hash].js' } },
		},
	},
	fonts: [
		{
			provider: fontProviders.google(),
			name: 'IBM Plex Sans',
			cssVariable: '--font-sans',
			weights: [400, 500, 600],
			styles: ['normal', 'italic'],
			subsets: ['latin'],
			fallbacks: ['system-ui', 'sans-serif'],
		},
		{
			provider: fontProviders.google(),
			name: 'IBM Plex Mono',
			cssVariable: '--font-mono',
			weights: [400, 500],
			styles: ['normal'],
			subsets: ['latin'],
			fallbacks: ['ui-monospace', 'monospace'],
		},
	],
});
