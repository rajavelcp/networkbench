import { describe, expect, it } from 'vitest';
import { daysLeft, MIN_DAYS_LEFT, securityTxt, VALID_DAYS } from '../src/lib/security-txt';

const built = new Date('2026-12-25T15:00:00.123Z');
const text = securityTxt(built);

describe('security.txt', () => {
	it('is the file RFC 9116 describes, with GitHub private reporting as the contact', () => {
		expect(text).toBe(`# Please report a security problem privately, not in a public issue.
Contact: https://github.com/rajavelcp/networkbench/security/advisories/new
Expires: 2027-06-23T15:00:00Z
Preferred-Languages: en
Canonical: https://networkbench.net/.well-known/security.txt
Policy: https://github.com/rajavelcp/networkbench/security/policy
`);
	});

	it('holds no email address', () => {
		expect(text).not.toMatch(/@|mailto:/);
	});

	it('expires in less than a year, and the weekly check warns before that', () => {
		expect(VALID_DAYS).toBeLessThan(365);
		expect(MIN_DAYS_LEFT).toBeLessThan(VALID_DAYS);
		expect(Math.round(daysLeft(text, built))).toBe(VALID_DAYS);
	});

	it('has no days left to read when the Expires line is missing, repeated or not a date', () => {
		expect(daysLeft('Contact: https://example.com', built)).toBeNaN();
		expect(daysLeft(`${text}Expires: 2027-01-01T00:00:00Z\n`, built)).toBeNaN();
		expect(daysLeft('Expires: soon', built)).toBeNaN();
	});
});
