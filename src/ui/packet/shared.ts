// What the parts of the packet decoder's page share.

import { link, make, toolHref } from '../../lib/dom';
import { isPublicAddress } from '../../lib/ip';
import type { Field } from '../../lib/packet';

// A phone or tablet: no pointer to rest on something, so its words say "Tap".
export const touch = matchMedia('(hover: none)').matches;
export { smooth } from '../../lib/outcome';

export const rangeText = (start: number, end: number) => (end - start === 1 ? `byte ${start}` : `bytes ${start} to ${end - 1}`);

const hexByte = (b: number) => b.toString(16).padStart(2, '0');
export const hexText = (bytes: Uint8Array) => [...bytes].map(hexByte).join(' ');

// Up to 16 bytes as hex, then how many more.
export function hexOf(bytes: Uint8Array, { start, end }: { start: number; end: number }): string {
	const shown = hexText(bytes.subarray(start, Math.min(end, start + 16)));
	return end - start > 16 ? `${shown} … (${end - start} bytes)` : shown;
}

export function fieldValue(field: Field): Node {
	let value: string | Node = field.value;
	if (field.link === 'mac') value = link(field.value, toolHref('mac', field.value));
	else if (field.link === 'ip' && isPublicAddress(field.value)) value = link(field.value, toolHref('ip-whois', field.value));
	return make('span', field.flag ? `value ${field.flag}` : 'value', value, field.note && make('span', 'meaning', field.note));
}

// What the decoder says of a packet as a whole: cut short, a wrong checksum.
export const issueNotes = (packet: { issues: { kind?: string; text: string }[] }) => packet.issues.map((issue) => make('p', issue.kind ? `note ${issue.kind}` : 'note', issue.text));
