import { describe, expect, it } from 'vitest';
import { hopKey, prefixText } from '../src/lib/ospf/paths';
import { parseDatabase3 } from '../src/lib/ospf/parse3';
import type { ExternalLsa, SummaryLsa } from '../src/lib/ospf/spf';
import { type Database3, type IntraPrefixLsa, type Link3, type RouterLsa3, spf3 } from '../src/lib/ospf/spf3';
import { ip, ip6, randomArea3, rng } from './fixtures/ospf3-random';
import { writeIos3 } from './fixtures/ospf3-write';

// Two routers over a point-to-point link and a LAN (DR 192.0.2.2, its interface 4), as IOS-XE
// prints the database on 192.0.2.1, with the labels of the Cisco IOS IPv6 Command Reference.
const SAMPLE = `R1#show ipv6 ospf database router

            OSPFv3 Router with ID (192.0.2.1) (Process ID 1)

                Router Link States (Area 0)

  LS age: 1617
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Router Links
  Link State ID: 0
  Advertising Router: 192.0.2.1
  LS Seq Number: 80000002
  Checksum: 0x1E15
  Length: 56
  Number of Links: 2

    Link connected to: another Router (point-to-point)
      Link Metric: 10
      Local Interface ID: 6
      Neighbor Interface ID: 7
      Neighbor Router ID: 192.0.2.2

    Link connected to: a Transit Network
      Link Metric: 1
      Local Interface ID: 5
      Neighbor (DR) Interface ID: 4
      Neighbor (DR) Router ID: 192.0.2.2

  LS age: 1620
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Router Links
  Link State ID: 0
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000003
  Checksum: 0x2B19
  Length: 56
  Area Border Router
  Number of Links: 2

    Link connected to: another Router (point-to-point)
      Link Metric: 10
      Local Interface ID: 7
      Neighbor Interface ID: 6
      Neighbor Router ID: 192.0.2.1

    Link connected to: a Transit Network
      Link Metric: 1
      Local Interface ID: 4
      Neighbor (DR) Interface ID: 4
      Neighbor (DR) Router ID: 192.0.2.2

R1#show ipv6 ospf database network

            OSPFv3 Router with ID (192.0.2.1) (Process ID 1)

                Net Link States (Area 0)

  LS age: 1800
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Network Links
  Link State ID: 4 (Interface ID of Designated Router)
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000001
  Checksum: 0x4F5D
  Length: 32
        Attached Router: 192.0.2.2
        Attached Router: 192.0.2.1

R1#show ipv6 ospf database link

            OSPFv3 Router with ID (192.0.2.1) (Process ID 1)

                Link (Type-8) Link States (Area 0)

  LS age: 1500
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Link-LSA (Interface: GigabitEthernet0/0)
  Link State ID: 7 (Interface ID)
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000001
  Checksum: 0x6B1C
  Length: 56
  Router Priority: 1
  Link Local Address: FE80::2
  Number of Prefixes: 0

R1#show ipv6 ospf database prefix

            OSPFv3 Router with ID (192.0.2.1) (Process ID 1)

                Intra Area Prefix Link States (Area 0)

  Routing Bit Set on this LSA
  LS age: 1559
  LS Type: Intra-Area-Prefix-LSA
  Link State ID: 0
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000001
  Checksum: 0x8B3E
  Length: 64
  Referenced LSA Type: 2001
  Referenced Link State ID: 0
  Referenced Advertising Router: 192.0.2.2
  Number of Prefixes: 2
  Prefix Address: 2001:DB8:FF::2
  Prefix Length: 128, Options: LA, Metric: 0
  Prefix Address: 2001:DB8:2::
  Prefix Length: 64, Options: None, Metric: 10

  Routing Bit Set on this LSA
  LS age: 1559
  LS Type: Intra-Area-Prefix-LSA
  Link State ID: 4096
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000001
  Checksum: 0x2C4D
  Length: 44
  Referenced LSA Type: 2002
  Referenced Link State ID: 4
  Referenced Advertising Router: 192.0.2.2
  Number of Prefixes: 1
  Prefix Address: 2001:DB8:10::
  Prefix Length: 64, Options: None, Metric: 0
`;

describe('parseDatabase3: IOS-XE', () => {
	const p = parseDatabase3(SAMPLE);

	it('reads every LSA, with no notes', () => {
		expect(p.problems).toEqual([]);
		expect(p.notes).toEqual([]);
		expect(p.limits).toEqual([]);
		expect(p.routerId).toBe(ip('192.0.2.1'));
		const { db } = p.areas[0];
		expect(db.routers.map((r) => `${r.id.toString(16)} ${r.lsid} ${r.links.length} ${!!r.abr}`)).toEqual(['c0000201 0 2 false', 'c0000202 0 2 true']);
		expect(db.routers[0].links[1]).toEqual({ kind: 'transit', metric: 1, iface: 5, neighborIface: 4, neighbor: ip('192.0.2.2') });
		expect(db.networks).toEqual([{ dr: ip('192.0.2.2'), iface: 4, age: 1800, attached: [ip('192.0.2.2'), ip('192.0.2.1')] }]);
		expect(db.links).toEqual([{ adv: ip('192.0.2.2'), iface: 7, age: 1500, linkLocal: ip6('fe80::2') }]);
		expect(db.prefixes[0].prefixes).toEqual([
			{ network: ip6('2001:db8:ff::2'), length: 128, metric: 0, la: true },
			{ network: ip6('2001:db8:2::'), length: 64, metric: 10 },
		]);
		expect(db.prefixes[1].ref).toEqual({ kind: 'network', dr: ip('192.0.2.2'), iface: 4 });
	});

	it('gives the engine what it needs, link-local next hops included', () => {
		const r = spf3(p.areas[0].db, p.routerId!);
		expect(r.notes).toEqual([]);
		const hops = (x: string) => r.routes.find((y) => prefixText(y.network, y.length, 6) === x)!.nextHops.map(hopKey);
		expect(hops('2001:db8:10::/64')).toEqual(['-|-|interface 5']);
		// Through the LAN (1 + 0 + 10) and over the link (10 + 10) the /64 costs 11 and 20.
		expect(hops('2001:db8:2::/64')).toEqual(['192.0.2.2|-|interface 5']);
		expect(hops('2001:db8:ff::2/128')).toEqual(['192.0.2.2|-|interface 5']);
	});

	it('reads NX-OS-style spacing, capitals and dotted areas the same way', () => {
		const nx = SAMPLE.replace(/Area 0\)/g, 'Area 0.0.0.0)')
			.replace(/Link Metric/g, 'link metric')
			.replace(/: /g, ':  ')
			.replace(/Neighbor \(DR\)/g, 'Neighbor');
		const q = parseDatabase3(nx);
		expect(q.notes).toEqual([]);
		expect(q.areas[0].name).toBe('0.0.0.0');
		expect(q.areas[0].db).toEqual(p.areas[0].db);
	});

	it('reads the V6 and R bits from a router LSA’s options', () => {
		const q = parseDatabase3(SAMPLE.replace('Options: (V6-Bit, E-Bit, R-bit, DC-Bit)\n  LS Type: Router Links\n  Link State ID: 0\n  Advertising Router: 192.0.2.2', 'Options: (V6-Bit, E-Bit, DC-Bit)\n  LS Type: Router Links\n  Link State ID: 0\n  Advertising Router: 192.0.2.2'));
		expect(q.areas[0].db.routers[1].r).toBe(false);
		expect(q.areas[0].db.routers[1].v6).toBeUndefined();
	});

	it('names lines it does not read, and leaves out an LSA it cannot read whole', () => {
		const q = parseDatabase3(SAMPLE.replace('  Router Priority: 1\n', '  Router Priority: 1\n  Something new: 3\n').replace('Link Local Address: FE80::2', 'Link Local Address: 10.0.0.1'));
		expect(q.notes.map((n) => n.text)).toEqual(['Line 84 was not read: "Something new: 3".', '"10.0.0.1" is not an IPv6 address; this LSA is left out.']);
		expect(q.limits).toEqual(['the link LSA 7 of 192.0.2.2 could not be read']);
		expect(q.areas[0].db.links).toEqual([]);
	});

	it('asks for the prefix LSAs when they are missing, and refuses OSPFv2 output and the summary table', () => {
		expect(parseDatabase3(SAMPLE.slice(0, SAMPLE.indexOf('R1#show ipv6 ospf database prefix'))).notes.map((n) => n.text)).toEqual([
			'Area 0 has no intra-area-prefix LSAs, which hold its prefixes: paste "show ipv6 ospf database prefix" too.',
		]);
		expect(parseDatabase3('            OSPF Router with ID (192.0.2.1) (Process ID 1)\n').problems).toEqual(['This is OSPFv2 output, not OSPFv3.']);
		expect(parseDatabase3(SAMPLE.replace(/Prefix Address: \S+/, 'Prefix Address: 198.51.100.0')).problems).toEqual([
			'This is the IPv4 address family of OSPFv3 (RFC 5838), with IPv4 prefixes. It is not read: no Cisco reference shows its database output. Paste the IPv6 address family’s database, or use OSPFv2 for IPv4.',
		]);
		expect(
			parseDatabase3('            OSPFv3 Router with ID (192.0.2.1) (Process ID 1)\n\n                Router Link States (Area 0)\n\nADV Router       Age         Seq#        Fragment ID  Link count  Bits\n192.0.2.1        1617        0x80000002  0            2           None\n').problems,
		).toEqual(['This is the summary table, without the links. Paste "show ipv6 ospf database router", "network", "prefix" and "link" (on NX-OS, "show ospfv3 database" with "detail").']);
	});
});

describe('parseDatabase3: round trip', () => {
	it('reads back every random database written in IOS-XE form', () => {
		const next = rng(8_2026);
		const addr6 = () => Array.from({ length: 8 }, () => BigInt(next(2 ** 16))).reduce((a, x) => (a << 16n) | x, 0n);
		for (let i = 0; i < 300; i++) {
			const { db: base } = randomArea3(next);
			const age = () => next(3601);
			const db: Database3 = {
				routers: base.routers.map((r): RouterLsa3 => ({
					...r,
					age: age(),
					...(next(3) === 0 ? { abr: true } : {}),
					...(next(3) === 0 ? { asbr: true } : {}),
					links: [...r.links, ...(next(8) === 0 ? [{ kind: 'virtual', iface: 99, neighborIface: 98, neighbor: ip('192.0.2.9'), metric: 3 } as Link3] : [])],
				})),
				networks: base.networks.map((n) => ({ ...n, age: age() })),
				prefixes: base.prefixes.map((p): IntraPrefixLsa => ({ ...p, age: age() })),
				links: base.links.map((l) => ({ ...l, age: age() })),
				summaries: Array.from({ length: next(3) }, (): SummaryLsa => ({ id: addr6(), length: next(129), adv: ip(`192.0.2.${1 + next(9)}`), metric: next(2 ** 24), age: age(), ...(next(4) === 0 ? { nu: true } : {}) })),
				asbrSummaries: Array.from({ length: next(3) }, (): SummaryLsa => ({ id: ip(`192.0.2.${1 + next(9)}`), length: 32, adv: ip(`192.0.2.${1 + next(9)}`), metric: next(2 ** 24), age: age() })),
				nssa: [],
			};
			const external = (nssa: boolean): ExternalLsa => ({
				network: addr6(),
				length: next(129),
				adv: ip(`192.0.2.${1 + next(9)}`),
				type: next(2) ? 1 : 2,
				metric: next(2 ** 24),
				forward: next(2) ? 0n : addr6(),
				tag: BigInt(next(2 ** 16)),
				age: age(),
				...(nssa ? { translate: next(2) === 0 } : {}),
				...(next(5) === 0 ? { nu: true } : {}),
			});
			if (next(3) === 0) db.nssa = Array.from({ length: 1 + next(2) }, () => external(true));
			const externals = Array.from({ length: next(3) }, () => external(false));
			const parsed = parseDatabase3(writeIos3([{ name: String(next(3)), db }], externals));
			expect(parsed.problems).toEqual([]);
			expect(parsed.notes.filter((n) => !/transit links but no network LSAs|has no intra-area-prefix LSAs/.test(n.text))).toEqual([]);
			expect(parsed.limits).toEqual([]);
			expect(parsed.areas[0].db).toEqual(db);
			expect(parsed.externals).toEqual(externals);
		}
	});
});
