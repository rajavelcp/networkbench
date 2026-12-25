// The Content-Security-Policy for every page. All pages get the same policy; only connect-src
// and form-action differ. A page that runs only in the browser may connect to this site alone
// (Base.astro gives it LOCAL_ONLY_CSP unless it passes its own). A tool that queries outside
// services lists them in `connect` in src/data/tools.ts, and the browser refuses every other
// host, including the targets of redirects. The contact page may also reach Web3Forms, and the
// home page, the tools index and the list of vendor CVEs may fetch that list's file.
//
// The rest of the policy keeps scripts, images and fonts to this site, so nothing else can be
// loaded to carry data out. Inline scripts are allowed because Astro inlines small ones, and
// the theme script is inline.
//
// The policy goes into each page's <meta> tag (BaseHead.astro), and the build copies it from
// there into dist/_headers as a response header (src/lib/csp-headers.ts).

import { CVE_FEED_ORIGIN } from './cve-feed';

// `formAction` lists where forms may be sent; by default nowhere, as the tools' forms are
// handled by their scripts.
export function cspFor(connect: readonly string[] = [], formAction: readonly string[] = []): string {
	return [
		"default-src 'self'",
		"script-src 'self' 'unsafe-inline'",
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data: blob:",
		"font-src 'self'",
		["connect-src 'self'", ...connect].join(' '),
		"worker-src 'self' blob:",
		"object-src 'none'",
		"base-uri 'self'",
		`form-action ${formAction.length ? formAction.join(' ') : "'none'"}`,
	].join('; ');
}

// The contact form's script sends the message to Web3Forms with fetch. Without JavaScript the
// form posts there itself, and Web3Forms redirects back to /contact/sent/, so the form may also
// go to this site: browsers apply form-action to that redirect too.
const WEB3FORMS = 'https://api.web3forms.com';
export const CONTACT_CSP = cspFor([WEB3FORMS], ["'self'", WEB3FORMS]);

// The pages that fetch the public file of network vendor CVEs (src/lib/cve-feed.ts): the home page
// and the tools index, for the line with the newest one, and the list page.
export const CVE_FEED_CSP = cspFor([CVE_FEED_ORIGIN]);

// Whether a connect list lets the page reach a URL on another site, as the browser decides it
// for the forms used here: "https:" (any https host), "https://host" (that host, default port)
// and "https://*.domain" (any host under domain, but not domain itself).
export function allows(connect: readonly string[], target: string): boolean {
	const url = new URL(target);
	if (url.protocol !== 'https:' || url.port) return false;
	return connect.some((source) => {
		if (source === 'https:') return true;
		const match = /^https:\/\/(\*\.)?([a-z0-9.-]+)$/.exec(source);
		if (!match) throw new Error(`Unsupported connect source: ${source}`);
		const [, wildcard, host] = match;
		return wildcard ? url.hostname.endsWith(`.${host}`) : url.hostname === host;
	});
}
