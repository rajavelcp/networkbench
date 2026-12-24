// The packet test of the ACL analyzer and the QoS policy analyzer: its form, and the packet the
// packet decoder hands over to fill it in.

import { type Packet, readDscpValue } from '../lib/acl/analyze';
import { type TryPacket, readTryPacket } from '../lib/acl/packet-param';
import { type Try, tryList } from '../lib/config-box';
import { $, checkbox, make, params, setParams } from '../lib/dom';
import { type Family, parseAddress } from '../lib/ip';

// --- The decoder's packet

// Its label in the list of things to try.
export const HANDED = 'The packet from the packet decoder';

// Reads the packet in the link, says above the results that it is waiting (`waiting`: the words
// for it), and clears it from the address bar.
export function receivePacket(waiting: (packet: TryPacket) => string): TryPacket | null {
	const text = params().get('packet');
	if (text === null) return null;
	setParams({ packet: '' });
	const packet = readTryPacket(text);
	const note = $('#handed');
	note.className = packet ? 'note handed' : 'note warn handed';
	note.textContent = packet
		? `A packet from the packet decoder is waiting: ${waiting(packet)}`
		: 'The link from the packet decoder holds no packet this page can read, so there is nothing to test.';
	note.hidden = false;
	return packet;
}

// The buttons for what can be tried, the decoder's packet in a list of its own.
export function trySuggestions(tries: Try[]): HTMLElement | null {
	const fromDecoder = tries.filter((t) => t.label === HANDED).map((t) => ({ ...t, label: 'Test its packet again' }));
	const suggested = [...tryList(fromDecoder, 'Filled in with the packet from the packet decoder.'), ...tryList(tries.filter((t) => t.label !== HANDED))];
	return suggested.length ? make('div', 'tries', ...suggested) : null;
}

// --- The form

// A field under its label.
export const labelled = (label: string, el: HTMLElement) => make('label', 'field', make('span', '', label), el);

export function textField(id: string, label: string, value: string, narrow = false) {
	const el = make('input', narrow ? 'mono-input narrow' : 'mono-input');
	el.id = id;
	el.value = value;
	el.autocomplete = 'off';
	el.spellcheck = false;
	return { el, field: labelled(label, el) };
}

export function selectField(id: string, options: [value: string, text: string][]) {
	const el = make('select');
	el.id = id;
	el.append(
		...options.map(([value, text]) => {
			const option = make('option', '', text);
			option.value = value;
			return option;
		}),
	);
	return el;
}

const TCP = 6;
const UDP = 17;
const hasPorts = (protocol: number | null) => protocol === TCP || protocol === UDP;
const isIcmp = (protocol: number | null) => protocol === 1 || protocol === 58;

// What is typed: null for a field that cannot be read. The ports count for TCP and UDP only, the
// type and code for ICMP; a DSCP left empty is undefined, as not known.
export interface TypedPacket {
	protocol: number | null;
	src: ReturnType<typeof parseAddress>;
	dst: ReturnType<typeof parseAddress>;
	sport: number | null;
	dport: number | null;
	icmpType: number | null;
	icmpCode: number | null;
	established: boolean;
	dscp: number | null | undefined;
}

interface Options {
	id: (field: string) => string;
	protocols: [number: string, name: string][];
	src: string;
	dst: string;
	icmpType: string;
	dscp: string;
}

export function packetForm({ id, protocols, ...defaults }: Options) {
	const protocol = selectField(id('proto'), [...protocols, ['other', 'Other']]);
	const number = textField(id('number'), 'Protocol number', '47', true);
	const src = textField(id('src'), 'Source', defaults.src);
	const dst = textField(id('dst'), 'Destination', defaults.dst);
	const sport = textField(id('sport'), 'Source port', '49152', true);
	const dport = textField(id('dport'), 'Destination port', '443', true);
	const icmpType = textField(id('type'), 'ICMP type', defaults.icmpType, true);
	const icmpCode = textField(id('code'), 'Code', '0', true);
	const dscp = textField(id('dscp'), 'DSCP', defaults.dscp, true);
	dscp.el.placeholder = 'not given';
	const established = checkbox('Established (ACK or RST set)');
	const texts = [number, src, dst, sport, dport, icmpType, icmpCode, dscp].map((f) => f.el);
	const opened = texts.map((el) => el.value);

	const numberRow = make('div', 'fields', number.field);
	const portRow = make('div', 'fields', sport.field, dport.field, established.label);
	const icmpRow = make('div', 'fields', icmpType.field, icmpCode.field);

	const whole = (el: HTMLInputElement, max: number) => (/^\d+$/.test(el.value.trim()) && Number(el.value) <= max ? Number(el.value) : null);

	return {
		inputs: { protocol, number: number.el, src: src.el, dst: dst.el, sport: sport.el, dport: dport.el, icmpType: icmpType.el, icmpCode: icmpCode.el, dscp: dscp.el, established: established.box },
		fields: { protocol: labelled('Protocol', protocol), src: src.field, dst: dst.field, dscp: dscp.field },
		// The fields only some protocols have.
		rows: [numberRow, portRow, icmpRow],

		// Reads the form, and shows the fields the protocol chosen has.
		read(): TypedPacket {
			const chosen = protocol.value;
			const typed = chosen === 'other' ? Number(number.el.value) : Number(chosen);
			numberRow.hidden = chosen !== 'other';
			portRow.hidden = chosen === 'other' || !hasPorts(typed);
			established.label.hidden = chosen !== String(TCP);
			icmpRow.hidden = chosen === 'other' || !isIcmp(typed);
			return {
				protocol: Number.isInteger(typed) && typed >= 0 && typed <= 255 ? typed : null,
				src: parseAddress(src.el.value.trim()),
				dst: parseAddress(dst.el.value.trim()),
				sport: whole(sport.el, 65535),
				dport: whole(dport.el, 65535),
				icmpType: whole(icmpType.el, 255),
				icmpCode: whole(icmpCode.el, 255),
				established: established.box.checked,
				dscp: dscp.field.hidden || !dscp.el.value.trim() ? undefined : readDscpValue(dscp.el.value),
			};
		},

		fill(p: TryPacket) {
			protocol.value = protocols.some(([value]) => value === String(p.protocol)) ? String(p.protocol) : 'other';
			number.el.value = String(p.protocol);
			src.el.value = p.src;
			dst.el.value = p.dst;
			if (p.sport !== undefined) sport.el.value = String(p.sport);
			if (p.dport !== undefined) dport.el.value = String(p.dport);
			if (p.icmpType !== undefined) icmpType.el.value = String(p.icmpType);
			icmpCode.el.value = String(p.icmpCode ?? 0);
			established.box.checked = !!p.established;
			dscp.el.value = p.dscp === undefined ? '' : String(p.dscp);
		},

		// Back to the packet it opened with.
		reset() {
			protocol.value = protocols[0][0];
			texts.forEach((el, i) => (el.value = opened[i]));
			established.box.checked = false;
		},

		onChange(update: () => void) {
			for (const el of [...texts, established.box]) el.addEventListener('input', update);
			protocol.addEventListener('change', update);
		},
	};
}

// Which of the fields that belong to its protocol a packet has: problems are said only for those.
export const usesPorts = (typed: TypedPacket) => hasPorts(typed.protocol);
export const usesIcmp = (typed: TypedPacket) => isIcmp(typed.protocol);

// The packet to test, once every field its protocol has could be read.
export function toPacket(typed: TypedPacket, family: Family): Packet {
	const packet: Packet = { family, protocol: typed.protocol!, src: typed.src!.value, dst: typed.dst!.value };
	if (usesPorts(typed)) Object.assign(packet, { sport: typed.sport, dport: typed.dport, established: typed.protocol === TCP && typed.established });
	if (usesIcmp(typed)) Object.assign(packet, { icmpType: typed.icmpType, icmpCode: typed.icmpCode });
	if (typeof typed.dscp === 'number') packet.dscp = typed.dscp;
	return packet;
}
