// The config sanitizer on show output: what the device prints stays, what the owner chose goes, and the
// site's other tools read the output as they read the original.
import { describe, expect, it } from 'vitest';
import { BEST_PATH_SAMPLES } from '../src/lib/bestpath/examples';
import { parseBgpOutput } from '../src/lib/bestpath/parse';
import { OSPF_SAMPLES } from '../src/lib/ospf/examples';
import { parseAny } from '../src/lib/ospf/versions';
import { ROUTE_SAMPLES } from '../src/lib/route/examples';
import { lookUp } from '../src/lib/route/lookup';
import { DEFAULTS, Sanitizer, outputText } from '../src/lib/sanitize/sanitize';
import { type Reading, readShow } from '../src/lib/show/parse';
import { SAMPLES } from './show-samples';

const run = (text: string, options: Partial<typeof DEFAULTS> = {}) => {
	const result = new Sanitizer().run(text, { ...DEFAULTS, ...options });
	return { ...result, text: outputText(result.lines), words: result.checks.filter((c) => c.kind === 'word').map((c) => c.word) };
};

// Fields that hold what the owner chose: only whether they are there can be compared.
const OWNED = /^(Name|Description|Next hop|Address|VRF|Source|Active|Standby|Virtual address|Master|Port ID)$/;
const shape = ({ tables, read }: Reading) => ({
	read: [...read],
	tables: tables.map(({ kind, format, repeated, facts, items }) => ({
		kind,
		format,
		repeated,
		facts: facts.map((fact) => [fact.kind, fact.line]),
		items: [...items.values()].map(({ fields, up, uptime, route }) => ({
			up,
			uptime,
			fields: fields.map(([label, value]) => [label, OWNED.test(label) ? !!value : value]),
			route: route && { length: route.length, code: route.code, says: route.says, hops: route.hops.map(({ address, vrf, port, form, best, metric }) => [!!address, vrf === null ? null : !!vrf, port, form, best, metric]) },
		})),
	})),
});

const outputs: [string, string][] = [...Object.entries(SAMPLES), ...ROUTE_SAMPLES.map(({ id, config }): [string, string] => [`route ${id}`, config])];

describe('tables of show output', () => {
	for (const [name, text] of outputs) {
		it(`reads the same in the output: ${name}`, () => {
			// The replacements are random, and a longer address must not move a column out of reach.
			for (let round = 0; round < 15; round++) {
				const out = run(text);
				expect(out.words).toEqual([]);
				expect(shape(readShow(out.text)), out.text).toEqual(shape(readShow(text)));
			}
		});
	}

	it('sends an address of the route lookup’s examples to the same route', () => {
		for (const { config, address, vrf, tries } of ROUTE_SAMPLES)
			for (const each of [{ address, vrf }, ...tries]) {
				const sanitizer = new Sanitizer();
				const clean = (text: string) => outputText(sanitizer.run(text, DEFAULTS).lines);
				const look = (text: string, to: string) => {
					const reading = readShow(text);
					const { tables } = lookUp(reading, text, '', '') as { tables: { id: string; label: string }[] };
					const table = tables[each.vrf ? 1 : 0].id;
					return JSON.stringify(lookUp(reading, text, to, table)).match(/"(?:line|lastLine|verdict|kind)":[^,}]+/g);
				};
				// The address goes through the sanitizer in the same paste as the table.
				const out = clean(`${config}\n!\nip host x ${each.address}`).split('\n');
				expect(look(out.slice(0, -2).join('\n'), out.at(-1)!.split(' ').at(-1)!)).toEqual(look(config, each.address));
			}
	});
});

describe('the detail of a BGP prefix', () => {
	for (const { id, config } of BEST_PATH_SAMPLES)
		it(`has the same paths in the output: ${id}`, () => {
			const out = run(config);
			expect(out.words).toEqual([]);
			const paths = (text: string) => {
				const { platform, paths, notes, problems, unreadPaths, listedBest } = parseBgpOutput(text);
				return { platform, notes, problems, unreadPaths, listedBest, paths: paths.map(({ path, multipath, routerReason, line }) => ({ multipath, routerReason, line, origin: path.origin, med: path.med, localPref: path.localPref, weight: path.weight, igpMetric: path.igpMetric, peer: !!path.peer, asPath: path.asPath, kind: path.kind, invalid: path.invalid, best: path.routerBest, clusters: path.clusterListLength })) };
			};
			expect(paths(out.text)).toEqual(paths(config));
		});

	it('replaces public AS numbers in the path, the communities and the aggregator', () => {
		const text = `edge1#show ip bgp 8.8.8.0
BGP routing table entry for 8.8.8.0/24, version 12
Paths: (2 available, best #1, table ACME)
  Advertised to update-groups:
     1          2
  Refresh Epoch 1
  3356 15169, (aggregated by 15169 8.8.4.4), (received & used)
    9.9.9.1 (via vrf ACME) from 9.9.9.1 (9.9.9.1)
      Origin IGP, localpref 100, valid, external, best
      Community: 3356:3 3356:22 65000:100
      Extended Community: RT:3356:1
      rx pathid: 0, tx pathid: 0x0
  Refresh Epoch 1
  174 {15169,3356}
    9.9.9.5 from 9.9.9.5 (9.9.9.5)
      Origin IGP, localpref 100, valid, external`;
		const out = run(text);
		expect(out.text).not.toMatch(/\b(?:3356|15169|174)\b|ACME|8\.8\.|9\.9\.9/);
		expect(out.text).toContain('\n     1          2\n');
		expect(out.text).toContain('65000:100');
		const [a, b] = /^ {2}(\d+) (\d+), \(aggregated by \2 /m.exec(out.text)!.slice(1);
		expect(out.text).toContain(`Community: ${a}:3 ${a}:22`);
		expect(out.text).toContain(`RT:${a}:1`);
		expect(out.text).toContain(`{${b},${a}}`);
		expect(out.words).toEqual([]);
	});
});

describe('the detail of an EVPN route', () => {
	it('replaces the addresses and AS numbers inside longer words', () => {
		const out = run(`leaf# show bgp l2vpn evpn 10.1.1.1
BGP routing table information for VRF default, address family L2VPN EVPN
Route Distinguisher: 3356:1
BGP routing table entry for [2]:[0]:[0]:[48]:[5254.0012.3456]:[32]:[10.1.1.1]/272, version 5
Paths: (1 available, best #1)
  Path type: internal, path is valid, is best path, no labeled nexthop
             Imported from 3356:1:[2]:[0]:[0]:[48]:[5254.0012.3456]:[32]:[10.1.1.1]/272
  AS-Path: NONE, path sourced internal to AS
    10.9.9.9 (metric 41) from 10.9.9.1 (10.9.9.1)
      Origin IGP, MED not set, localpref 100, weight 0
      Received label 10100 50001
      Extcommunity: RT:3356:10100 RT:10.9.9.9:5 ENCAP:8 Router MAC:5254.00ab.cdef`);
		expect(out.text).not.toMatch(/3356|5254|10\.1\.1\.1|10\.9\.9|cdef/);
		expect(out.text).toMatch(/\[32\]:\[10\.\d+\.\d+\.1\]\/272/);
		expect(out.text).toMatch(/RT:64496:10100 RT:10\.\d+\.\d+\.9:5 ENCAP:8 Router MAC:0200\.0000\.0002/);
		expect(out.words).toEqual([]);
	});
});

describe('an OSPF database', () => {
	for (const { id, config } of OSPF_SAMPLES)
		it(`has the same links, lengths and costs in the output: ${id}`, () => {
			const out = run(config);
			expect(out.words).toEqual([]);
			// Addresses and IDs are bigint or text with digits; what is left is the shape of the area.
			const shape = (text: string) => JSON.stringify(parseAny(text), (key, value) => (typeof value === 'bigint' ? 'n' : key !== 'text' && typeof value === 'string' && /\d[.:]/.test(value) ? 'a' : value));
			expect(shape(out.text)).toBe(shape(config));
			// Every network of a known length is still one.
			const parsed = parseAny(out.text).parsed;
			expect(parsed.problems).toEqual([]);
			for (const { length, network } of parsed.externals) expect(network & ((1n << BigInt((parseAny(out.text).version === 3 ? 128 : 32) - length)) - 1n)).toBe(0n);
		});
});

describe('what the owner chose, in show output', () => {
	it('replaces a VRF, a process and a device by one name everywhere, also in the command', () => {
		const out = run(`acme-r1#show ip route vrf ACME
Routing Table: ACME
Codes: L - local, C - connected

S        10.1.0.0/16 [1/0] via 10.2.0.1 (ACME)
acme-r1#show ip route | include ACME
acme-leaf# show ip route
IP Route Table for VRF "ACME"

10.3.0.0/16, ubest/mbest: 1/0
    *via 10.9.9.9%ACME, Vlan10, [110/41], 1d02h, ospf-UNDERLAY, intra
acme-leaf# show ip ospf neighbors
 OSPF Process ID UNDERLAY VRF ACME
 Total number of neighbors: 0`);
		expect(out.text).not.toMatch(/acme|underlay/i);
		expect(out.text).toContain('device-1#show ip route vrf VRF-1\nRouting Table: VRF-1\n');
		expect(out.text).toMatch(/%VRF-1, Vlan10, \[110\/41\], 1d02h, ospf-PROC-1, intra/);
		expect(out.text).toContain('OSPF Process ID PROC-1 VRF VRF-1');
	});

	it('gives a name in a configuration and in show output one replacement', () => {
		const out = run('vrf definition ACME\n!\nr1#show ip route vrf ACME\nRouting Table: ACME\nCodes: C - connected\n\nC        10.1.0.0/24 is directly connected, Vlan10');
		expect(out.text.match(/VRF-1/g)).toHaveLength(3);
		expect(out.text).not.toContain('ACME');
	});

	it('replaces public AS numbers in a BGP summary and a route, and leaves the counters', () => {
		const out = run(`r1#show ip bgp summary
BGP router identifier 10.0.0.1, local AS number 3356

Neighbor        V           AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd
10.0.0.2        4          174    3356     174        5    0    0 8w0d          120
2A00:1234:5678:9ABC::2
                4         1299     100     101        5    0    0 1d02h           7
leaf# show ip route
IP Route Table for VRF "default"

10.3.0.0/16, ubest/mbest: 1/0
    *via 10.9.9.9, [200/0], 1d02h, bgp-3356, internal, tag 174`);
		expect(out.text).toMatch(/local AS number 64496\n/);
		expect(out.text).toMatch(/4 +64497 +3356 +174 +5/);
		expect(out.text).toMatch(/4 +64498 +100 +101/);
		expect(out.text).toContain('bgp-64496, internal');
		// A number that may only look like one is pointed at.
		expect(out.checks.filter((c) => c.kind === 'left').map((c) => c.word)).toContain('3356');
	});

	it('replaces an address written in hexadecimal', () => {
		const text = (address: string, hex: string) => `IP Route Table for VRF "default"\n\n10.3.0.0/16, ubest/mbest: 1/0\n    *via ${address}, [200/0], 1d02h, bgp-65000, internal, tag 65000, segid: 50001 tunnelid: ${hex} encap: VXLAN`;
		const out = run(text('10.9.9.9', '0xa090909'));
		const [, address, hex] = /via ([\d.]+), .* tunnelid: 0x([0-9a-f]+)/.exec(out.text)!;
		expect(hex).not.toBe('a090909');
		expect(address.split('.').map((n) => Number(n).toString(16).padStart(2, '0')).join('').replace(/^0/, '')).toBe(hex);
		expect(run(text('10.9.9.9', '0xa090909'), { addresses: false }).text).toContain('0xa090909');
	});

	const interfaces = `Port      Name               Status       Vlan       Duplex  Speed Type
Gi1/0/1   to shutdown 10     connected    1          a-full a-1000 10/100/1000BaseTX
Gi1/0/2   password hunter2   connected    1          a-full a-1000 10/100/1000BaseTX`;
	it('removes the name of an interface also when it is made of command words', () => {
		const out = run(interfaces);
		expect(out.text).not.toMatch(/shutdown|hunter2/);
		expect(out.text.split('\n')[1]).toBe('Gi1/0/1   <removed>          connected    1          a-full a-1000 10/100/1000BaseTX');
		expect(out.counts.texts).toBe(2);
	});

	it('takes a password out of a name that the visitor keeps', () => {
		const out = run(interfaces, { text: false });
		expect(out.text).toContain('to shutdown 10');
		expect(out.text).not.toContain('hunter2');
		expect(out.checks.map((c) => c.kind)).toContain('secret');
	});

	it('leaves names and addresses when the visitor keeps them', () => {
		for (const [, text] of outputs) expect(run(text, { names: false, addresses: false, text: false }).text).toBe(text);
	});
});

describe('where the words of show output may not stay', () => {
	it('replaces them in a configuration, also right after show output', () => {
		const detail = 'r1#show ip bgp 10.0.0.0\nBGP routing table entry for 10.0.0.0/8, version 2\nPaths: (1 available, best #1, table default)\n  Local\n    0.0.0.0 from 0.0.0.0 (10.1.1.1)\n      Origin IGP, metric 0, localpref 100, weight 32768, valid, sourced, local, best\n';
		for (const before of ['', detail, `${SAMPLES.ipv6Ospf}\n`, `${SAMPLES.iosInterfaces}\n`]) {
			const out = run(`${before}hostname Epoch\nusername Idle password 0 Originator\nenable secret Advertised\nfrobnicate NVRAM`);
			expect(out.text.split('\n').slice(-4).join('\n')).toMatch(/^hostname device-\d\nusername user-1 password 0 <removed>\nenable secret <removed>\nword-\d+ word-\d+$/);
		}
	});

	it('removes a password that stands inside a detail', () => {
		const out = run('BGP routing table entry for 10.0.0.0/8, version 2\n  Password: shutdown');
		expect(out.text).toMatch(/ <removed>$/);
	});

	it('says which command has output it does not know', () => {
		const out = run('r1#show inventory\nNAME: "Chassis", DESCR: "Cisco C9300-48P"\nr1#show ip interface brief\nInterface              IP-Address      OK? Method Status                Protocol\nVlan1                  10.0.0.1        YES NVRAM  up                    up\nr1#show running-config\nhostname r1');
		expect(out.checks.filter((c) => c.kind === 'block')).toEqual([{ kind: 'block', lines: [1], message: expect.stringContaining('does not know the output') }]);
	});
});

describe('device IDs of CDP and LLDP', () => {
	it('replaces the name as in the prompt, and the domain and serial number', () => {
		const out = run(SAMPLES.nxosSwitch.replaceAll('mgmt-sw             ', 'leaf1.acme.example  ').replace('spine1.example.net', 'spine1.acme.example'));
		expect(out.text).not.toMatch(/acme|leaf1|spine1|FOX1234/);
		const lines = out.text.split('\n');
		expect(lines[0]).toBe('device-1# show port-channel summary');
		expect(lines).toContain('device-2.domain-1(serial-1)');
		expect(out.text).toMatch(/\ndevice-1\.domain-1 +mgmt0 +173 +S I +WS-C3560X-48 +Gig0\/48\n/);
	});

	it('replaces a name that touches the port, has spaces, or is an address', () => {
		const row = (id: string) => `Device ID           Local Intf     Hold-time  Capability      Port ID\n${id.padEnd(20)}Gi1/0/2        120        B               Gi2/0/24`;
		for (const id of ['building-4-access-07', 'door camera 2', '0011.2233.44bb', '00:11:22:33:44:bb', '10.20.30.40']) {
			const out = run(row(id));
			expect(out.text, id).not.toMatch(/building|camera|door|2233|22:33|10\.20\.30\.40/);
			expect(out.text.split('\n')[1].indexOf('Gi1/0/2'), id).toBe(20);
			expect(out.text, id).toMatch(/ Gi1\/0\/2 +120 +B +Gi2\/0\/24$/);
			expect(out.words).toEqual([]);
		}
		expect(run(row('10.20.30.40'), { names: false }).text).not.toContain('10.20.30.40');
	});
});
