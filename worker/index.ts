// The site's Worker. Static files come from the Astro build in dist/ (the ASSETS binding);
// a file that exists is served without this code. Everything else a page asks for, /api/dns
// included, comes here (wrangler.jsonc; tests: tests/worker-index.test.ts).
import { handleDns } from './dns';

interface Env {
	ASSETS: { fetch(request: Request): Promise<Response> };
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const { pathname } = new URL(request.url);
		if (pathname === '/api/dns') return handleDns(request);
		const response = await env.ASSETS.fetch(request);
		if (response.status < 400) return response;
		// While a deploy spreads, a new page can ask a location still on the old version for its
		// script. public/_headers gives that 404 the one-year cache time of /_astro/ too, and the
		// browser would then keep the tool broken: tell it not to store the answer.
		const headers = new Headers(response.headers);
		headers.set('Cache-Control', 'no-store');
		return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
	},
};
