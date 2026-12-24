// A packet for the packet test, as the packet decoder hands it on in a link: "packet" holds its
// fields with a space between them (a "+" in the link), in this order:
//
//   6 192.0.2.10 203.0.113.5 51514 443 est    TCP or UDP: ports, and "est" when ACK or RST is set
//   1 192.0.2.10 203.0.113.5 8 0              ICMP or ICMPv6: type and code
//   47 198.51.100.1 198.51.100.2              any other protocol
//
// then "dscp N", the DSCP from the IP header, as an access list line writes it, and "cos N" or
// "cos untagged", the 802.1Q priority of the frame the header came in. A link without them (from
// before 2026-12-14, or a capture that starts at the IP header) leaves them not known. The ACL
// analyzer and the QoS policy analyzer read it once and clear it from the address bar; the ACL
// analyzer has no use for the CoS.

import type { SampleTry } from './examples';
import { parseAddress } from '../ip';

export type TryPacket = NonNullable<SampleTry['packet']>;

export function encodeTryPacket(p: TryPacket): string {
	const parts: (string | number)[] = [p.protocol, p.src, p.dst];
	if (p.protocol === 6 || p.protocol === 17) parts.push(p.sport ?? 0, p.dport ?? 0, ...(p.protocol === 6 && p.established ? ['est'] : []));
	else if (p.protocol === 1 || p.protocol === 58) parts.push(p.icmpType ?? 0, p.icmpCode ?? 0);
	if (p.dscp !== undefined) parts.push('dscp', p.dscp);
	if (p.cos !== undefined) parts.push('cos', p.cos);
	return parts.join(' ');
}

const number = (text: string | undefined, max: number) => (text !== undefined && /^\d{1,5}$/.test(text) && Number(text) <= max ? Number(text) : null);

// The packet in a link, or null when any part of it cannot be read.
export function readTryPacket(text: string): TryPacket | null {
	const words = text.trim().split(/\s+/);
	let cos: number | 'untagged' | undefined;
	if (words.length >= 2 && words[words.length - 2] === 'cos') {
		const last = words.pop()!;
		words.pop();
		const value = last === 'untagged' ? last : number(last, 7);
		if (value === null) return null;
		cos = value;
	}
	let dscp: number | undefined;
	if (words.length >= 2 && words[words.length - 2] === 'dscp') {
		const value = number(words.pop(), 63);
		words.pop();
		if (value === null) return null;
		dscp = value;
	}
	const [protocolText, src, dst, a, b, flag, ...rest] = words;
	const protocol = number(protocolText, 255);
	const s = parseAddress(src ?? '');
	const d = parseAddress(dst ?? '');
	if (protocol === null || !s || !d || s.family !== d.family || rest.length) return null;
	const packet: TryPacket = { protocol, src, dst };
	if (protocol === 6 || protocol === 17) {
		const sport = number(a, 65535);
		const dport = number(b, 65535);
		if (sport === null || dport === null || (flag !== undefined && (flag !== 'est' || protocol !== 6))) return null;
		Object.assign(packet, { sport, dport }, protocol === 6 ? { established: flag === 'est' } : {});
	} else if (protocol === 1 || protocol === 58) {
		const icmpType = number(a, 255);
		const icmpCode = number(b, 255);
		if (icmpType === null || icmpCode === null || flag !== undefined || (protocol === 1) !== (s.family === 4)) return null;
		Object.assign(packet, { icmpType, icmpCode });
	} else if (a !== undefined) {
		return null;
	}
	if (dscp !== undefined) packet.dscp = dscp;
	if (cos !== undefined) packet.cos = cos;
	return packet;
}

export const tryPacketFamily = (p: TryPacket) => parseAddress(p.src)?.family ?? 4;

// The packet in words, as the analyzer names it before a list is pasted.
export function tryPacketWords(p: TryPacket): string {
	const dscp = (p.dscp === undefined ? '' : `, DSCP ${p.dscp}`) + (p.cos === undefined ? '' : p.cos === 'untagged' ? ', untagged' : `, CoS ${p.cos}`);
	if (p.protocol === 6 || p.protocol === 17) {
		const name = p.protocol === 6 ? 'TCP' : 'UDP';
		const flags = p.protocol === 6 ? (p.established ? ', with ACK or RST set' : ', with neither ACK nor RST set') : '';
		return `${name} from ${p.src} port ${p.sport} to ${p.dst} port ${p.dport}${flags}${dscp}`;
	}
	if (p.protocol === 1 || p.protocol === 58) return `${p.protocol === 1 ? 'ICMP' : 'ICMPv6'} type ${p.icmpType} code ${p.icmpCode} from ${p.src} to ${p.dst}${dscp}`;
	return `IP protocol ${p.protocol} from ${p.src} to ${p.dst}${dscp}`;
}
