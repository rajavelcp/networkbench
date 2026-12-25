// One line of a prefix-list: "ip prefix-list NAME [seq N] permit|deny PREFIX [ge N] [le N]", or
// "eq N" for one length.
import { formatAddress, parseAddress } from '../ip';
import type { Action, Note, PrefixListEntry } from './model';
import { type Family, bitsOf, prefixPattern } from './space';
import { hostBits, isNumber, otherFamily } from './tokens';

export function readPrefixListLine(words: string[], line: number, text: string): { name: string; family: Family; entry: PrefixListEntry | null; seq: number | null } | null {
	const family: Family = words[0].toLowerCase() === 'ipv6' ? 6 : 4;
	const name = words[2];
	if (!name) return null;
	let i = 3;
	let seq: number | null = null;
	if (words[i]?.toLowerCase() === 'seq' && isNumber(words[i + 1])) {
		seq = Number(words[i + 1]);
		i += 2;
	}
	const action = words[i]?.toLowerCase();
	// "ip prefix-list NAME description ..." and other forms carry no entry.
	if (action !== 'permit' && action !== 'deny') return { name, family, entry: null, seq };
	const notes: Note[] = [];
	const bits = bitsOf(family);
	const base = { line, text, seq: seq ?? 0, action: action as Action, notes, network: 0n, length: 0, lo: 0, hi: 0 };
	// The router refuses these lines; "not understood" ones (mask, unknown words) may still be valid.
	const fail = (problem: string, rejected = true) => ({ name, family, seq, entry: { ...base, problem, rejected } });

	const prefix = words[i + 1] ?? '';
	const [addr, len] = prefix.split('/');
	const parsed = parseAddress(addr ?? '');
	if (parsed && parsed.family !== family) return fail(otherFamily(prefix, 'prefix', parsed.family, family, 'prefix-list'));
	if (!parsed || !isNumber(len) || Number(len) > bits) return fail(`"${prefix}" is not an IPv${family} prefix.`);
	const length = Number(len);
	const network = prefixPattern(parsed.value, length, family).value;
	if (network !== parsed.value) notes.push(hostBits(prefix, `${formatAddress(network, family)}/${length}`));

	let ge: number | undefined;
	let le: number | undefined;
	let eq: number | undefined;
	for (let j = i + 2; j < words.length; j += 2) {
		const key = words[j].toLowerCase();
		const value = words[j + 1];
		if ((key === 'ge' || key === 'le' || key === 'eq') && isNumber(value)) {
			if (key === 'ge') ge = Number(value);
			else if (key === 'le') le = Number(value);
			else eq = Number(value);
		} else if (key === 'mask') {
			return fail('"mask" (NX-OS non-contiguous prefix-lists) is not read yet.', false);
		} else {
			return fail(`"${words[j]}" is not something this tool reads in a prefix-list.`, false);
		}
	}
	if (eq !== undefined) {
		// Cisco's syntax gives eq in place of ge and le.
		if (ge !== undefined || le !== undefined) return fail('Cisco does not document eq together with ge or le.', false);
		if (eq > bits) return fail(`eq cannot be more than ${bits} for IPv${family}.`);
		if (eq < length) return fail(`eq ${eq} is shorter than the prefix length /${length}, so the line matches nothing.`);
		return { name, family, seq, entry: { ...base, network, length, lo: eq, hi: eq } };
	}
	if ((ge ?? 0) > bits || (le ?? 0) > bits) return fail(`ge and le cannot be more than ${bits} for IPv${family}.`);
	if (ge !== undefined && ge <= length) return fail(`ge ${ge} must be greater than the prefix length /${length}; the router rejects this line.`);
	if (ge !== undefined && le !== undefined && le < ge) return fail(`le ${le} is less than ge ${ge}, so the line matches nothing; routers reject it.`);
	if (le !== undefined && le < length) return fail(`le ${le} is shorter than the prefix length /${length}, so the line matches nothing.`);
	const lo = ge ?? length;
	const hi = le ?? (ge !== undefined ? bits : length);
	return { name, family, seq, entry: { ...base, network, length, lo, hi } };
}
