import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// public/_headers, which Cloudflare applies to the static files: each path pattern with its
// headers, comments left out.
const rules = new Map<string, Map<string, string>>();
let current: Map<string, string> | undefined;
for (const line of readFileSync('public/_headers', 'utf8').split('\n')) {
	if (!line.trim() || line.trim().startsWith('#')) continue;
	if (!/^\s/.test(line)) rules.set(line.trim(), (current = new Map()));
	else {
		const [name, ...value] = line.trim().split(':');
		current!.set(name.toLowerCase(), value.join(':').trim());
	}
}

describe('response headers', () => {
	const all = rules.get('/*')!;

	it('give every file the security headers', () => {
		expect(all.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
		expect(all.get('x-content-type-options')).toBe('nosniff');
		expect(all.get('x-frame-options')).toBe('DENY');
		expect(all.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
		expect(all.get('cross-origin-opener-policy')).toBe('same-origin');
	});

	it('turn off browser features no tool uses', () => {
		const features = all.get('permissions-policy')!.split(', ');
		for (const feature of ['camera', 'microphone', 'geolocation', 'payment', 'usb', 'serial', 'hid', 'bluetooth'])
			expect(features, feature).toContain(`${feature}=()`);
	});

	// The automation playground's worker runs pasted templates; this policy is what stops one
	// that escapes the sandbox from loading or contacting anything (src/lib/automation/lockdown.ts).
	it('keep Web Workers from loading or contacting anything', () => {
		expect(rules.get('/_astro/workers/*')?.get('content-security-policy')).toBe("default-src 'none'; script-src 'unsafe-eval'");
	});
});
