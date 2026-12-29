import { describe, expect, it } from 'vitest';
import { worthAsking } from '../src/lib/keep-text';
import { Sanitizer, DEFAULTS } from '../src/lib/sanitize/sanitize';
import { SANITIZE_SAMPLES } from '../src/lib/sanitize/examples';
import { unrecognized } from '../src/lib/sanitize/recognized';

describe('the question before a paste is lost', () => {
	it('is asked for a paste, not for a line or two', () => {
		expect(worthAsking(['', ''])).toBe(false);
		expect(worthAsking(['10.0.0.0/24\n10.0.1.0/24\n'])).toBe(false);
		expect(worthAsking(['', 'interface Gi1\n ip address 10.0.0.1 255.255.255.0\n no shutdown'])).toBe(true);
		expect(worthAsking(['x'.repeat(201)])).toBe(true);
	});
});

describe('a paste the sanitizer does not recognize', () => {
	const is = (text: string) => unrecognized(new Sanitizer().run(text, DEFAULTS));
	it('is text with nothing of Cisco in it', () => {
		expect(is('hello world\nthis is not config')).toBe(true);
	});
	it('is never a configuration, however short', () => {
		for (const sample of SANITIZE_SAMPLES) expect(is(sample.config)).toBe(false);
		for (const text of ['no shutdown', 'username jsmith password 0 hunter2', 'interface Vlan10', 'hostname sw1', 'foo secret bar'])
			expect(is(text), text).toBe(false);
	});
});
