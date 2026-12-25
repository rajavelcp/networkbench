// The text of /.well-known/security.txt (RFC 9116), which tells people where to report a security
// problem. The RFC wants an expiry date less than a year away, so the date is counted from the
// build: every deploy renews it, and the scheduled list updates deploy without anyone doing
// anything. The weekly live check (tests/hosts-live.test.ts) fails long before it runs out.
import { LINKS, SITE_DOMAIN } from '../consts';

const DAY = 24 * 60 * 60 * 1000;

export const SECURITY_TXT_URL = `https://${SITE_DOMAIN}/.well-known/security.txt`;
// How long a build's file is valid, and how much of that the weekly check wants to see left.
export const VALID_DAYS = 180;
export const MIN_DAYS_LEFT = 90;

export function securityTxt(built: Date): string {
	const expires = new Date(built.getTime() + VALID_DAYS * DAY);
	return [
		'# Please report a security problem privately, not in a public issue.',
		`Contact: ${LINKS.source}/security/advisories/new`,
		`Expires: ${expires.toISOString().replace(/\.\d+Z$/, 'Z')}`,
		'Preferred-Languages: en',
		`Canonical: ${SECURITY_TXT_URL}`,
		`Policy: ${LINKS.source}/security/policy`,
		'',
	].join('\n');
}

// Days until the file expires, or NaN if it does not have exactly one readable Expires line.
export function daysLeft(text: string, now: Date): number {
	const dates = [...text.matchAll(/^Expires: (.+)$/gm)];
	return dates.length === 1 ? (Date.parse(dates[0][1]) - now.getTime()) / DAY : NaN;
}
