import { describe, expect, it } from 'vitest';
import { type DiffOptions, type Row, changedParts, changedSegments, diffLines, hunks, isNoise, prepare, toText, visibleRows } from '../src/lib/diff';

const PLAIN: DiffOptions = { noise: false, whitespace: false, ignoreCase: false, blank: false };

const diff = (before: string, after: string, options: Partial<DiffOptions> = {}) =>
	diffLines(prepare(before, { ...PLAIN, ...options }).lines, prepare(after, { ...PLAIN, ...options }).lines);

// The two sides, rebuilt from the rows. A correct diff gives back exactly what went in.
const sides = (rows: Row[]) => ({
	before: rows.filter((r) => r.type !== 'add').map((r) => r.a!.text),
	after: rows.filter((r) => r.type !== 'del').map((r) => r.b!.text),
});

describe('diffLines', () => {
	it('marks added, removed and unchanged lines', () => {
		const rows = diff('a\nb\nc', 'a\nc\nd');
		expect(toText(rows)).toBe(' a\n-b\n c\n+d');
	});

	it('keeps line numbers from the original text', () => {
		const rows = diff('a\nb\nc', 'a\nx\nb\nc');
		expect(rows.map((r) => [r.type, r.a?.n, r.b?.n])).toEqual([
			['same', 1, 1],
			['add', undefined, 2],
			['same', 2, 3],
			['same', 3, 4],
		]);
	});

	it('puts removed lines before added ones in a changed stretch', () => {
		expect(toText(diff('a\nb\nc\nz', 'a\nx\ny\nz'))).toBe(' a\n-b\n-c\n+x\n+y\n z');
	});

	it('handles empty and identical inputs', () => {
		expect(diff('', '')).toEqual([]);
		expect(toText(diff('', 'a\nb'))).toBe('+a\n+b');
		expect(toText(diff('a\nb', ''))).toBe('-a\n-b');
		expect(diff('a\nb\n', 'a\nb').every((r) => r.type === 'same')).toBe(true);
	});

	it('lines up on unique lines rather than repeated ones', () => {
		const before = 'interface Vlan10\n ip address 10.0.10.1 255.255.255.0\n!\ninterface Vlan20\n ip address 10.0.20.1 255.255.255.0\n!';
		const after = 'interface Vlan10\n ip address 10.0.10.1 255.255.255.0\n!\ninterface Vlan15\n ip address 10.0.15.1 255.255.255.0\n!\ninterface Vlan20\n ip address 10.0.20.1 255.255.255.0\n!';
		const rows = diff(before, after);
		expect(rows.filter((r) => r.type === 'add').map((r) => r.b!.text)).toEqual(['interface Vlan15', ' ip address 10.0.15.1 255.255.255.0', '!']);
		expect(rows.some((r) => r.type === 'del')).toBe(false);
	});

	it('rebuilds both sides from any pair of inputs', () => {
		// A small fixed-seed generator, so a failure can be repeated.
		let seed = 42;
		const random = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
		for (let round = 0; round < 300; round++) {
			const make = () => Array.from({ length: random(40) }, () => 'abcdefg'[random(7)]);
			const before = make();
			const after = make();
			const rebuilt = sides(diff(before.join('\n'), after.join('\n')));
			expect(rebuilt.before, `round ${round}`).toEqual(before);
			expect(rebuilt.after, `round ${round}`).toEqual(after);
		}
	});

	it('still gives a correct result for long texts with nothing in common', () => {
		const before = Array.from({ length: 2500 }, (_, i) => `old ${i % 7}`);
		const after = Array.from({ length: 2500 }, (_, i) => `new ${i % 5}`);
		const rebuilt = sides(diff(before.join('\n'), after.join('\n')));
		expect(rebuilt.before).toEqual(before);
		expect(rebuilt.after).toEqual(after);
	});
});

describe('options', () => {
	it('ignores whitespace differences', () => {
		expect(diff('ip  route 0.0.0.0\t0.0.0.0 10.0.0.1  ', ' ip route 0.0.0.0 0.0.0.0 10.0.0.1', { whitespace: true })[0].type).toBe('same');
		expect(diff('a  b', 'a b')[0].type).toBe('del');
	});

	it('ignores case', () => {
		expect(diff('Interface GigabitEthernet1', 'interface gigabitethernet1', { ignoreCase: true })[0].type).toBe('same');
	});

	it('leaves out blank lines and counts them', () => {
		const { lines, ignored } = prepare('a\n\n  \nb', { ...PLAIN, blank: true });
		expect(lines.map((l) => l.n)).toEqual([1, 4]);
		expect(ignored).toBe(2);
	});

	it('leaves out lines that change on every save', () => {
		const before = '! Last configuration change at 09:14:02 UTC Mon Nov 9 2026 by admin\nCurrent configuration : 4211 bytes\nhostname sw1\nntp clock-period 36028\n';
		const after = '! Last configuration change at 16:40:51 UTC Fri Nov 13 2026 by admin\nCurrent configuration : 4260 bytes\nhostname sw1\nntp clock-period 36031\n';
		expect(diff(before, after).some((r) => r.type === 'same')).toBe(true);
		expect(diff(before, after).filter((r) => r.type !== 'same')).toHaveLength(6);
		expect(diff(before, after, { noise: true }).map((r) => r.type)).toEqual(['same']);
	});

	it('knows noise from several platforms and leaves real config alone', () => {
		for (const line of [
			'Building configuration...',
			'!Time: Fri Nov 13 16:40:51 2026',
			'!Running configuration last done at: Fri Nov 13 16:40:11 2026',
			'! Command: show running-config',
			'!! Last configuration change at Fri Nov 13 16:40:51 2026 by admin',
			'## Last commit: 2026-11-13 16:40:51 UTC by admin',
			': Written by admin at 16:40:51.123 UTC Fri Nov 13 2026',
			'Cryptochecksum:8b1c2f0e9a7d6c5b4a39281706f5e4d3',
			'#config-version=FGT60F-7.4.4-FW-build2662-240514:opmode=0:vdom=0:user=admin',
		]) {
			expect(isNoise(line), line).toBe(true);
		}
		for (const line of ['hostname sw1', '!', 'ntp server 10.0.0.1', ' description Uplink ! do not touch', 'interface Vlan10']) {
			expect(isNoise(line), line).toBe(false);
		}
	});
});

describe('changedParts', () => {
	const changed = (parts: [string, boolean][]) => parts.filter(([, c]) => c).map(([text]) => text);

	it('marks the part that changed inside a line', () => {
		const parts = changedParts(' ip address 10.0.10.1 255.255.255.0', ' ip address 10.0.11.1 255.255.255.0')!;
		expect(changed(parts.before)).toEqual(['10']);
		expect(changed(parts.after)).toEqual(['11']);
		expect(parts.before.map(([text]) => text).join('')).toBe(' ip address 10.0.10.1 255.255.255.0');
	});

	it('marks a whole word when the word changed', () => {
		const parts = changedParts(' login authentication CONSOLE', ' login authentication XXXX')!;
		expect(changed(parts.before)).toEqual(['CONSOLE']);
		expect(changed(parts.after)).toEqual(['XXXX']);
	});

	it('marks several changes in one line separately', () => {
		const parts = changedParts('permit tcp host 10.1.1.1 host 10.2.2.2 eq 443', 'permit udp host 10.1.1.1 host 10.2.2.9 eq 443')!;
		expect(changed(parts.before)).toEqual(['tcp', '2']);
		expect(changed(parts.after)).toEqual(['udp', '9']);
	});

	it('handles an insertion or removal with nothing on the other side', () => {
		const parts = changedParts(' switchport trunk allowed vlan 10,20', ' switchport trunk allowed vlan 10,20,30')!;
		expect(changed(parts.before)).toEqual([]);
		expect(changed(parts.after)).toEqual([',30']);
		const removal = changedParts(' transport input telnet ssh', ' transport input ssh')!;
		expect(changed(removal.before).join('').trim()).toBe('telnet');
	});

	it('joins changed words that sit next to each other', () => {
		const parts = changedParts(' description Meeting room east', ' description Printer area east')!;
		expect(changed(parts.before)).toEqual(['Meeting room']);
		expect(changed(parts.after)).toEqual(['Printer area']);
	});

	it('gives up on lines with little in common', () => {
		expect(changedParts('hostname sw1', 'ip routing')).toBeNull();
		expect(changedParts('', 'abc')).toBeNull();
	});
});

describe('visibleRows', () => {
	const before = 'hostname sw1\n!\ninterface Gi1/0/1\n description Server\n switchport access vlan 10\n!\ninterface Gi1/0/2\n description Printer\n!\nline vty 0 4\n transport input ssh';
	const after = before.replace('vlan 10', 'vlan 20');
	const rows = diff(before, after);
	const shown = (context: number, sections: boolean) => {
		const show = visibleRows(rows, context, sections);
		return rows.filter((_, i) => show[i]).map((r) => (r.b ?? r.a!).text);
	};

	it('shows only the changes with no context', () => {
		expect(shown(0, false)).toEqual([' switchport access vlan 10', ' switchport access vlan 20']);
	});

	it('adds lines of context either side', () => {
		expect(shown(1, false)).toEqual([' description Server', ' switchport access vlan 10', ' switchport access vlan 20', '!']);
	});

	it('adds the section a change sits under', () => {
		expect(shown(0, true)).toEqual(['interface Gi1/0/1', ' switchport access vlan 10', ' switchport access vlan 20']);
	});
});

describe('hunks', () => {
	const rows = diff('a\nmtu 1500\nb\nold', 'a\nmtu 9000\nb');

	it('gathers each changed stretch between the lines that stay', () => {
		const text = (list: Row[]) => list.map((r) => (r.b ?? r.a!).text);
		expect(hunks(rows).map((h) => ('same' in h ? h.same.a!.text : [text(h.removed), text(h.added)]))).toEqual(['a', [['mtu 1500'], ['mtu 9000']], 'b', [['old'], []]]);
	});

	it('marks the part that differs in a line and its replacement, not in a line only removed', () => {
		const marks = changedSegments(rows);
		const changed = [...marks].map(([row, parts]) => `${row.type} ${parts.filter(([, c]) => c).map(([t]) => t).join('')}`);
		expect(changed).toEqual(['del 1500', 'add 9000']);
	});
});
