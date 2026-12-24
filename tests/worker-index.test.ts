import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import worker from '../worker/index';

const longCache = 'public, max-age=31536000, immutable';
const serve = (status: number) =>
	worker.fetch(new Request('https://networkbench.net/_astro/tool.abc123.js'), {
		ASSETS: { fetch: async () => new Response('body', { status, headers: { 'Cache-Control': longCache, 'X-Frame-Options': 'DENY' } }) },
	});

describe('static files through the Worker', () => {
	// Issue 32: a 404 stored for a year left a tool without its script.
	it('tells the browser not to store a missing file, and keeps the other headers', async () => {
		const response = await serve(404);
		expect(response.status).toBe(404);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(response.headers.get('x-frame-options')).toBe('DENY');
		expect(await response.text()).toBe('body');
	});

	it('leaves a file that exists as it is', async () => {
		expect((await serve(200)).headers.get('cache-control')).toBe(longCache);
	});

	// With run_worker_first set, Cloudflare answers a missing script itself and the fix never runs.
	it('reach the Worker when missing', () => {
		expect(readFileSync('wrangler.jsonc', 'utf8')).not.toMatch(/"run_worker_first"\s*:/);
	});
});
