import { describe, expect, it } from 'vitest';
import { CIPHERS, type Cipher, DEFAULTS, type IpsecMode, type MtuSettings, type Tunnel, calculate, settingsFrom } from '../src/lib/mtu';

const run = (s: Partial<MtuSettings>) => calculate({ ...DEFAULTS, ...s });
const inner = (s: Partial<MtuSettings>) => run({ mode: 'inner', ...s }).inner;
const underlay = (s: Partial<MtuSettings>) => run({ mode: 'outer', ...s }).outer;

// Expected values are worked out from the header sizes, not taken from the code.
describe('inner MTU from a 1500-byte underlay', () => {
	it('is the underlay MTU with no encapsulation', () => {
		const r = run({});
		expect([r.inner, r.mss, r.overhead, r.frame]).toEqual([1500, 1460, 0, 1514]);
	});

	it('subtracts GRE and its optional fields', () => {
		expect(inner({ tunnel: 'gre' })).toBe(1476); // 20 IPv4 + 4 GRE
		expect(inner({ tunnel: 'gre', grekey: true })).toBe(1472);
		expect(inner({ tunnel: 'gre', grekey: true, greseq: true })).toBe(1468);
		expect(inner({ tunnel: 'gre', outer: 6 })).toBe(1456); // 40 IPv6 + 4 GRE
		expect(run({ tunnel: 'gre' }).mss).toBe(1436);
	});

	it('subtracts only the outer header for IP-in-IP', () => {
		expect(inner({ tunnel: 'ipip' })).toBe(1480);
		expect(inner({ tunnel: 'ipip', outer: 6 })).toBe(1460);
	});

	it('gives WireGuard 1440 over IPv4 and 1420 over IPv6', () => {
		expect(inner({ tunnel: 'wireguard' })).toBe(1440); // 20 + 8 UDP + 16 header + 16 tag
		expect(inner({ tunnel: 'wireguard', outer: 6 })).toBe(1420);
		expect(run({ tunnel: 'wireguard', outer: 6, inner: 6 }).mss).toBe(1360); // 1420 - 40 - 20
	});

	it('subtracts MPLS labels from the interface MTU', () => {
		expect(inner({ mpls: 2 })).toBe(1492);
		expect(inner({ mpls: 3, tunnel: 'gre' })).toBe(1464);
	});

	it('counts underlay 802.1Q tags in the frame, not the MTU', () => {
		const r = run({ tags: 2 });
		expect([r.inner, r.frame]).toEqual([1500, 1522]);
	});
});

describe('underlay MTU needed for a 1500-byte inner packet', () => {
	it('is 1550 for VXLAN over IPv4 and 1570 over IPv6', () => {
		expect(underlay({ tunnel: 'vxlan' })).toBe(1550); // 20 + 8 UDP + 8 VXLAN + 14 Ethernet
		expect(underlay({ tunnel: 'vxlan', outer: 6 })).toBe(1570);
		expect(underlay({ tunnel: 'vxlan', innertag: true })).toBe(1554);
		expect(run({ mode: 'outer', tunnel: 'vxlan' }).frame).toBe(1564);
	});

	it('rounds GENEVE options up to 4-byte words', () => {
		expect(underlay({ tunnel: 'geneve' })).toBe(1550);
		expect(underlay({ tunnel: 'geneve', geneveopts: 6 })).toBe(1558);
	});

	it('warns when the underlay needs more than 1500', () => {
		expect(run({ mode: 'outer', tunnel: 'vxlan' }).notes.some(([kind, text]) => kind === 'warn' && text.includes('1550'))).toBe(true);
		expect(run({ mode: 'outer', want: 1450, tunnel: 'vxlan' }).notes).toEqual([]);
	});
});

describe('IPsec ESP', () => {
	it('works out tunnel mode with AES-GCM and NAT-T', () => {
		// 1500 - 20 IPv4 - 8 UDP - 8 ESP - 8 IV - 16 ICV = 1440 for payload + padding + 2 trailer bytes.
		const r = run({ ipsec: 'tunnel', cipher: 'gcm', natt: true });
		expect(r.inner).toBe(1438);
		expect(r.parts.map((p) => [p.name, p.bytes])).toEqual([
			['IPv4', 20],
			['UDP (NAT-T)', 8],
			['ESP', 8],
			['IV', 8],
			['Inner packet', 1438],
			['ESP trailer', 2],
			['ICV', 16],
		]);
	});

	it('pads to the cipher block, so the inner MTU moves in steps', () => {
		// AES-CBC: 1500 - 20 - 8 ESP - 16 IV - 16 ICV = 1440, a whole number of 16-byte blocks.
		expect(inner({ ipsec: 'tunnel', cipher: 'cbc-sha256' })).toBe(1438);
		// One byte less drops a whole block: 1424 - 2.
		expect(inner({ ipsec: 'tunnel', cipher: 'cbc-sha256', mtu: 1499 })).toBe(1422);
		// GCM, 8-byte IV, pads to 4 bytes only: 1499 - 20 - 8 - 8 - 16 = 1447, floor to 1444, less 2.
		expect(inner({ ipsec: 'tunnel', cipher: 'gcm', mtu: 1499 })).toBe(1442);
		expect(inner({ ipsec: 'tunnel', cipher: 'gcm', mtu: 1496 })).toBe(1442);
		expect(inner({ ipsec: 'tunnel', cipher: 'gcm', mtu: 1495 })).toBe(1438);
		expect(run({ ipsec: 'tunnel', cipher: 'cbc-sha256', mtu: 1499 }).parts.find((p) => p.name === 'Padding')?.bytes).toBe(15);
	});

	it('uses each cipher’s integrity check length', () => {
		expect(inner({ ipsec: 'tunnel', cipher: 'cbc-sha1' })).toBe(1438); // 1500 - 20 - 8 - 16 - 12 = 1444, floor to 1440
		expect(inner({ ipsec: 'tunnel', cipher: 'cbc-sha384' })).toBe(1422); // 1432 floors to 1424
		expect(inner({ ipsec: 'tunnel', cipher: 'cbc-sha512' })).toBe(1422); // 1424
	});

	it('shares the outer header with GRE in transport mode', () => {
		// 1500 - 20 - 8 - 16 IV - 16 ICV = 1440; less 2 trailer and 4 GRE.
		expect(inner({ tunnel: 'gre', ipsec: 'transport', cipher: 'cbc-sha256' })).toBe(1434);
	});

	it('keeps the overlay’s own IP header inside ESP in tunnel mode', () => {
		// As above, less a further 20-byte IPv4 header.
		const r = run({ tunnel: 'gre', ipsec: 'tunnel', cipher: 'cbc-sha256' });
		expect(r.inner).toBe(1414);
		expect(r.parts.map((p) => p.name).slice(0, 6)).toEqual(['IPv4', 'ESP', 'IV', 'IPv4', 'GRE', 'Inner packet']);
	});

	it('warns about transport mode without a tunnel', () => {
		expect(run({ ipsec: 'transport' }).notes.map(([kind]) => kind)).toContain('warn');
	});

	it('counts one IP header for transport mode without a tunnel, the packet’s own', () => {
		// ESP adds 8 + 8 IV + 2 trailer + 16 ICV = 34 to a packet that keeps its IP header.
		const r = run({ ipsec: 'transport' });
		expect([r.inner, r.overhead, r.mss]).toEqual([1466, 34, 1426]);
		expect(underlay({ ipsec: 'transport', want: 1466 })).toBe(1500);
		// Its IP version is the outer one, whatever is chosen for an inner packet.
		const v6 = run({ ipsec: 'transport', outer: 6 });
		expect([v6.inner, v6.version, v6.mss]).toEqual([1466, 6, 1406]);
	});

	it('finds the underlay MTU, padding included', () => {
		// 1400 + 2 = 1402, padded to 1408; plus 20 + 8 + 16 IV + 16 ICV.
		expect(underlay({ want: 1400, ipsec: 'tunnel', cipher: 'cbc-sha256' })).toBe(1468);
	});
});

describe('cloud VPN gateways', () => {
	const aws = (s: Partial<MtuSettings>) => run({ ipsec: 'tunnel', gateway: 'aws', ...s });
	const azure = (s: Partial<MtuSettings>) => run({ ipsec: 'tunnel', gateway: 'azure', ...s });

	it('gives every row of AWS’s table: cipher, NAT-T, MTU, MSS for IPv4 and for IPv6', () => {
		const rows: [Cipher, boolean, number, number, number][] = [
			['gcm', false, 1446, 1406, 1386],
			['gcm', true, 1438, 1398, 1378],
			['cbc-sha1', false, 1438, 1398, 1378],
			['cbc-sha256', false, 1438, 1398, 1378],
			['cbc-sha1', true, 1422, 1382, 1362],
			['cbc-sha256', true, 1422, 1382, 1362],
			['cbc-sha384', false, 1422, 1382, 1362],
			['cbc-sha384', true, 1422, 1382, 1362],
			['cbc-sha512', false, 1422, 1382, 1362],
			['cbc-sha512', true, 1406, 1366, 1346],
		];
		for (const [cipher, natt, mtu, mss4, mss6] of rows)
			expect([aws({ cipher, natt }).inner, aws({ cipher, natt }).mss, aws({ cipher, natt, inner: 6 }).mss], `${cipher} ${natt}`).toEqual([mtu, mss4, mss6]);
	});

	it('gives no more for AWS on a jumbo underlay, and less on a smaller one', () => {
		const jumbo = aws({ mtu: 9000 });
		expect([jumbo.inner, jumbo.outer, jumbo.overhead]).toEqual([1446, 1500, 54]);
		expect(jumbo.notes.some(([, text]) => /no jumbo frames/.test(text))).toBe(true);
		expect(aws({ mtu: 1508, pppoe: true }).inner).toBe(1446);
		expect(aws({ pppoe: true }).inner).toBe(1438); // 1492 - 52 = 1440, less 2
	});

	it('gives Microsoft’s recommendation for Azure, whatever the cipher', () => {
		for (const cipher of ['gcm', 'cbc-sha1', 'cbc-sha256'] as const)
			for (const mtu of [1500, 9000]) {
				const r = azure({ cipher, mtu });
				expect([r.inner, r.mss, r.recommended]).toEqual([1400, 1350, true]);
				expect(r.parts.reduce((total, p) => total + p.bytes, 0)).toBe(r.outer);
			}
		expect(azure({ inner: 6 }).mss).toBe(1340); // 1400 - 40 - 20
	});

	it('goes below Azure’s recommendation when the underlay needs it', () => {
		const r = azure({ mtu: 1420 }); // 1420 - 52 = 1368, less 2
		expect([r.inner, r.mss, r.recommended]).toEqual([1366, 1326, false]);
	});

	it('leaves room for an overlay inside the 1400', () => {
		expect(azure({ tunnel: 'gre' }).inner).toBe(1376); // 1400 - 20 - 4
	});

	it('keeps the PPP MTU of the link', () => {
		expect(azure({ pppoe: true }).ppp).toBe(1492);
	});

	it('refuses an inner MTU the cloud does not carry', () => {
		expect(aws({ mode: 'outer', want: 1500 }).error).toMatch(/1446 or less/);
		expect(aws({ mode: 'outer', want: 1446 })).toMatchObject({ outer: 1500 });
		expect(aws({ mode: 'outer', want: 1446 }).error).toBeUndefined();
		expect(azure({ mode: 'outer', want: 1401 }).error).toMatch(/1400 or less/);
		expect(azure({ mode: 'outer', want: 1400 }).error).toBeUndefined();
	});

	it('warns about a cipher the cloud does not list', () => {
		const warned = (r: ReturnType<typeof run>) => r.notes.some(([kind, text]) => kind === 'warn' && /does not list/.test(text));
		expect([aws({ cipher: 'chacha' }), azure({ cipher: 'cbc-sha384' }), aws({ cipher: 'cbc-sha384' }), azure({})].map(warned)).toEqual([true, true, false, false]);
	});

	it('counts only with IPsec in tunnel mode', () => {
		for (const ipsec of ['none', 'transport'] as const) expect(run({ gateway: 'azure', ipsec, tunnel: 'gre' })).toEqual(run({ ipsec, tunnel: 'gre' }));
	});
});

describe('PPPoE', () => {
	it('leaves 1492 on a 1500-byte Ethernet link', () => {
		const r = run({ pppoe: true });
		expect([r.inner, r.ppp, r.mss, r.frame]).toEqual([1492, 1492, 1452, 1514]);
		expect(r.parts[0]).toEqual({ name: 'PPPoE + PPP', bytes: 8, kind: 'outer' });
		expect(r.notes[0][1]).toMatch(/RFC 4638/);
	});

	it('gives a full 1500 on an RFC 4638 link with a 1508 Ethernet MTU', () => {
		expect(inner({ pppoe: true, mtu: 1508 })).toBe(1500);
	});

	it('stacks under tunnels', () => {
		expect(inner({ pppoe: true, tunnel: 'gre' })).toBe(1468); // 1500 - 8 - 20 - 4
		expect(inner({ pppoe: true, tunnel: 'wireguard' })).toBe(1432);
	});

	it('counts toward ESP padding', () => {
		// IPsec on PPPoE preset: 1500 - 8 - 20 - 8 ESP - 8 IV - 16 ICV = 1440, less 2.
		expect(inner({ pppoe: true, ipsec: 'tunnel', cipher: 'gcm' })).toBe(1438);
		// GRE over IPsec on PPPoE preset: 1500 - 8 - 20 - 8 - 16 IV - 16 ICV = 1432, floor to 1424, less 2 and 4 GRE.
		expect(inner({ pppoe: true, tunnel: 'gre', ipsec: 'transport', cipher: 'cbc-sha256' })).toBe(1418);
	});

	it('gives the Ethernet and PPP MTU needed, and warns above 1500', () => {
		const r = run({ mode: 'outer', pppoe: true });
		expect([r.outer, r.ppp]).toEqual([1508, 1500]);
		expect(r.notes).toEqual([['warn', 'The PPPoE link needs an Ethernet MTU of 1508, more than 1500. That works only where the access provider supports RFC 4638.']]);
		expect(run({ mode: 'outer', pppoe: true, want: 1492 }).notes.map(([kind]) => kind)).toEqual(['']);
	});
});

describe('limits', () => {
	it('reports when the overhead leaves no room', () => {
		expect(run({ mtu: 100, tunnel: 'vxlan' }).error).toMatch(/no room/);
		expect(run({ mode: 'outer', want: 60 }).error).toMatch(/at least 68/);
	});

	it('flags an inner MTU too small for IPv6', () => {
		expect(run({ inner: 6, mtu: 1300, tunnel: 'vxlan' }).notes[0]).toEqual(['bad', 'IPv6 needs an MTU of at least 1280; 1250 will not carry IPv6.']);
		expect(run({ inner: 6, mtu: 1330, tunnel: 'vxlan' }).notes).toEqual([]);
	});
});

describe('reading the form', () => {
	it('takes defaults for missing fields and rejects unknown values', () => {
		expect(settingsFrom({})).toEqual(DEFAULTS);
		expect(settingsFrom({ tunnel: 'bogus', cipher: 'rot13', outer: '5' })).toEqual(DEFAULTS);
	});

	it('reads numbers, flags and choices', () => {
		const s = settingsFrom({ mode: 'outer', want: '1400', outer: '6', mpls: '2', tunnel: 'gre', grekey: '1', ipsec: 'tunnel', cipher: 'cbc-sha1', natt: '1' });
		expect(s).toMatchObject({ mode: 'outer', want: 1400, outer: 6, mpls: 2, tunnel: 'gre', grekey: true, ipsec: 'tunnel', cipher: 'cbc-sha1', natt: true });
	});

	it('treats a cleared MTU field as 0, so nothing fits', () => {
		expect(settingsFrom({ mtu: '' }).mtu).toBe(0);
		expect(calculate(settingsFrom({ mtu: '' })).error).toMatch(/no room/);
	});
});

// Every combination of encapsulation, checked for consistency rather than against fixed values.
describe('every combination', () => {
	const tunnels: Tunnel[] = ['none', 'gre', 'ipip', 'vxlan', 'geneve', 'wireguard'];
	const modes: IpsecMode[] = ['none', 'tunnel', 'transport'];
	const ciphers = Object.keys(CIPHERS) as Cipher[];
	const combos: Partial<MtuSettings>[] = [];
	for (const tunnel of tunnels)
		for (const ipsec of modes)
			for (const cipher of ipsec === 'none' ? (['gcm'] as Cipher[]) : ciphers)
				for (const outer of [4, 6] as const)
					for (const natt of ipsec === 'none' ? [false] : [false, true])
						for (const mpls of [0, 2])
							for (const pppoe of [false, true])
								combos.push({ tunnel, ipsec, cipher, outer, natt, mpls, pppoe, grekey: tunnel === 'gre', geneveopts: tunnel === 'geneve' ? 6 : 0 });
	const sum = (r: ReturnType<typeof calculate>) => r.parts.reduce((total, p) => total + p.bytes, 0);

	it('gives the largest inner packet that fits the underlay', () => {
		for (const combo of combos)
			for (const mtu of [1280, 1399, 1400, 1401, 1499, 1500, 9000]) {
				const r = run({ ...combo, mode: 'inner', mtu });
				if (r.error) continue;
				expect(sum(r), JSON.stringify({ ...combo, mtu })).toBe(mtu);
				// The inner MTU fits, and one byte more does not.
				expect(underlay({ ...combo, want: r.inner })).toBeLessThanOrEqual(mtu);
				expect(underlay({ ...combo, want: r.inner + 1 })).toBeGreaterThan(mtu);
			}
	});

	it('gives the smallest underlay that carries the inner packet', () => {
		for (const combo of combos)
			for (const want of [1280, 1400, 1401, 1500, 8950]) {
				const r = run({ ...combo, mode: 'outer', want });
				expect(sum(r), JSON.stringify({ ...combo, want })).toBe(r.outer);
				expect(inner({ ...combo, mtu: r.outer })).toBeGreaterThanOrEqual(want);
				expect(inner({ ...combo, mtu: r.outer - 1 })).toBeLessThan(want);
			}
	});
});
