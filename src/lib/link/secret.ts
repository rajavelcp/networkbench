// Whether two passwords or keys in a configuration are the same. They are compared here and never
// shown: a result only says that they match, differ or cannot be compared.
//
// Type 0 is plain text. Type 7 is Cisco's reversible scrambling, with a random start, so two
// different strings can hold one password: both are read back before they are compared. Any other
// type is encrypted for its own device and cannot be compared here, unless the strings are equal.

const TYPE7 = 'dsfd;kfoA,.iyewrkldJKDHSUBsgvca69834ncxv9873254k;fg87';

function fromType7(text: string): string | null {
	if (!/^\d\d([\da-f]{2})+$/i.test(text)) return null;
	const start = Number(text.slice(0, 2));
	let out = '';
	for (let i = 2, n = 0; i < text.length; i += 2, n++) out += String.fromCharCode(Number.parseInt(text.slice(i, i + 2), 16) ^ TYPE7.charCodeAt((start + n) % TYPE7.length));
	return out;
}

// "7 0822455D0A16" or "cisco", as it stands after the command.
function read(text: string): { plain: string | null; raw: string } {
	const m = /^(\d) (\S+)/.exec(text);
	if (!m) return { plain: text.trim(), raw: text.trim() };
	if (m[1] === '0') return { plain: m[2], raw: m[2] };
	return { plain: m[1] === '7' ? fromType7(m[2]) : null, raw: `${m[1]} ${m[2]}` };
}

export function sameSecret(a: string, b: string): boolean | null {
	const [x, y] = [read(a), read(b)];
	if (x.plain !== null && y.plain !== null) return x.plain === y.plain;
	return x.raw === y.raw ? true : null;
}

// A line as it may be shown or copied, without the secret it holds.
export const masked = (text: string) => text.replace(/\b((?:password|secret|authentication(?: text)?|community|key|key-string|authentication-key|md5|sha1|sha256)(?: \d)?) \S+.*$/i, '$1 …');
