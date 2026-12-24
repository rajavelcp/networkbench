import { describe, expect, it } from 'vitest';
import { parseDatabase } from '../src/lib/ospf/parse';
import { type Database, type ExternalLsa, type NetworkLsa, type RouterLink, type RouterLsa, type SummaryLsa, hopKey, idText, spf } from '../src/lib/ospf/spf';
import { LS_INFINITY } from '../src/lib/ospf/table';
import { ip } from './fixtures/ospf-random';

// One area in IOS-XE's form, after the samples in the IOS OSPF command reference: R1 (an ABR)
// and R2 on a point-to-point /30, R1, R2 and R3 on a LAN with R3 as DR. Documentation
// addresses.
const IOS = `R1#show ip ospf database router

            OSPF Router with ID (192.0.2.1) (Process ID 1)

                Router Link States (Area 0)

  LS age: 312
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.1
  Advertising Router: 192.0.2.1
  LS Seq Number: 80000006
  Checksum: 0x4E7B
  Length: 72
  Area Border Router
  Number of Links: 4

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.2
     (Link Data) Router Interface address: 198.51.100.1
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.0
     (Link Data) Network Mask: 255.255.255.252
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Transit Network
     (Link ID) Designated Router address: 10.0.0.3
     (Link Data) Router Interface address: 10.0.0.1
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 192.0.2.1
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

  LS age: 1290
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.2
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000004
  Checksum: 0x1A2B
  Length: 60
  Number of Links: 3

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.1
     (Link Data) Router Interface address: 198.51.100.2
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.0
     (Link Data) Network Mask: 255.255.255.252
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Transit Network
     (Link ID) Designated Router address: 10.0.0.3
     (Link Data) Router Interface address: 10.0.0.2
      Number of MTID metrics: 0
       TOS 0 Metrics: 5

  LS age: 40
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.3
  Advertising Router: 192.0.2.3
  LS Seq Number: 80000002
  Checksum: 0x2B3C
  Length: 48
  AS Boundary Router
  Number of Links: 2

    Link connected to: a Transit Network
     (Link ID) Designated Router address: 10.0.0.3
     (Link Data) Router Interface address: 10.0.0.3
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 203.0.113.0
     (Link Data) Network Mask: 255.255.255.0
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

R1#show ip ospf database network

            OSPF Router with ID (192.0.2.1) (Process ID 1)

                Net Link States (Area 0)

  Routing Bit Set on this LSA in topology Base with MTID 0
  LS age: 40
  Options: (No TOS-capability, DC)
  LS Type: Network Links
  Link State ID: 10.0.0.3 (address of Designated Router)
  Advertising Router: 192.0.2.3
  LS Seq Number: 80000003
  Checksum: 0x3C4D
  Length: 36
  Network Mask: /24
        Attached Router: 192.0.2.3
        Attached Router: 192.0.2.1
        Attached Router: 192.0.2.2
`;

// The same area as NX-OS is read to print it (see the readings in parse.ts).
const NXOS = `        OSPF Router with ID (192.0.2.1) (Process ID 1 VRF default)

                Router Link States (Area 0.0.0.0)

   LS age: 312
   Options: 0x2 (No TOS-capability, No DC)
   LS Type: Router Links
   Link State ID: 192.0.2.1
   Advertising Router: 192.0.2.1
   LS Seq Number: 0x80000006
   Checksum: 0x4e7b
   Length: 48
    Area border router
    Number of links: 2

     Link connected to: a Router (point-to-point)
      (Link ID) Neighboring Router ID: 192.0.2.2
      (Link Data) Router Interface address: 198.51.100.1
       Number of TOS metrics: 0
         TOS   0 Metric: 40

     Link connected to: a Stub Network
      (Link ID) Network/Subnet Number: 198.51.100.0
      (Link Data) Network Mask: 255.255.255.252
       Number of TOS metrics: 0
         TOS   0 Metric: 40

   LS age: 1290
   Options: 0x2 (No TOS-capability, No DC)
   LS Type: Router Links
   Link State ID: 192.0.2.2
   Advertising Router: 192.0.2.2
   LS Seq Number: 0x80000004
   Checksum: 0x1a2b
   Length: 48
    Number of links: 2

     Link connected to: a Router (point-to-point)
      (Link ID) Neighboring Router ID: 192.0.2.1
      (Link Data) Router Interface address: 198.51.100.2
       Number of TOS metrics: 0
         TOS   0 Metric: 40

     Link connected to: a Stub Network
      (Link ID) Network/Subnet Number: 192.0.2.2
      (Link Data) Network Mask: 255.255.255.255
       Number of TOS metrics: 0
         TOS   0 Metric: 1
`;

describe('parseDatabase: IOS-XE', () => {
	const parsed = parseDatabase(IOS);

	it('reads every LSA and link, with nothing left unread', () => {
		expect(parsed.problems).toEqual([]);
		expect(parsed.notes).toEqual([]);
		expect(parsed.limits).toEqual([]);
		expect(idText(parsed.routerId!)).toBe('192.0.2.1');
		expect(parsed.areas).toHaveLength(1);
		const [area] = parsed.areas;
		expect(area.name).toBe('0');
		expect(area.db.routers.map((r) => [idText(r.id), r.links.length, !!r.abr, !!r.asbr])).toEqual([
			['192.0.2.1', 4, true, false],
			['192.0.2.2', 3, false, false],
			['192.0.2.3', 2, false, true],
		]);
		expect(area.db.routers[0].links[2]).toEqual({ kind: 'transit', dr: 0x0a000003n, address: 0x0a000001n, metric: 1 });
		expect(area.db.routers[0].links[3]).toEqual({ kind: 'stub', network: 0xc0000201n, length: 32, metric: 1 });
		expect(area.db.networks).toEqual([{ id: 0x0a000003n, dr: 0xc0000203n, age: 40, length: 24, attached: [0xc0000203n, 0xc0000201n, 0xc0000202n] }]);
	});

	it('gives the engine what it needs', () => {
		const r = spf(parsed.areas[0].db, parsed.routerId!);
		expect(r.notes).toEqual([]);
		const to = (p: string) => r.routes.find((x) => `${idText(x.network)}/${x.length}` === p)!;
		expect(to('203.0.113.0/24').cost).toBe(2);
		expect(to('203.0.113.0/24').nextHops.map(hopKey)).toEqual(['192.0.2.3|10.0.0.3|10.0.0.1']);
		// R2 over the LAN (1 + 0) beats the point-to-point link (10).
		expect(r.tree.find((t) => t.key === 'r:192.0.2.2')!.nextHops.map(hopKey)).toEqual(['192.0.2.2|10.0.0.2|10.0.0.1']);
	});

	it('reads the older "Displaying ... Link States(Area X)" heading and MAXAGE', () => {
		const old = IOS.replace('Router Link States (Area 0)', 'Displaying Router Link States(Area 0.0.0.0)')
			.replace('Net Link States (Area 0)', 'Displaying Net Link States(Area 0.0.0.0)')
			.replace('LS age: 40\n  Options: (No TOS-capability, DC)\n  LS Type: Router Links', 'LS age: MAXAGE(3601)\n  Options: (No TOS-capability, DC)\n  LS Type: Router Links');
		const p = parseDatabase(old);
		expect(p.areas).toHaveLength(1);
		expect(p.areas[0].db.routers[2].age).toBe(3600);
	});
});

describe('parseDatabase: NX-OS', () => {
	it('reads the same lines with other spacing and capitals', () => {
		const parsed = parseDatabase(NXOS);
		expect(parsed.problems).toEqual([]);
		expect(parsed.notes).toEqual([]);
		expect(parsed.areas[0].name).toBe('0.0.0.0');
		expect(parsed.areas[0].db.routers[0]).toMatchObject({ abr: true });
		expect(parsed.areas[0].db.routers[0].links[0]).toEqual({ kind: 'p2p', neighbor: 0xc0000202n, address: 0xc6336401n, metric: 40 });
		const r = spf(parsed.areas[0].db, parsed.routerId!);
		expect(r.routes.find((x) => idText(x.network) === '192.0.2.2')!.nextHops.map(hopKey)).toEqual(['192.0.2.2|198.51.100.2|198.51.100.1']);
	});

	it('takes "Area 0" and "Area 0.0.0.0" as one area', () => {
		const both = parseDatabase(IOS.replace('Net Link States (Area 0)', 'Net Link States (Area 0.0.0.0)'));
		expect(both.areas).toHaveLength(1);
		expect(both.areas[0].db.networks).toHaveLength(1);
	});
});

describe('parseDatabase: what it does not read', () => {
	it('names a line it does not know, and an LSA with fewer links than it says', () => {
		const p = parseDatabase(IOS.replace('       TOS 0 Metrics: 5\n', '       TOS 0 Metrics: 5\n  Something new: 7\n').replace(
			'    Link connected to: a Stub Network\n     (Link ID) Network/subnet number: 203.0.113.0\n     (Link Data) Network Mask: 255.255.255.0\n      Number of MTID metrics: 0\n       TOS 0 Metrics: 1\n',
			'',
		));
		expect(p.notes.map((n) => n.text)).toEqual([
			'Line 69 was not read: "Something new: 7".',
			'Router 192.0.2.3 says it has 2 links, and 1 were read.',
		]);
		expect(p.limits).toEqual(['router 192.0.2.3: 1 of its 2 links were read']);
	});

	it('leaves out a link it cannot read whole, and says the result may miss paths', () => {
		const p = parseDatabase(IOS.replace('     (Link Data) Network Mask: 255.255.255.0\n', '     (Link Data) Network Mask: 255.0.255.0\n'));
		expect(p.notes.map((n) => n.text)).toEqual(['"255.0.255.0" is not a network mask. The link is left out.']);
		expect(p.limits).toEqual(['a link of router 192.0.2.3 could not be read']);
	});

	it('counts LSA types it does not read, and skips them', () => {
		const p = parseDatabase(`${IOS}
                Opaque Area Link States (Area 0)

  LS age: 100
  LS Type: Opaque Area Link
  Link State ID: 1.0.0.0
`);
		expect(p.areas[0].skipped).toEqual({ 'Opaque Area': 1 });
		expect(p.areas[0].db.networks).toHaveLength(1);
		expect(p.notes.map((n) => n.text)).toEqual(['Area 0 also holds 1 Opaque Area LSA, which are not read yet.']);
	});

	it('names a summary or external LSA it cannot read whole, and leaves it out', () => {
		const p = parseDatabase(`${IOS}
                Summary Net Link States (Area 0)

  LS age: 100
  LS Type: Summary Links(Network)
  Link State ID: 172.16.0.0 (summary Network Number)
  Advertising Router: 192.0.2.1

                Type-5 AS External Link States

  LS age: 100
  LS Type: AS External Link
  Link State ID: 0.0.0.0 (External Network Number )
  Advertising Router: 192.0.2.1
  Network Mask: 0.0.0.0
        TOS: 0
        Metric: 1
`);
		expect(p.areas[0].db.summaries).toEqual([]);
		expect(p.externals).toEqual([]);
		expect(p.notes.map((n) => n.text)).toEqual([
			'The summary LSA 172.16.0.0 has no network mask; it is left out.',
			'The external LSA 0.0.0.0 has no metric type; it is left out.',
		]);
		expect(p.limits).toEqual(['the summary LSA 172.16.0.0 could not be read', 'the external LSA 0.0.0.0 could not be read']);
	});

	it('reads summary, ASBR summary and external LSAs in the forms of Cisco’s samples', () => {
		const p = parseDatabase(`${IOS}
Router# show ip ospf database summary
       OSPF Router with ID (192.0.2.1) (Process ID 1)
                Displaying Summary Net Link States(Area 0)
  LS age: 1401
  Options: (No TOS-capability)
  LS Type: Summary Links(Network)
  Link State ID: 198.51.100.64 (summary Network Number)
  Advertising Router: 192.0.2.4
  LS Seq Number: 80000072
  Checksum: 0x3548
  Length: 28
  Network Mask: 255.255.255.224   TOS: 0  Metric: 1
Router# show ip ospf database asbr-summary
                Displaying Summary ASB Link States(Area 0)
  LS age: 1463
  Options: (No TOS-capability)
  LS Type: Summary Links(AS Boundary Router)
  Link State ID: 192.0.2.9 (AS Boundary Router address)
  Advertising Router: 192.0.2.4
  LS Seq Number: 80000072
  Checksum: 0x3548
  Length: 28
  Network Mask: 0.0.0.0 TOS: 0  Metric: 7
Router# show ip ospf database external
                Displaying AS External Link States
  LS age: 280
  Options: (No TOS-capability)
  LS Type: AS External Link
  Link State ID: 203.0.113.192 (External Network Number)
  Advertising Router: 192.0.2.9
  LS Seq Number: 80000AFD
  Checksum: 0xC3A
  Length: 36
  Network Mask: 255.255.255.192
        Metric Type: 2 (Larger than any link state path)
        TOS: 0
        Metric: 20
        Forward Address: 0.0.0.0
        External Route Tag: 65001
`);
		expect(p.notes).toEqual([]);
		expect(p.limits).toEqual([]);
		expect(p.areas).toHaveLength(1);
		expect(p.areas[0].db.summaries).toEqual([{ id: ip('198.51.100.64'), length: 27, adv: ip('192.0.2.4'), metric: 1, age: 1401 }]);
		expect(p.areas[0].db.asbrSummaries).toEqual([{ id: ip('192.0.2.9'), length: 32, adv: ip('192.0.2.4'), metric: 7, age: 1463 }]);
		expect(p.externals).toEqual([{ network: ip('203.0.113.192'), length: 26, adv: ip('192.0.2.9'), type: 2, metric: 20, forward: 0n, tag: 65001n, age: 280 }]);
	});

	it('reads NSSA external LSAs, with the P-bit from the options', () => {
		const p = parseDatabase(`${IOS}
                Type-7 AS External Link States (Area 1)

  LS age: 62
  Options: (No TOS-capability, Type 7/5 translation, DC)
  LS Type: AS External Link
  Link State ID: 203.0.113.0 (External Network Number )
  Advertising Router: 192.0.2.7
  Network Mask: /25
        Metric Type: 1 (Comparable directly to link state metric)
        MTID: 0
        Metric: 20
        Forward Address: 192.0.2.7
        External Route Tag: 0

  LS age: 63
  Options: (No TOS-capability, DC)
  LS Type: AS External Link
  Link State ID: 203.0.113.128 (External Network Number )
  Advertising Router: 192.0.2.7
  Network Mask: /25
        Metric Type: 2 (Larger than any link state path)
        MTID: 0
        Metric: 20
        Forward Address: 192.0.2.7
        External Route Tag: 0
`);
		expect(p.notes).toEqual([]);
		const area1 = p.areas.find((a) => a.name === '1')!;
		expect(area1.db.nssa).toEqual([
			{ network: ip('203.0.113.0'), length: 25, adv: ip('192.0.2.7'), type: 1, metric: 20, forward: ip('192.0.2.7'), tag: 0n, age: 62, translate: true },
			{ network: ip('203.0.113.128'), length: 25, adv: ip('192.0.2.7'), type: 2, metric: 20, forward: ip('192.0.2.7'), tag: 0n, age: 63, translate: false },
		]);
	});

	it('asks for the network LSAs when there are transit links but none', () => {
		const p = parseDatabase(IOS.slice(0, IOS.indexOf('R1#show ip ospf database network')));
		expect(p.notes.map((n) => n.text)).toEqual(['Area 0 has transit links but no network LSAs: paste "show ip ospf database network" too.']);
	});

	it('refuses the summary table and OSPFv3', () => {
		expect(
			parseDatabase(`            OSPF Router with ID (192.0.2.1) (Process ID 1)

                Router Link States (Area 0)

Link ID         ADV Router      Age         Seq#       Checksum Link count
192.0.2.1       192.0.2.1       312         0x80000006 0x004E7B 4
`).problems,
		).toEqual(['This is the summary table, without the links. Paste "show ip ospf database router" and "show ip ospf database network" (on NX-OS, with "detail").']);
		expect(parseDatabase('            OSPFv3 Router with ID (192.0.2.1) (Process ID 1)\n').problems[0]).toMatch(/^This is OSPFv3 output/);
		expect(parseDatabase('').problems).toEqual(['No router LSAs were found. Paste "show ip ospf database router" and "show ip ospf database network".']);
	});
});

// --- Round trip: random databases written as IOS-XE prints them, read back unchanged.

function rng(seed: number) {
	return (n: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return Math.floor((seed / 2 ** 31) * n);
	};
}

const maskText = (length: number) => idText(length === 0 ? 0n : ((1n << 32n) - 1n) ^ ((1n << BigInt(32 - length)) - 1n));

function writeIos(db: Database, area: string): string {
	const out = ['            OSPF Router with ID (192.0.2.1) (Process ID 1)', '', `                Router Link States (Area ${area})`, ''];
	for (const r of db.routers) {
		out.push(`  LS age: ${r.age ?? 0}`, '  Options: (No TOS-capability, DC)', '  LS Type: Router Links', `  Link State ID: ${idText(r.id)}`, `  Advertising Router: ${idText(r.id)}`, '  LS Seq Number: 80000001', '  Checksum: 0x1234', '  Length: 36');
		if (r.abr) out.push('  Area Border Router');
		if (r.asbr) out.push('  AS Boundary Router');
		out.push(`  Number of Links: ${r.links.length}`, '');
		for (const l of r.links) {
			if (l.kind === 'p2p' || l.kind === 'virtual')
				out.push(`    Link connected to: ${l.kind === 'p2p' ? 'another Router (point-to-point)' : 'a Virtual Link'}`, `     (Link ID) Neighboring Router ID: ${idText(l.neighbor)}`, `     (Link Data) Router Interface address: ${idText(l.address)}`);
			else if (l.kind === 'transit')
				out.push('    Link connected to: a Transit Network', `     (Link ID) Designated Router address: ${idText(l.dr)}`, `     (Link Data) Router Interface address: ${idText(l.address)}`);
			else out.push('    Link connected to: a Stub Network', `     (Link ID) Network/subnet number: ${idText(l.network)}`, `     (Link Data) Network Mask: ${maskText(l.length)}`);
			out.push('      Number of MTID metrics: 0', `       TOS 0 Metrics: ${l.metric}`, '');
		}
	}
	out.push(`                Net Link States (Area ${area})`, '');
	for (const n of db.networks) {
		out.push(`  LS age: ${n.age ?? 0}`, '  Options: (No TOS-capability, DC)', '  LS Type: Network Links', `  Link State ID: ${idText(n.id)} (address of Designated Router)`, `  Advertising Router: ${idText(n.dr)}`, '  LS Seq Number: 80000001', '  Checksum: 0x1234', '  Length: 32', `  Network Mask: /${n.length}`);
		for (const a of n.attached) out.push(`        Attached Router: ${idText(a)}`);
		out.push('');
	}
	// Summaries as the reference's sample prints them, the metric on the mask's line, or, every
	// other one, as later releases do, on a line of its own.
	const summaries = (title: string, list: SummaryLsa[], asbr: boolean) => {
		out.push(`                ${title} Link States (Area ${area})`, '');
		list.forEach((x, i) => {
			out.push(`  LS age: ${x.age ?? 0}`, '  Options: (No TOS-capability)', `  LS Type: Summary Links(${asbr ? 'AS Boundary Router' : 'Network'})`, `  Link State ID: ${idText(x.id)} (${asbr ? 'AS Boundary Router address' : 'summary Network Number'})`, `  Advertising Router: ${idText(x.adv)}`, '  LS Seq Number: 80000072', '  Checksum: 0x3548', '  Length: 28');
			const mask = asbr ? '0.0.0.0' : i % 2 ? `/${x.length}` : maskText(x.length);
			if (i % 2) out.push(`  Network Mask: ${mask}`, `        MTID: 0         Metric: ${x.metric}`);
			else out.push(`  Network Mask: ${mask}   TOS: 0  Metric: ${x.metric}`);
			out.push('');
		});
	};
	summaries('Summary Net', db.summaries ?? [], false);
	summaries('Summary ASB', db.asbrSummaries ?? [], true);
	const externals = (title: string, list: ExternalLsa[]) => {
		out.push(`                ${title}`, '');
		for (const x of list) {
			out.push(`  LS age: ${x.age ?? 0}`, `  Options: (No TOS-capability${x.translate ? ', Type 7/5 translation' : x.translate === false ? ', No Type 7/5 translation' : ''}, DC)`, '  LS Type: AS External Link', `  Link State ID: ${idText(x.network)} (External Network Number )`, `  Advertising Router: ${idText(x.adv)}`, '  LS Seq Number: 80000001', '  Checksum: 0xC3A', '  Length: 36', `  Network Mask: ${maskText(x.length)}`);
			out.push(`        Metric Type: ${x.type} (${x.type === 1 ? 'Comparable directly to link state metric' : 'Larger than any link state path'})`, '        TOS: 0', `        Metric: ${x.metric}`, `        Forward Address: ${idText(x.forward)}`, `        External Route Tag: ${x.tag}`, '');
		}
	};
	externals(`Type-7 AS External Link States (Area ${area})`, db.nssa ?? []);
	return out.join('\n');
}

function writeExternals(list: ExternalLsa[]): string {
	const out = ['', '                Type-5 AS External Link States', ''];
	for (const x of list)
		out.push(`  LS age: ${x.age ?? 0}`, '  Options: (No TOS-capability, DC)', '  LS Type: AS External Link', `  Link State ID: ${idText(x.network)} (External Network Number )`, `  Advertising Router: ${idText(x.adv)}`, `  Network Mask: ${maskText(x.length)}`, `        Metric Type: ${x.type} (Larger than any link state path)`, '        TOS: 0', `        Metric: ${x.metric}`, `        Forward Address: ${idText(x.forward)}`, `        External Route Tag: ${x.tag}`, '');
	return out.join('\n');
}

describe('parseDatabase: round trip', () => {
	it('reads back every random database it is given in IOS-XE form', () => {
		const next = rng(7);
		const addr = () => BigInt(next(2 ** 16)) * 65536n + BigInt(next(2 ** 16));
		for (let i = 0; i < 300; i++) {
			const routers: RouterLsa[] = Array.from({ length: 1 + next(5) }, (_, k) => ({
				id: 0xc0000200n + BigInt(k + 1),
				age: next(3601),
				...(next(3) === 0 ? { abr: true } : {}),
				...(next(3) === 0 ? { asbr: true } : {}),
				links: Array.from({ length: next(6) }, (): RouterLink => {
					const metric = 1 + next(65535);
					const kind = next(4);
					if (kind === 0) return { kind: 'p2p', neighbor: addr(), address: addr(), metric };
					if (kind === 1) return { kind: 'transit', dr: addr(), address: addr(), metric };
					if (kind === 2) return { kind: 'virtual', neighbor: addr(), address: addr(), metric };
					const length = next(33);
					return { kind: 'stub', network: addr() & (length === 0 ? 0n : ((1n << 32n) - 1n) ^ ((1n << BigInt(32 - length)) - 1n)), length, metric };
				}),
			}));
			const networks: NetworkLsa[] = Array.from({ length: next(3) }, () => ({
				id: addr(),
				dr: addr(),
				age: next(3601),
				length: next(33),
				attached: Array.from({ length: 1 + next(4) }, addr),
			}));
			const masked = (length: number) => addr() & (length === 0 ? 0n : ((1n << 32n) - 1n) ^ ((1n << BigInt(32 - length)) - 1n));
			const summary = (asbr: boolean): SummaryLsa => {
				const length = asbr ? 32 : next(33);
				return { id: asbr ? addr() : masked(length), length, adv: addr(), metric: next(LS_INFINITY + 1), age: next(3601) };
			};
			const external = (nssa: boolean): ExternalLsa => {
				const length = next(33);
				return {
					network: masked(length),
					length,
					adv: addr(),
					type: next(2) ? 1 : 2,
					metric: next(LS_INFINITY + 1),
					forward: next(2) ? 0n : addr(),
					tag: BigInt(next(2 ** 16)) * 65536n + BigInt(next(2 ** 16)),
					age: next(3601),
					...(nssa ? { translate: next(2) === 0 } : {}),
				};
			};
			const db: Database = {
				routers,
				networks,
				summaries: Array.from({ length: next(3) }, () => summary(false)),
				asbrSummaries: Array.from({ length: next(3) }, () => summary(true)),
				nssa: Array.from({ length: next(3) }, () => external(true)),
			};
			const externals = Array.from({ length: next(3) }, () => external(false));
			const parsed = parseDatabase(writeIos(db, String(next(3))) + writeExternals(externals));
			// Only the note asking for network LSAs, when transit links come without them.
			expect(parsed.notes.filter((n) => !/^Area \d+ has transit links but no network LSAs/.test(n.text))).toEqual([]);
			expect(parsed.limits).toEqual([]);
			expect(parsed.areas[0].db).toEqual(db);
			expect(parsed.externals).toEqual(externals);
		}
	});
});

it('reads what Cisco’s documents print around the LSAs', () => {
	// "Router with id(X)" is the IOS command reference's; the comments, the prompt and the translator
	// line are from documents 47866, 25493 and 212608.
	const text = IOS.replace('OSPF Router with ID (192.0.2.1)', 'OSPF Router with id(192.0.2.1)').replace(
		'  LS Seq Number: 80000006',
		'!--- This is the router ID of the router that created this LSA.\n  LS Seq Number: 80000006\n  Unconditional NSSA translator',
	);
	const parsed = parseDatabase(`${text}\nR1#\nSW1(5)#`);
	expect(parsed.routerId).toBe(ip('192.0.2.1'));
	expect(parsed.notes).toEqual(parseDatabase(IOS).notes);
	expect(parsed.areas).toEqual(parseDatabase(IOS).areas);
});
