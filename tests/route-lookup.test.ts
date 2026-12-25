import { describe, expect, it } from 'vitest';
import { ROUTE_SAMPLES } from '../src/lib/route/examples';
import { type Answer, type Lookup, filterOf, lookupEngine, parseTarget } from '../src/lib/route/lookup';
import { codeWords } from '../src/lib/route/words';
import { SAMPLES } from './show-samples';

const engine = lookupEngine();
const look = (text: string, address: string, vrf?: string) => {
	const first = engine({ text, address: '', table: '' });
	const table = first.kind === 'looked-up' ? (first.tables.find((each) => each.label === vrf)?.id ?? '') : '';
	return engine({ text, address, table });
};
const looked = (text: string, address: string, vrf?: string): Lookup => {
	const result = look(text, address, vrf);
	if (result.kind === 'error') throw new Error(result.message);
	return result;
};
const ask = (text: string, address: string, vrf?: string): Answer => {
	const { answer, message } = looked(text, address, vrf);
	if (!answer) throw new Error(message);
	return answer;
};
const ends = ({ paths }: Answer) => paths.map((path) => (path.end === 'port' ? `${path.nextHop} ${path.port}` : path.end));
const brief = (a: Answer) => [a.verdict, a.sure, a.rows[0]?.prefix, ...ends(a)];

// An IOS table that is whole: its heading, a connected route, and a count that fits.
const HEAD = 'Codes: L - local, C - connected, S - static\n\nGateway of last resort is not set\n\n';
const ios = (...lines: string[]) => `${HEAD}C        192.168.1.0/24 is directly connected, Vlan1\nL        192.168.1.1/32 is directly connected, Vlan1\n${lines.join('\n')}`;
const nxos = (...lines: string[]) => `IP Route Table for VRF "default"\n'*' denotes best ucast next-hop\n\n192.168.1.0/24, ubest/mbest: 1/0, attached\n    *via 192.168.1.1, Vlan1, [0/0], 1d, direct\n${lines.join('\n')}`;

describe('the examples', () => {
	const [simple, complex] = ROUTE_SAMPLES;
	const all = (sample: typeof simple) => [sample, ...sample.tries].map(({ address, vrf }) => brief(ask(sample.config, address, vrf)));
	it('end as their labels say', () => {
		expect(all(simple)).toEqual([
			['forward', true, '10.20.5.0/24', '10.0.12.9 GigabitEthernet0/0/1'],
			['forward', true, '10.20.0.0/16', '10.0.13.3 GigabitEthernet0/0/2', '10.0.12.2 GigabitEthernet0/0/1'],
			['forward', true, '10.30.0.0/16', '10.0.13.3 GigabitEthernet0/0/2'],
			['drop', true, '10.0.0.0/8', 'drop'],
			['forward', true, '0.0.0.0/0', '192.0.2.1 GigabitEthernet0/0/0'],
		]);
		expect(all(complex)).toEqual([
			['forward', true, '10.50.20.0/24', '172.16.1.0 Eth1/49', '172.16.2.0 Eth1/50'],
			['unknown', false, '10.50.20.44/32', 'unknown'],
			['none', true, undefined],
			['connected', true, '10.50.10.0/24', '10.50.10.25 Vlan110'],
			['drop', true, '2001:db8:50::/48', 'drop'],
		]);
	});

	it('never give another answer with certainty when a line of the IOS one is missing', () => {
		const lines = simple.config.split('\n');
		const addresses = ['10.20.5.9', '10.20.6.9', '10.30.1.1', '10.99.0.1', '198.51.100.7', '10.0.12.7', '10.255.0.2', '192.0.2.1', '192.0.2.9'];
		const whole = addresses.map((address) => ask(simple.config, address));
		for (let i = 0; i < lines.length; i++) {
			// IOS does not say how many next hops a route has, so this one line leaves no trace.
			if (/^ +\[/.test(lines[i])) continue;
			const text = lines.filter((_, at) => at !== i).join('\n');
			addresses.forEach((address, at) => {
				const now = ask(text, address);
				if (now.sure) expect(brief(now), `without “${lines[i]}”, ${address}`).toEqual(brief(whole[at]));
			});
		}
	});
});

describe('against a plain search', () => {
	// The same rule written another way: compare the bits as text.
	const bitsOf = (n: number) => n.toString(2).padStart(32, '0');
	const dotted = (n: number) => [24, 16, 8, 0].map((shift) => (n >>> shift) & 255).join('.');
	let seed = 7;
	const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;

	it('finds the longest match in random tables, in both forms', () => {
		for (let round = 0; round < 60; round++) {
			const routes = new Map<string, { bits: string; length: number; port: string }>();
			for (let i = 0; i < 40; i++) {
				const length = random(33);
				// Few different bits, so that prefixes nest.
				const value = ((10 << 24) | (random(4) << 22) | (random(4) << 14) | random(8)) >>> 0;
				const network = length ? (value & (0xffffffff << (32 - length))) >>> 0 : 0;
				routes.set(`${dotted(network)}/${length}`, { bits: bitsOf(network).slice(0, length), length, port: `Gi0/${i}` });
			}
			const shuffled = [...routes].sort(() => random(3) - 1);
			const asIos = ios(...shuffled.map(([name, { port }]) => `O        ${name} [110/2] via 172.16.0.1, 1d, ${port}`));
			const asNxos = nxos(...shuffled.map(([name, { port }]) => `${name}, ubest/mbest: 1/0\n    *via 172.16.0.1, ${port}, [110/2], 1d, ospf-1, intra`));
			for (let i = 0; i < 20; i++) {
				const value = ((10 << 24) | (random(4) << 22) | (random(4) << 14) | random(8)) >>> 0;
				const best = [...routes.values()].filter(({ bits }) => bitsOf(value).startsWith(bits)).sort((a, b) => b.length - a.length)[0];
				for (const text of [asIos, asNxos]) {
					const found = ask(text, dotted(value));
					expect([found.sure, ...ends(found)]).toEqual([true, ...(best ? [`172.16.0.1 ${best.port}`] : [])]);
				}
			}
		}
	});
});

describe('what the paste may be missing', () => {
	const whole = ios('      10.0.0.0/8 is variably subnetted, 2 subnets, 2 masks', 'O        10.1.0.0/16 [110/2] via 192.168.1.2, 1d, Vlan1', 'O        10.1.1.1/32 [110/2] via 192.168.1.3, 1d, Vlan1');
	it('is certain of a whole table', () => expect(ask(whole, '10.1.2.3')).toMatchObject({ sure: true, doubts: [] }));

	it('sees a filtered command, unless nothing can be longer', () => {
		for (const filter of ['ospf', '| include 10.1', 'static', '10.0.0.0 255.0.0.0 longer-prefixes']) {
			const text = `R1#show ip route ${filter}\n${whole}\nR1#`;
			expect(ask(text, '10.1.2.3').sure, filter).toBe(false);
			expect(ask(text, '10.1.1.1').sure, filter).toBe(true);
		}
		expect(ask(`R1#sh ip ro vrf RED\nRouting Table: RED\n${whole}\nR1#`, '10.1.2.3').sure).toBe(true);
	});
	it('reads which commands are filtered', () => {
		expect(['show ip route', 'sh ip ro vrf RED', 'show ip route vrf all', 'show ip route detail vrf A', 'show ip route | no-more', 'show ip route vrf RED bgp', 'show ip route | i 10'].map(filterOf)).toEqual(['', '', '', '', '', 'bgp', '| i 10']);
	});
	it('takes the NX-OS output for this very address', () => {
		const text = (asked: string) => `sw1# show ip route ${asked}\nIP Route Table for VRF "default"\n\n10.1.0.0/16, ubest/mbest: 1/0\n    *via 192.168.1.2, Vlan1, [110/2], 1d, ospf-1, intra\nsw1#`;
		expect(ask(text('10.1.2.3'), '10.1.2.3').doubts.filter((d) => d.includes('leaves routes out'))).toEqual([]);
		expect(ask(text('10.1.9.9'), '10.1.2.3').sure).toBe(false);
	});
	it('takes “| begin Gateway” as the whole table', () => {
		const text = `R1#show ip route | begin Gateway\n${whole.slice(whole.indexOf('Gateway'))}\nR1#`;
		expect(ask(text, '10.1.2.3')).toMatchObject({ sure: true, doubts: [] });
		expect(ask(text.replace(/.*10\.1\.1\.1.*\n/, ''), '10.1.2.3').sure).toBe(false);
	});
	it('counts the routes under a heading', () => {
		const cut = whole.split('\n').slice(0, -1).join('\n');
		expect(ask(cut, '10.1.2.3').doubts).toEqual(['Line 7 says there are 2 routes in 10.0.0.0/8, and the paste has 1.']);
		// Another network's count says nothing about this address.
		expect(ask(cut, '192.168.1.9').sure).toBe(true);
	});
	it('counts IPv6 routes', () => {
		expect(ask(SAMPLES.ipv6Routes, '2001:db8:3::1', 'VRF BLUE')).toMatchObject({ sure: true });
		expect(ask(SAMPLES.ipv6Routes.replace('6 entries', '7 entries'), '2001:db8:3::1', 'VRF BLUE').sure).toBe(false);
	});
	it('sees output that stops at the pager, and not a pager in the middle', () => {
		expect(ask(`${nxos()}\n --More-- `, '192.168.1.5').sure).toBe(false);
		expect(ask(`${nxos()}\n --More-- sw1# `, '192.168.1.5').sure).toBe(false);
		expect(ask(nxos(' --More--\b\b\b        \b\b\b10.1.0.0/16, ubest/mbest: 1/0', '    *via 192.168.1.2, Vlan1, [1/0], 1d, static'), '10.1.0.1')).toMatchObject({ sure: true });
		expect(ask(nxos(' --More-- ', '10.1.0.0/16, ubest/mbest: 1/0', '    *via 192.168.1.2, Vlan1, [1/0], 1d, static'), '10.1.0.1')).toMatchObject({ sure: true });
	});
	it('sees a table without its heading, or without connected routes', () => {
		expect(ask('O        10.1.0.0/16 [110/2] via 10.0.0.1, 1d, Vlan1', '10.1.2.3').doubts[0]).toMatch(/^The heading/);
		expect(ask(`${HEAD}O        10.1.0.0/16 [110/2] via 10.0.0.1, 1d, Vlan1`, '10.1.2.3').doubts[0]).toMatch(/no connected route/);
	});
	it('does not say "no route" when the default route was left out', () => {
		const text = ios().replace('is not set', 'is 192.168.1.9 to network 0.0.0.0');
		expect(ask(text, '10.1.1.1')).toMatchObject({ verdict: 'unknown', sure: false });
		expect(ask(ios(), '10.1.1.1')).toMatchObject({ verdict: 'none', sure: true });
	});
	it('stops at a line for this address that it cannot read', () => {
		const odd = ['R        10.1.0.0/16 is possibly down, routing via 192.168.1.7, Vlan1', 'O        10.1.0.0 255.255.0.0 [110/2] via 192.168.1.7, 1d, Vlan1', 'O        10.1.0.0 [110/2] via 192.168.1.7, 1d, Vlan1'];
		for (const line of odd) {
			const text = ios('S        10.0.0.0/8 [1/0] via 192.168.1.2', line);
			expect(ask(text, '10.1.2.3').doubts[0] ?? '', line).toMatch(/could not be read/);
			expect(ask(text, '172.16.0.1').sure, line).toBe(true);
		}
	});
	it('does not take a length from the group above a heading it cannot read', () => {
		const text = ios('      172.16.0.0/30 is subnetted, 1 subnets', 'O        172.16.0.0 [110/2] via 192.168.1.2, 1d, Vlan1', '      10.0.0.0 255.255.255.0 is subnetted, 1 subnets', 'O        10.1.1.0 [110/2] via 192.168.1.2, 1d, Vlan1');
		expect(ask(text, '10.1.1.1').sure).toBe(false);
		expect(brief(ask(text, '172.16.0.1'))).toEqual(['forward', true, '172.16.0.0/30', '192.168.1.2 Vlan1']);
	});
	it('names a line cut in two', () => {
		const text = ios('O        10.1.0.0/16 [110/2] via 192.168.1.2, 1d, GigabitEther', 'net0/0/2', 'O        10.2.0.0/16 [110/2] via 192.168.1.2, 1d, Vlan1');
		expect(ask(text, '10.1.2.3').doubts[0]).toMatch(/right after 10.1.0.0\/16, could not be read: “net0\/0\/2”/);
		expect(ask(text, '10.2.2.3').sure).toBe(true);
	});
	it('passes over a log message between the lines', () => {
		const text = ios('O        10.1.0.0/16 [110/2] via 192.168.1.2, 1d, Vlan1', '*Dec 25 07:00:01.123: %SYS-5-CONFIG_I: Configured from console by vty0', '                     [110/2] via 192.168.1.3, 1d, Vlan1');
		expect(brief(ask(text, '10.1.2.3'))).toEqual(['forward', true, '10.1.0.0/16', '192.168.1.2 Vlan1', '192.168.1.3 Vlan1']);
	});
	it('does not choose between two outputs in one paste', () => {
		const route = (hop: string) => `O        10.1.0.0/16 [110/2] via ${hop}, 1d, Vlan1`;
		expect(ask(ios(route('192.168.1.2'), route('192.168.1.3')), '10.1.2.3').verdict).toBe('unknown');
		expect(ask(ios(route('192.168.1.2'), route('192.168.1.2')), '10.1.2.3')).toMatchObject({ verdict: 'forward', sure: true });
	});
	it('uses the last output of a command that was run twice', () => {
		const run = (hop: string) => `R1#show ip route\n${ios(`S        10.1.0.0/16 [1/0] via ${hop}, Vlan1`)}\n`;
		expect(ends(ask(`${run('192.168.1.2')}${run('192.168.1.3')}R1#`, '10.1.2.3'))).toEqual(['192.168.1.3 Vlan1']);
	});
});

describe('next hops', () => {
	it('follows several look-ups, and a loop to its end', () => {
		const text = ios('B        10.1.0.0/16 [200/0] via 10.2.0.1, 1d', 'B        10.2.0.0/16 [200/0] via 10.3.0.1, 1d', 'S        10.3.0.0/16 [1/0] via 192.168.1.2');
		expect(ask(text, '10.1.0.1').paths).toEqual([{ end: 'port', nextHop: '192.168.1.2', port: 'Vlan1', through: ['10.2.0.1 takes 10.2.0.0/16', '10.3.0.1 takes 10.3.0.0/16', '192.168.1.2 takes 192.168.1.0/24'], reason: '', lines: [7, 8, 9, 5] }]);
		expect(ask(ios('B        10.1.0.0/16 [200/0] via 10.2.0.1, 1d', 'B        10.2.0.0/16 [200/0] via 10.1.0.1, 1d'), '10.1.0.1')).toMatchObject({ verdict: 'unknown', sure: false });
		expect(ask(ios('S        10.0.0.0/8 [1/0] via 10.1.1.1'), '10.2.0.1').why.at(-1)).toMatch(/leads back to 10.0.0.0\/8/);
	});
	it('ends at Null0, also after a look-up', () => {
		expect(ask(ios('D        10.0.0.0/8 is a summary, 00:12:10, Null0', 'B        172.16.0.0/16 [200/0] via 10.1.1.1, 1d'), '10.9.9.9').why.at(-1)).toMatch(/as a summary does/);
		expect(ask(ios('D        10.0.0.0/8 is a summary, 00:12:10, Null0', 'B        172.16.0.0/16 [200/0] via 10.1.1.1, 1d'), '172.16.9.9').verdict).toBe('drop');
	});
	it('keeps equal and unequal paths, and leaves out what NX-OS does not use', () => {
		const unequal = ask(ios('D        10.1.0.0/16 [90/2816] via 192.168.1.2, 1d, Vlan1', '                     [90/3072] via 192.168.1.3, 1d, Vlan1'), '10.1.2.3');
		expect(ends(unequal)).toHaveLength(2);
		expect(unequal.why.at(-1)).toContain('the metrics differ');
		const text = nxos('10.1.0.0/16, ubest/mbest: 1/1', '    *via 192.168.1.2, Vlan1, [1/0], 1d, static', '    via 192.168.1.3, Vlan1, [5/0], 1d, static', '    **via 192.168.1.4, Vlan1, [1/0], 1d, static');
		expect(ends(ask(text, '10.1.2.3'))).toEqual(['192.168.1.2 Vlan1']);
		const short = nxos('10.1.0.0/16, ubest/mbest: 2/0', '    *via 192.168.1.2, Vlan1, [1/0], 1d, static');
		expect(ask(short, '10.1.2.3').doubts).toEqual(['Line 6 says 10.1.0.0/16 has 2 next hops in use, and the paste has 1.']);
	});
	it('goes to the VRF a next hop names', () => {
		const leak = 'R1#show ip route vrf RED\nRouting Table: RED\n' + ios('B        10.1.0.0/16 is directly connected (BLUE), 1d, Vlan7', 'B        10.2.0.0/16 [20/0] via 172.16.0.1 (BLUE), 1d') + '\nR1#';
		expect(brief(ask(leak, '10.1.2.3', 'VRF RED'))).toEqual(['forward', true, '10.1.0.0/16', '10.1.2.3 Vlan7']);
		expect(ask(leak, '10.2.2.3', 'VRF RED').why.at(-1)).toBe('172.16.0.1 is looked up in the IPv4 table of VRF BLUE, which is not in the paste.');
	});
	it('says a route without its next hop is cut', () => {
		expect(ask(ios('O        10.1.0.0/16'), '10.1.2.3').why.at(-1)).toMatch(/is not in the paste/);
	});
	it('takes the gateway of last resort without a default route', () => {
		const text = ios('R        172.16.0.0/16 [120/1] via 192.168.1.9, 00:00:05, Vlan1').replace('is not set', 'is 192.168.1.9 to network 172.16.0.0');
		expect(brief(ask(text, '10.1.1.1'))).toEqual(['forward', true, undefined, '192.168.1.9 Vlan1']);
	});
	it('knows the device’s own addresses, and says when it cannot', () => {
		expect(ask(ios(), '192.168.1.1').verdict).toBe('own');
		expect(ask(ios().replace(/^L.*\n/m, ''), '192.168.1.1').notes[0]).toMatch(/no local \(L\) routes/);
		expect(ask(ios(), '192.168.1.255').notes[0]).toMatch(/broadcast address/);
		expect(ask(nxos('192.168.1.3/32, ubest/mbest: 1/0, attached', '    *via 192.168.1.3, Vlan1, [0/0], 1d, hsrp'), '192.168.1.3').headline).toContain('virtual address (HSRP)');
		expect(ask(SAMPLES.ipv6Routes, '2001:db8:1::1', 'VRF BLUE').verdict).toBe('own');
		expect(ask(SAMPLES.ipv6Routes, '2001:db8:1::77', 'VRF BLUE').verdict).toBe('connected');
	});
	it('knows a loopback, which has no local route on IOS', () => {
		const text = ios('C        10.255.0.1/32 is directly connected, Loopback0', 'C        10.254.0.0/24 is directly connected, Loopback1');
		expect(ask(text, '10.255.0.1').headline).toBe('10.255.0.1 is an address of the device itself, on Loopback0.');
		expect(ask(text, '10.254.0.9').notes[0]).toMatch(/no other device/);
		expect(ask(text, '192.168.1.9').why.at(-1)).toMatch(/found with ARP/);
	});
	it('reads IPv6 next hops, link-local ones too', () => {
		expect(ends(ask(SAMPLES.ipv6Routes, '2001:db8:5::1', 'VRF BLUE'))).toEqual(['fe80::2 GigabitEthernet0/0', 'fe80::1 GigabitEthernet0/0']);
		expect(ends(ask(SAMPLES.ipv6Routes, '2001:db8:ffff::1', 'VRF BLUE'))).toEqual(['2001:db8:1::9 GigabitEthernet0/0']);
	});
});

describe('what is not looked up', () => {
	it('refuses other output', () => {
		const message = (text: string) => look(text, '10.1.1.1');
		expect(message('Routing entry for 10.1.1.0/24\n  Known via "ospf 1", distance 110, metric 2')).toMatchObject({ kind: 'error', message: expect.stringContaining('Paste the whole table') });
		expect(message('VRF: default\nCodes: C - connected, S - static\n\n C        10.1.1.0/24 is directly connected, Ethernet1')).toMatchObject({ kind: 'error', message: expect.stringContaining('Arista') });
		expect(message('Codes: K - kernel route, C - connected\n\nO>* 10.1.2.0/24 [110/2] via 192.168.1.7, eth0, 1d')).toMatchObject({ kind: 'error', message: expect.stringContaining('Linux') });
		expect(message('hostname R1\ninterface Vlan1\n ip address 10.1.1.1 255.255.255.0')).toMatchObject({ kind: 'error' });
	});
	it('refuses addresses that are not routed or not one address', () => {
		for (const address of ['224.0.0.5', '127.0.0.1', '255.255.255.255', '0.0.0.0', 'ff02::1', 'fe80::1', '::1', '::', '10.1.1', '10.1.1.0/24', 'host']) expect(looked(ios(), address), address).toMatchObject({ answer: null, message: expect.stringMatching(/./) });
		expect(looked(ios(), '2001:db8::1').message).toMatch(/no IPv6 routes/);
		expect(parseTarget(' 10.1.1.1/32 ')).toEqual({ family: 4, value: 0x0a010101n });
	});
	it('offers each VRF of each device', () => {
		expect(looked(SAMPLES.nxos, '').tables.map((table) => table.label)).toEqual(['Default VRF', 'VRF tenant']);
	});
	it('names route codes', () => expect(['O*E2', 'S*', 'B   +', 'i*L1', 'D EX', 'X'].map(codeWords)).toEqual(['OSPF external type 2 (O E2)', 'static (S)', 'BGP (B)', 'IS-IS level 1 (i L1)', 'EIGRP external (D EX)', 'X']));
});
