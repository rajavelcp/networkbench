// Cisco AS-path regular expressions, translated into JavaScript ones.
//
// Cisco's "Regular Expressions" appendix and the "Use Regular Expressions in BGP" TechNote define
// the syntax: . * + ? [ ] ^ $ | and parentheses work as usual, and the underscore matches a
// comma, a left or right brace, a left or right parenthesis, the start or end of the input, or a
// space. The expression matches anywhere in the AS path unless it is anchored with ^ or $.
//
// The AS path is matched as Cisco shows it: AS numbers separated by spaces, an AS_SET in braces
// with commas ({64512,64513}) and confederation segments in parentheses ((65010 65020)).
//
// Anything else (\d, {n,m} counts, lookarounds) is not in Cisco's documented syntax, so it is
// refused rather than given JavaScript's meaning.

const UNDERSCORE = '(?:^|$|[ ,{}()])';

export function compileAsPathRegex(source: string): RegExp | string {
	if (!source) return 'The regular expression is empty.';
	let out = '';
	let inBracket = false;
	for (let i = 0; i < source.length; i++) {
		const c = source[i];
		if (c === '\\') {
			const next = source[i + 1];
			if (next === undefined || /[0-9A-Za-z]/.test(next)) return `"\\${next ?? ''}" is not part of Cisco's documented regular expression syntax.`;
			out += `\\${next}`;
			i++;
			continue;
		}
		if (inBracket) {
			if (c === ']') inBracket = false;
			else if (!/[0-9^\- ]/.test(c)) return `"${c}" inside brackets is not part of Cisco's documented regular expression syntax.`;
			out += c;
			continue;
		}
		if (c === '[') {
			inBracket = true;
			out += c;
		} else if (c === '_') out += UNDERSCORE;
		else if (/[0-9 ^$.*+?|()]/.test(c)) out += c;
		else return `"${c}" is not part of Cisco's documented regular expression syntax.`;
	}
	if (inBracket) return 'A bracket is not closed.';
	if (source.includes('(?')) return 'Groups starting with "(?" are not part of Cisco\'s syntax.';
	try {
		return new RegExp(out);
	} catch {
		return `"${source}" is not a valid regular expression.`;
	}
}
