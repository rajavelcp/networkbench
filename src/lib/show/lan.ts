// The tables of a switch or a gateway pair, read for readShow in parse.ts: port channels, vPC, HSRP,
// VRRP, and CDP and LLDP neighbors.
//
// Formats, from Cisco's samples (the documents are linked in src/data/sources.ts):
// - "show etherchannel summary" on IOS and "show port-channel summary" on NX-OS: a row for each port
//   channel with its members and their flags, which can go on in further lines.
// - NX-OS "show vpc" and "show vpc brief": labels with values, then the peer link and the vPCs.
// - "show standby brief" and "show hsrp brief", "show vrrp brief" and "show vrrpv3 brief".
// - "show cdp neighbors": a long device ID has a line of its own.
// "show lldp neighbors" and the HSRP heading "Pri P State Active Standby Virtual IP" follow the forms the
// open source ntc-templates read, as no sample was found in the documents above. A vPC whose reason goes
// on in the next line follows a capture of a Nexus 5548 that a user posted in the Cisco community.
// NX-OS "show vrrp" is not read: no sample of it was found.
import type { Field, Format, Item, Kind } from './parse';

export type LanKind = Extract<Kind, 'channel' | 'vpc' | 'hsrp' | 'vrrp' | 'cdp' | 'lldp'>;

// What a line holds that the device did not choose itself, for the config sanitizer: from and to.
export interface LanLine {
	device?: [number, number];
	model?: [number, number];
}

interface Context {
	start(kind: LanKind, format: Format): void;
	put(key: string, item: Omit<Item, 'run'>): Item;
	// Records an earlier line as read, once the line that completes it is there.
	read(line: number): void;
	command(): string | null;
	lines: Map<number, LanLine>;
}

const HEAD = {
	channelIos: /^Group\s+Port-channel\s+Protocol\s+Ports$/i,
	channelNx: /^Group\s+Port-(?:Channel)?\s+Type\s+Protocol\s+Member Ports$/i,
	hsrp: /^Interface\s+Grp\s+Prio?\s+P\s+State\s+Active(?: addr)?\s+Standby(?: addr)?\s+(?:Virtual IP|Group addr)$/i,
	vrrp: /^Interface\s+Grp\s+(?:A-F\s+)?Pri\s+Time\s+Own\s+Pre\s+State\s+Master addr(?:\s+|\/)Group addr$/i,
	cdp: /^Device[- ]ID\s+Local Intrfce\s+Ho?ldti?me\s+Capability\s+Platform\s+Port ID$/i,
	lldp: /^Device ID\s+Local Intf\s+Hold-time\s+Capability\s+Port ID$/i,
	vpcLink: /^id\s+Port\s+Status\s+Active vlans$/i,
	vpc: /^id\s+Port\s+Status\s+Consistency\s+Reason\s+Active vlans$/i,
};

// Flags that mean the same in the legends of IOS and NX-OS. Another one is shown as it is.
const CHANNEL: Record<string, string> = { S: 'Layer 2', R: 'Layer 3', U: 'in use', D: 'down', M: 'not in use, too few links' };
const MEMBER: Record<string, string> = { P: 'bundled', D: 'down', I: 'stand-alone', s: 'suspended', H: 'hot standby', w: 'waiting', r: 'module removed', b: 'waiting for BFD' };
const flagText = (flags: string, words: Record<string, string>) => {
	const known = [...flags].map((flag) => words[flag]);
	return known.every(Boolean) ? `${flags} (${known.join(', ')})` : flags;
};

const IF = String.raw`[A-Za-z][A-Za-z-]*\d[\w/.:]*`;
const areMembers = (text: string) => text.trim().split(/\s+/).every((word) => /^[^\s()]+\([A-Za-z]+\)$/.test(word));
const CHANNEL_ROW = /^(\d+)\s+([A-Za-z-]+\d+)\(([A-Za-z]+)\)(.*)$/;
const HSRP_ROW = /^(\S+)\s+(\d+)([*#]*)\s+(\d+)\s+(?:(P)\s+)?([A-Z][A-Za-z]+)\s+(\S+)\s+(\S+)\s+(\S+(?:\s+\([^)]*\))?)$/;
const VRRP_ROW = /^(\S+)\s+(\d+)\s+(?:(IPv[46])\s+)?(\d+)\s+(\d+)\s+((?:[YN]\s+){0,2})(Master|Backup|Init\w*)\s+(\S+)\s+(\S+|no address)$/i;
// "Gig 1/0/1" and "mgmt0", the seconds left, and capability letters with a space between them.
const CDP_REST = /^([A-Za-z][\w/.-]*(?: \d[\d/.]*)?|[\d/.]+)\s+(\d+)\s+((?:[A-Za-z](?:\s+|$))*)(.*)$/;
// The port is the end of the line: "Gig 0/1", "Ethernet1/10", "2/11", "Port 1".
const CDP_PORT = /(?:^|\s)((?:[A-Z][A-Za-z-]* ?)?\d[\d/.:]*|\S+)$/;
const LLDP_REST = new RegExp(String.raw`^(${IF})\s+(\d+)\s+(?:([RBTCWPSO](?:,? ?[RBTCWPSO])*)\s+)?(\S.*)$`);

export function lanReader({ start, put, read, command, lines }: Context) {
	let kind: LanKind | null = null;
	// A name or port that stands alone, and the rest of its row on the next line.
	let half: { line: number; raw: string } | null = null;
	let channel = '';
	let domain: Item | null = null;
	let part: 'labels' | 'link' | 'vpc' = 'labels';
	// Where the columns of the vPC tables start, and the last row with its cells.
	let starts: number[] | null = null;
	let last: { item: Item; cells: string[] } | null = null;
	// Where the columns "Own" and "Pre" of VRRP, or the one after the name in LLDP, start.
	let marks: number[] = [];
	// The capability codes above CDP and LLDP neighbors. They open no table, as the detail has them too.
	let codes = false;

	function reset() {
		kind = half = domain = starts = last = null;
		channel = '';
		part = 'labels';
		codes = false;
	}

	function begin(as: LanKind, format: Format): true {
		if (kind !== as) reset();
		start(as, format);
		kind = as;
		half = null;
		return true;
	}

	function heading(raw: string, line: string): boolean {
		if (/^Capability Codes:(?:$| R - Router)/i.test(line)) return (codes = true);
		if (codes && /^(?:(?:\([A-Z]\)|[A-Za-z] -) [A-Z][\w -]*(?:,\s*|$))+$/.test(line)) return true;
		if (/^Legend:$/i.test(line) && /\bvpc\b/i.test(command() ?? '')) return true;
		// The legend comes first, and is there also when no row follows.
		if (/^Flags:\s+D - down\s+P - (?:bundled in|up in|in) port-channel/i.test(line)) return begin('channel', / D - Down /.test(line) ? 'nxos' : 'ios');
		if (HEAD.channelIos.test(line)) return begin('channel', 'ios');
		if (HEAD.channelNx.test(line)) return begin('channel', 'nxos');
		if (/^vPC domain id\s*:/i.test(line)) {
			begin('vpc', 'nxos');
			return vpcLine(raw, line);
		}
		if (/^\(\*\) - local vPC is down, forwarding via vPC peer-link$/i.test(line)) return begin('vpc', 'nxos');
		if (/^P indicates configured to preempt\.?$/i.test(line)) return begin('hsrp', kind === 'hsrp' ? 'nxos' : 'ios');
		if (/^\*:IPv6 group\s+#:group belongs to a bundle$/i.test(line)) return begin('hsrp', 'nxos');
		if (HEAD.hsrp.test(line)) return begin('hsrp', / Prio /.test(line) ? 'nxos' : 'ios');
		if (HEAD.vrrp.test(line)) {
			marks = [raw.search(/\bOwn\b/i), raw.search(/\bPre\b/i)];
			return begin('vrrp', 'ios');
		}
		if (HEAD.cdp.test(line)) return begin('cdp', /^Device-ID/i.test(line) ? 'nxos' : 'ios');
		if (HEAD.lldp.test(line)) {
			marks = [raw.search(/\bLocal Intf\b/i)];
			return begin('lldp', 'ios');
		}
		return false;
	}

	function members(text: string) {
		for (const [, port, flags] of text.matchAll(/(\S+)\(([A-Za-z]+)\)/g)) put(`${channel} ${port}`, { name: `${port} in ${channel}`, fields: [['Member', flagText(flags, MEMBER)]], up: flags === 'P' });
	}

	function channelLine(line: string): boolean {
		// The legend, and the counts above the heading. "RU - L3 port-channel UP State" can end the table.
		if (/^(?:[A-Za-z]{1,2}(?:\/[a-z]+)?)\s+-\s+\S/.test(line) || /^Number of (?:channel-groups in use|aggregators):\s*\d+$/.test(line) || /^Channel$/i.test(line)) return true;
		const row = line.match(CHANNEL_ROW);
		if (!row) {
			if (!channel || !areMembers(line)) return false;
			members(line);
			return true;
		}
		const rest = row[4].trim();
		const first = rest.search(/\S+\([A-Za-z]+\)/);
		const words = (first < 0 ? rest : rest.slice(0, first)).split(/\s+/).filter((word) => word && !/^-+$/.test(word));
		if (words.length > 2 || (first >= 0 && !areMembers(rest.slice(first)))) return false;
		channel = row[2];
		// NX-OS has the type, "Eth", before the protocol.
		const protocol = words.at(-1) ?? 'none';
		const fields: Field[] = [['State', flagText(row[3], CHANNEL)], ['Protocol', protocol]];
		if (words.length > 1) fields.push(['Type', words[0]]);
		if (row[1] !== channel.match(/\d+$/)![0]) fields.push(['Group', row[1]]);
		put(channel, { name: channel, fields, up: row[3].includes('U') });
		if (first >= 0) members(rest.slice(first));
		return true;
	}

	function vpcLine(raw: string, line: string): boolean {
		if (/^vPC (?:Peer-link )?status$/i.test(line)) {
			last = null;
			return true;
		}
		for (const each of ['vpcLink', 'vpc'] as const)
			if (HEAD[each].test(line)) {
				part = each === 'vpc' ? 'vpc' : 'link';
				starts = last = null;
				return true;
			}
		if (part !== 'labels' && /^-[-\s]*$/.test(line)) {
			starts = [...raw.matchAll(/-+/g)].map((m) => m.index);
			if (starts.length !== (part === 'link' ? 4 : 6)) starts = null;
			return true;
		}
		// Help that some versions print under the heading, over three lines.
		if (/^(?:Please check "show vpc consistency-parameters vpc <vpc-num>" for the|consistency reason of down vpc and for type-2 consistency reasons for|any vpc\.)$/.test(line)) return true;
		if (part === 'labels') {
			const label = line.match(/^([A-Za-z][\w -]*?)\s*:\s*(.*)$/);
			if (!label) return false;
			// The seconds left of a timer are no change.
			const value = label[2].replace(/,?\s*\d+\s*s(?:econds?)?\s+left/i, '');
			domain ??= put('domain', { name: 'vPC domain', fields: [] });
			domain.fields.push([label[1], value]);
			if (/^Peer status$/i.test(label[1])) domain.up = /formed ok/i.test(value);
			return true;
		}
		const size = part === 'link' ? 4 : 6;
		const at = starts;
		const fits = at && at.every((from) => from === at[0] || !raw[from - 1]?.trim());
		const cells = fits ? at.map((from, i) => raw.slice(i ? from : 0, at[i + 1]).trim()) : null;
		// The cells go on in the next line, under their own columns.
		if (last && cells && !cells[0] && !cells[1]) {
			last.cells = last.cells.map((cell, i) => (!cells[i] ? cell : !cell || /[,-]$/.test(cell) ? cell + cells[i] : `${cell} ${cells[i]}`));
			last.item.fields = vpcFields(last.cells);
			return true;
		}
		const loose = line.match(size === 4 ? /^(\d+)\s+(\S+)\s+(\S+)\s+(\S+)$/ : /^(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S.*?)\s+(\S+)$/);
		const use = cells && /^\d+$/.test(cells[0]) && /^\S+$/.test(cells[1]) && /^\S+$/.test(cells[2]) ? cells : loose?.slice(1);
		if (!use) return false;
		const name = part === 'link' ? `Peer link ${use[1]}` : `vPC ${use[0]}`;
		last = { cells: use, item: put(name, { name, fields: vpcFields(use), up: use[2] === 'up' }) };
		return true;
	}

	function vpcFields(cells: string[]): Field[] {
		const labels = part === 'link' ? ['ID', 'Port', 'Status', 'Active VLANs'] : ['ID', 'Port', 'Status', 'Consistency', 'Reason', 'Active VLANs'];
		return labels.map((label, i): Field => [label, cells[i]]).filter(([label]) => label !== 'ID' || part === 'link');
	}

	// A group that is not running is down; which router has which role is a change, but no loss.
	const running = (state: string) => (/^(?:active|standby|listen|master|backup)$/i.test(state) ? true : /^init/i.test(state) ? false : undefined);

	function hsrpRow(line: string): boolean {
		const row = line.match(HSRP_ROW);
		if (!row) return false;
		const [, port, group, signs, priority, preempt, state, active, standby, address] = row;
		const v6 = signs.includes('*') || address.includes(':');
		const name = `${port} group ${group}${v6 ? ' IPv6' : ''}`;
		const fields: Field[] = [['State', state], ['Priority', priority], ['Preempt', preempt ? 'yes' : 'no'], ['Active', active], ['Standby', standby], ['Virtual address', address.replace(/\s+/g, ' ')]];
		if (signs.includes('#')) fields.push(['Bundle', 'yes']);
		put(name, { name, fields, up: running(state) });
		return true;
	}

	function vrrpRow(raw: string, line: string): boolean {
		const row = line.match(VRRP_ROW);
		if (!row) return false;
		const [, port, group, family, priority, , marked, state, master, address] = row;
		const name = `${port} group ${group}${family ? ` ${family}` : ''}`;
		const fields: Field[] = [['State', state], ['Priority', priority]];
		const signs = marked.trim().split(/\s+/).filter(Boolean);
		if (signs.length === 2) fields.push(['Address owner', signs[0] === 'Y' ? 'yes' : 'no'], ['Preempt', signs[1] === 'Y' ? 'yes' : 'no']);
		else {
			// IOS leaves a column blank for "no". One "Y" belongs to the heading above it.
			const at = signs.length ? raw.search(/\s[YN]\s+(?:Master|Backup|Init)/i) + 1 : -1;
			const near = marks.findIndex((mark) => at >= mark - 1 && at < mark + 3);
			if (signs.length && near < 0) fields.push(['Address owner or preempt', signs[0]]);
			else fields.push(['Address owner', near === 0 ? 'yes' : 'no'], ['Preempt', near === 1 ? 'yes' : 'no']);
		}
		fields.push(['Master', master], ['Virtual address', address]);
		put(name, { name, fields, up: running(state) });
		return true;
	}

	// The name can touch the next column, and some have spaces, so the column is tried first.
	function lldpRow(raw: string): { device: string; rest: RegExpMatchArray } | null {
		const at = marks[0];
		const aligned = at > 0 && raw.slice(0, at).trim() ? raw.slice(at).match(LLDP_REST) : null;
		if (aligned) return { device: raw.slice(0, at).trim(), rest: aligned };
		const loose = raw.match(new RegExp(String.raw`^\s*(\S.*?)\s+(?=${IF}\s+\d+\s)`));
		const rest = loose && raw.slice(loose[0].length).match(LLDP_REST);
		return rest ? { device: loose[1], rest } : null;
	}

	function neighbor(device: string, port: string, fields: Field[]): true {
		put(`${device} ${port}`, { name: `${device} on ${port}`, fields });
		return true;
	}

	function mark(n: number, raw: string, device: string | null, model = '') {
		const span = (text: string, from: number): [number, number] => [from, from + text.length];
		lines.set(n, { ...(device && { device: span(device, raw.indexOf(device)) }), ...(model && { model: span(model, raw.lastIndexOf(model)) }) });
	}

	function neighborRow(raw: string, line: string, n: number): boolean {
		if (/^Total (?:cdp )?entries displayed\s*:\s*\d+$/i.test(line)) return true;
		const before = half;
		half = null;
		const alone = /^\s/.test(raw) && before;
		let device: string;
		let port: string;
		let model = '';
		let fields: Field[];
		if (kind === 'cdp') {
			const whole = alone ? null : line.match(/^(\S+)\s+(.*)$/);
			const rest = (alone ? line : (whole?.[2] ?? '')).match(CDP_REST);
			const end = rest?.[4].match(CDP_PORT);
			if (!rest || !end) return hold(raw, n);
			device = alone ? before!.raw.trim() : whole![1];
			port = rest[1];
			model = rest[4].slice(0, end.index).trim();
			fields = [['Port ID', end[1]], ['Platform', model], ['Capability', rest[3].trim().replace(/\s+/g, ' ')]];
		} else {
			const found = alone ? { device: before!.raw.trim(), rest: line.match(LLDP_REST) } : lldpRow(raw);
			if (!found?.rest) return hold(raw, n);
			device = found.device;
			port = found.rest[1];
			fields = [['Port ID', found.rest[4]], ['Capability', found.rest[3] ?? '']];
		}
		if (alone) {
			read(before!.line);
			mark(before!.line, before!.raw, device);
		}
		mark(n, raw, alone ? null : device, model);
		return neighbor(device, port, fields);
	}

	function hold(raw: string, n: number): false {
		half = /^\S/.test(raw) ? { line: n, raw } : null;
		return false;
	}

	function row(raw: string, line: string, n: number): boolean {
		if (kind === 'channel') return (/^[-+\s]+$/.test(line) && /-{3}/.test(line)) || channelLine(line);
		if (kind === 'vpc') return vpcLine(raw, line);
		if (kind === 'cdp' || kind === 'lldp') return neighborRow(raw, line, n);
		if (line === '|') return true;
		const each = (text: string, from: string) => (kind === 'hsrp' ? hsrpRow(text) : vrrpRow(from, text));
		if (each(line, raw)) {
			half = null;
			return true;
		}
		// A long interface name has a line of its own.
		if (half && each(`${half.raw.trim()} ${line}`, raw)) {
			read(half.line);
			lines.set(half.line, {});
			half = null;
			return true;
		}
		half = new RegExp(`^${IF}$`).test(line) ? { line: n, raw } : null;
		return false;
	}

	return {
		reset,
		heading: (raw: string, line: string, n: number) => heading(raw, line) && !!lines.set(n, {}),
		row(raw: string, line: string, n: number) {
			if (!kind || !row(raw, line, n)) return false;
			if (!lines.has(n)) lines.set(n, {});
			return true;
		},
	};
}
