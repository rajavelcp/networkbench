// Sample databases for the OSPF path and failure explainer, each with things to try. Made up, with
// documentation addresses as router IDs and links, in IOS-XE's form (parse.ts): built with a
// script and pasted here as text, so they read as a router prints them.
// tests/ospf-view.test.ts pins what each sample and each try shows, so when a sample or the
// engine changes, update the descriptions, the tries and the tests together.

export interface OspfTry {
	label: string;
	// The area to draw, as the output writes it.
	area?: string;
	// The router to calculate from, as a router ID.
	root?: string;
	// The maximum-paths setting to try.
	maximumPaths?: number;
}

export interface OspfSample {
	id: string;
	// The database, in the shared config box.
	config: string;
	tries: OspfTry[];
}

// Four routers in area 0. R1 reaches R4 through R2 and through R3 at the same cost (10, then 1
// across the LAN), and its own link to R4, at 30, loses to both.
export const SIMPLE_DATABASE = `R1#show ip ospf database router

            OSPF Router with ID (192.0.2.1) (Process ID 1)

                Router Link States (Area 0)

  LS age: 1290
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.1
  Advertising Router: 192.0.2.1
  LS Seq Number: 80000002
  Checksum: 0x1E1C
  Length: 108
  Number of Links: 7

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

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.3
     (Link Data) Router Interface address: 198.51.100.5
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.4
     (Link Data) Network Mask: 255.255.255.252
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.4
     (Link Data) Router Interface address: 198.51.100.9
      Number of MTID metrics: 0
       TOS 0 Metrics: 30

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.8
     (Link Data) Network Mask: 255.255.255.252
      Number of MTID metrics: 0
       TOS 0 Metrics: 30

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 192.0.2.1
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

  LS age: 40
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.2
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000003
  Checksum: 0x220D
  Length: 72
  Number of Links: 4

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
     (Link ID) Designated Router address: 203.0.113.4
     (Link Data) Router Interface address: 203.0.113.2
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 192.0.2.2
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

  LS age: 877
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.3
  Advertising Router: 192.0.2.3
  LS Seq Number: 80000004
  Checksum: 0x25FE
  Length: 72
  Number of Links: 4

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.1
     (Link Data) Router Interface address: 198.51.100.6
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.4
     (Link Data) Network Mask: 255.255.255.252
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Transit Network
     (Link ID) Designated Router address: 203.0.113.4
     (Link Data) Router Interface address: 203.0.113.3
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 192.0.2.3
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

  LS age: 1512
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.4
  Advertising Router: 192.0.2.4
  LS Seq Number: 80000005
  Checksum: 0x29EF
  Length: 84
  Number of Links: 5

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.1
     (Link Data) Router Interface address: 198.51.100.10
      Number of MTID metrics: 0
       TOS 0 Metrics: 30

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.8
     (Link Data) Network Mask: 255.255.255.252
      Number of MTID metrics: 0
       TOS 0 Metrics: 30

    Link connected to: a Transit Network
     (Link ID) Designated Router address: 203.0.113.4
     (Link Data) Router Interface address: 203.0.113.4
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 203.0.113.128
     (Link Data) Network Mask: 255.255.255.128
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 192.0.2.4
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

R1#show ip ospf database network

            OSPF Router with ID (192.0.2.1) (Process ID 1)

                Net Link States (Area 0)

  Routing Bit Set on this LSA in topology Base with MTID 0
  LS age: 1290
  Options: (No TOS-capability, DC)
  LS Type: Network Links
  Link State ID: 203.0.113.4 (address of Designated Router)
  Advertising Router: 192.0.2.4
  LS Seq Number: 80000002
  Checksum: 0x5D6E
  Length: 36
  Network Mask: /26
        Attached Router: 192.0.2.4
        Attached Router: 192.0.2.2
        Attached Router: 192.0.2.3
`;

// A leaf-spine underlay with /31 links. Spine 2 (192.0.2.12) is a stub router (max-metric
// router-lsa, every link at 65535), as before maintenance, and the link from border leaf 3
// (192.0.2.23) to spine 1 is listed by the leaf only, as while the adjacency comes up. Leaf 1
// then reaches leaf 3 only through spine 2, at 65545.
export const COMPLEX_DATABASE = `leaf1#show ip ospf database router

            OSPF Router with ID (192.0.2.21) (Process ID 1)

                Router Link States (Area 0)

  LS age: 1755
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.21
  Advertising Router: 192.0.2.21
  LS Seq Number: 80000002
  Checksum: 0x1E1C
  Length: 96
  Number of Links: 6

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.11
     (Link Data) Router Interface address: 198.51.100.0
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.0
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.12
     (Link Data) Router Interface address: 198.51.100.2
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.2
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 192.0.2.21
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 203.0.113.21
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

  LS age: 12
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.22
  Advertising Router: 192.0.2.22
  LS Seq Number: 80000003
  Checksum: 0x220D
  Length: 96
  Number of Links: 6

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.11
     (Link Data) Router Interface address: 198.51.100.4
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.4
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.12
     (Link Data) Router Interface address: 198.51.100.6
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.6
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 192.0.2.22
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 203.0.113.22
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

  LS age: 640
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.23
  Advertising Router: 192.0.2.23
  LS Seq Number: 80000004
  Checksum: 0x25FE
  Length: 96
  AS Boundary Router
  Number of Links: 6

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.11
     (Link Data) Router Interface address: 198.51.100.8
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.8
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.12
     (Link Data) Router Interface address: 198.51.100.10
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.10
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 192.0.2.23
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 203.0.113.23
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

  LS age: 95
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.11
  Advertising Router: 192.0.2.11
  LS Seq Number: 80000005
  Checksum: 0x29EF
  Length: 84
  Number of Links: 5

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.21
     (Link Data) Router Interface address: 198.51.100.1
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.0
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.22
     (Link Data) Router Interface address: 198.51.100.5
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.4
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 192.0.2.11
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

  LS age: 301
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.12
  Advertising Router: 192.0.2.12
  LS Seq Number: 80000006
  Checksum: 0x2DE0
  Length: 108
  Number of Links: 7

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.21
     (Link Data) Router Interface address: 198.51.100.3
      Number of MTID metrics: 0
       TOS 0 Metrics: 65535

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.2
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 65535

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.22
     (Link Data) Router Interface address: 198.51.100.7
      Number of MTID metrics: 0
       TOS 0 Metrics: 65535

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.6
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 65535

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.23
     (Link Data) Router Interface address: 198.51.100.11
      Number of MTID metrics: 0
       TOS 0 Metrics: 65535

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.10
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 65535

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 192.0.2.12
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1
`;

// An area border router's database (taken on 192.0.2.2), with the backbone and area 1, an NSSA.
// In area 0, R1 is the ASBR for the default route (type 2); R3 is an area border router to area
// 2, which is not pasted, and advertises its prefixes and its ASBR 192.0.2.9 (type 1 route to
// 203.0.113.128/25) in summaries. R2 and R3 are 20 apart directly and through R1, so the
// routes behind R3 have equal-cost paths. In area 1, R4 redistributes 203.0.113.0/25 as a type 7
// route with its loopback as the forwarding address, which R2 translates into a type 5 route.
export const AREAS_DATABASE = `abr2#show ip ospf database router

            OSPF Router with ID (192.0.2.2) (Process ID 1)

                Router Link States (Area 0)

  LS age: 591
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.1
  Advertising Router: 192.0.2.1
  LS Seq Number: 80000004
  Checksum: 0x2A6B
  Length: 84
  AS Boundary Router
  Number of Links: 5

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 192.0.2.1
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.2
     (Link Data) Router Interface address: 198.51.100.0
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.0
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.3
     (Link Data) Router Interface address: 198.51.100.2
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.2
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

  LS age: 928
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.2
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000004
  Checksum: 0x2A6B
  Length: 84
  Area Border Router
  AS Boundary Router
  Number of Links: 5

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 192.0.2.2
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.1
     (Link Data) Router Interface address: 198.51.100.1
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.0
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.3
     (Link Data) Router Interface address: 198.51.100.4
      Number of MTID metrics: 0
       TOS 0 Metrics: 20

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.4
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 20

  LS age: 1587
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.3
  Advertising Router: 192.0.2.3
  LS Seq Number: 80000004
  Checksum: 0x2A6B
  Length: 84
  Area Border Router
  Number of Links: 5

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 192.0.2.3
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.1
     (Link Data) Router Interface address: 198.51.100.3
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.2
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 10

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.2
     (Link Data) Router Interface address: 198.51.100.5
      Number of MTID metrics: 0
       TOS 0 Metrics: 20

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.4
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 20

                Router Link States (Area 1)

  LS age: 1100
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.2
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000004
  Checksum: 0x2A6B
  Length: 48
  Area Border Router
  Number of Links: 2

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.4
     (Link Data) Router Interface address: 198.51.100.8
      Number of MTID metrics: 0
       TOS 0 Metrics: 5

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.8
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 5

  LS age: 1091
  Options: (No TOS-capability, DC)
  LS Type: Router Links
  Link State ID: 192.0.2.4
  Advertising Router: 192.0.2.4
  LS Seq Number: 80000004
  Checksum: 0x2A6B
  Length: 60
  AS Boundary Router
  Number of Links: 3

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 192.0.2.4
     (Link Data) Network Mask: 255.255.255.255
      Number of MTID metrics: 0
       TOS 0 Metrics: 1

    Link connected to: another Router (point-to-point)
     (Link ID) Neighboring Router ID: 192.0.2.2
     (Link Data) Router Interface address: 198.51.100.9
      Number of MTID metrics: 0
       TOS 0 Metrics: 5

    Link connected to: a Stub Network
     (Link ID) Network/subnet number: 198.51.100.8
     (Link Data) Network Mask: 255.255.255.254
      Number of MTID metrics: 0
       TOS 0 Metrics: 5

abr2#show ip ospf database summary

            OSPF Router with ID (192.0.2.2) (Process ID 1)

                Summary Net Link States (Area 0)

  LS age: 1028
  Options: (No TOS-capability, DC, Upward)
  LS Type: Summary Links(Network)
  Link State ID: 192.0.2.4 (summary Network Number)
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000001
  Checksum: 0x5D1E
  Length: 28
  Network Mask: /32
        MTID: 0         Metric: 6

  LS age: 587
  Options: (No TOS-capability, DC, Upward)
  LS Type: Summary Links(Network)
  Link State ID: 198.51.100.8 (summary Network Number)
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000001
  Checksum: 0x5D1E
  Length: 28
  Network Mask: /31
        MTID: 0         Metric: 5

  LS age: 900
  Options: (No TOS-capability, DC, Upward)
  LS Type: Summary Links(Network)
  Link State ID: 198.51.100.128 (summary Network Number)
  Advertising Router: 192.0.2.3
  LS Seq Number: 80000001
  Checksum: 0x5D1E
  Length: 28
  Network Mask: /26
        MTID: 0         Metric: 10

  LS age: 1391
  Options: (No TOS-capability, DC, Upward)
  LS Type: Summary Links(Network)
  Link State ID: 198.51.100.192 (summary Network Number)
  Advertising Router: 192.0.2.3
  LS Seq Number: 80000001
  Checksum: 0x5D1E
  Length: 28
  Network Mask: /26
        MTID: 0         Metric: 12

                Summary Net Link States (Area 1)

  LS age: 1428
  Options: (No TOS-capability, DC, Upward)
  LS Type: Summary Links(Network)
  Link State ID: 192.0.2.1 (summary Network Number)
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000001
  Checksum: 0x5D1E
  Length: 28
  Network Mask: /32
        MTID: 0         Metric: 11

  LS age: 1687
  Options: (No TOS-capability, DC, Upward)
  LS Type: Summary Links(Network)
  Link State ID: 192.0.2.3 (summary Network Number)
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000001
  Checksum: 0x5D1E
  Length: 28
  Network Mask: /32
        MTID: 0         Metric: 21

  LS age: 100
  Options: (No TOS-capability, DC, Upward)
  LS Type: Summary Links(Network)
  Link State ID: 198.51.100.0 (summary Network Number)
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000001
  Checksum: 0x5D1E
  Length: 28
  Network Mask: /31
        MTID: 0         Metric: 10

  LS age: 891
  Options: (No TOS-capability, DC, Upward)
  LS Type: Summary Links(Network)
  Link State ID: 198.51.100.2 (summary Network Number)
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000001
  Checksum: 0x5D1E
  Length: 28
  Network Mask: /31
        MTID: 0         Metric: 20

  LS age: 1328
  Options: (No TOS-capability, DC, Upward)
  LS Type: Summary Links(Network)
  Link State ID: 198.51.100.4 (summary Network Number)
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000001
  Checksum: 0x5D1E
  Length: 28
  Network Mask: /31
        MTID: 0         Metric: 20

  LS age: 987
  Options: (No TOS-capability, DC, Upward)
  LS Type: Summary Links(Network)
  Link State ID: 198.51.100.128 (summary Network Number)
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000001
  Checksum: 0x5D1E
  Length: 28
  Network Mask: /26
        MTID: 0         Metric: 30

  LS age: 300
  Options: (No TOS-capability, DC, Upward)
  LS Type: Summary Links(Network)
  Link State ID: 198.51.100.192 (summary Network Number)
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000001
  Checksum: 0x5D1E
  Length: 28
  Network Mask: /26
        MTID: 0         Metric: 32

abr2#show ip ospf database asbr-summary

            OSPF Router with ID (192.0.2.2) (Process ID 1)

                Summary ASB Link States (Area 0)

  LS age: 591
  Options: (No TOS-capability, DC, Upward)
  LS Type: Summary Links(AS Boundary Router)
  Link State ID: 192.0.2.9 (AS Boundary Router address)
  Advertising Router: 192.0.2.3
  LS Seq Number: 80000001
  Checksum: 0x5D1E
  Length: 28
  Network Mask: /0
        MTID: 0         Metric: 5

abr2#show ip ospf database external

            OSPF Router with ID (192.0.2.2) (Process ID 1)

                Type-5 AS External Link States

  LS age: 928
  Options: (No TOS-capability, DC, Upward)
  LS Type: AS External Link
  Link State ID: 0.0.0.0 (External Network Number )
  Advertising Router: 192.0.2.1
  LS Seq Number: 80000001
  Checksum: 0x9C2B
  Length: 36
  Network Mask: /0
        Metric Type: 2 (Larger than any link state path)
        MTID: 0
        Metric: 1
        Forward Address: 0.0.0.0
        External Route Tag: 1

  LS age: 1587
  Options: (No TOS-capability, DC, Upward)
  LS Type: AS External Link
  Link State ID: 203.0.113.0 (External Network Number )
  Advertising Router: 192.0.2.2
  LS Seq Number: 80000001
  Checksum: 0x9C2B
  Length: 36
  Network Mask: /25
        Metric Type: 2 (Larger than any link state path)
        MTID: 0
        Metric: 20
        Forward Address: 192.0.2.4
        External Route Tag: 0

  LS age: 1100
  Options: (No TOS-capability, DC, Upward)
  LS Type: AS External Link
  Link State ID: 203.0.113.128 (External Network Number )
  Advertising Router: 192.0.2.9
  LS Seq Number: 80000001
  Checksum: 0x9C2B
  Length: 36
  Network Mask: /25
        Metric Type: 1 (Comparable directly to link state metric)
        MTID: 0
        Metric: 20
        Forward Address: 0.0.0.0
        External Route Tag: 0

abr2#show ip ospf database nssa-external

            OSPF Router with ID (192.0.2.2) (Process ID 1)

                Type-7 AS External Link States (Area 1)

  LS age: 1091
  Options: (No TOS-capability, Type 7/5 translation, DC)
  LS Type: AS External Link
  Link State ID: 203.0.113.0 (External Network Number )
  Advertising Router: 192.0.2.4
  LS Seq Number: 80000001
  Checksum: 0x9C2B
  Length: 36
  Network Mask: /25
        Metric Type: 2 (Larger than any link state path)
        MTID: 0
        Metric: 20
        Forward Address: 192.0.2.4
        External Route Tag: 0
`;

// OSPFv3: a leaf-spine underlay in area 0, as leaf 1 (192.0.2.21) holds it. Leaf 1 has two
// parallel links to spine 1 and one to spine 2, so it reaches the other leaves over three
// equal-cost paths, told apart by interface ID, each with the spine's link-local address from its
// Link LSA. Leaves 2 and 3 share a LAN whose DR is leaf 3 (interface 3); leaf 3 is an area border
// router (2001:db8:100::/48 from area 1) and an ASBR (a type 2 default route).
export const IPV6_DATABASE = `leaf1#show ipv6 ospf database router

            OSPFv3 Router with ID (192.0.2.21) (Process ID 1)

                Router Link States (Area 0)

  LS age: 1203
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Router Links
  Link State ID: 0
  Advertising Router: 192.0.2.21
  LS Seq Number: 80000002
  Checksum: 0xD9E5
  Length: 72
  Number of Links: 3

    Link connected to: another Router (point-to-point)
      Link Metric: 10
      Local Interface ID: 1
      Neighbor Interface ID: 1
      Neighbor Router ID: 192.0.2.11

    Link connected to: another Router (point-to-point)
      Link Metric: 10
      Local Interface ID: 2
      Neighbor Interface ID: 2
      Neighbor Router ID: 192.0.2.11

    Link connected to: another Router (point-to-point)
      Link Metric: 10
      Local Interface ID: 3
      Neighbor Interface ID: 1
      Neighbor Router ID: 192.0.2.12

  LS age: 1187
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Router Links
  Link State ID: 0
  Advertising Router: 192.0.2.22
  LS Seq Number: 80000002
  Checksum: 0xD9E6
  Length: 72
  Number of Links: 3

    Link connected to: another Router (point-to-point)
      Link Metric: 10
      Local Interface ID: 1
      Neighbor Interface ID: 3
      Neighbor Router ID: 192.0.2.11

    Link connected to: another Router (point-to-point)
      Link Metric: 10
      Local Interface ID: 2
      Neighbor Interface ID: 2
      Neighbor Router ID: 192.0.2.12

    Link connected to: a Transit Network
      Link Metric: 10
      Local Interface ID: 3
      Neighbor (DR) Interface ID: 3
      Neighbor (DR) Router ID: 192.0.2.23

  LS age: 1240
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Router Links
  Link State ID: 0
  Advertising Router: 192.0.2.23
  LS Seq Number: 80000002
  Checksum: 0xD9E7
  Length: 72
  Area Border Router
  AS Boundary Router
  Number of Links: 3

    Link connected to: another Router (point-to-point)
      Link Metric: 10
      Local Interface ID: 1
      Neighbor Interface ID: 4
      Neighbor Router ID: 192.0.2.11

    Link connected to: another Router (point-to-point)
      Link Metric: 10
      Local Interface ID: 2
      Neighbor Interface ID: 3
      Neighbor Router ID: 192.0.2.12

    Link connected to: a Transit Network
      Link Metric: 10
      Local Interface ID: 3
      Neighbor (DR) Interface ID: 3
      Neighbor (DR) Router ID: 192.0.2.23

  LS age: 1199
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Router Links
  Link State ID: 0
  Advertising Router: 192.0.2.11
  LS Seq Number: 80000002
  Checksum: 0x8866
  Length: 88
  Number of Links: 4

    Link connected to: another Router (point-to-point)
      Link Metric: 10
      Local Interface ID: 1
      Neighbor Interface ID: 1
      Neighbor Router ID: 192.0.2.21

    Link connected to: another Router (point-to-point)
      Link Metric: 10
      Local Interface ID: 2
      Neighbor Interface ID: 2
      Neighbor Router ID: 192.0.2.21

    Link connected to: another Router (point-to-point)
      Link Metric: 10
      Local Interface ID: 3
      Neighbor Interface ID: 1
      Neighbor Router ID: 192.0.2.22

    Link connected to: another Router (point-to-point)
      Link Metric: 10
      Local Interface ID: 4
      Neighbor Interface ID: 1
      Neighbor Router ID: 192.0.2.23

  LS age: 1215
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Router Links
  Link State ID: 0
  Advertising Router: 192.0.2.12
  LS Seq Number: 80000002
  Checksum: 0x8867
  Length: 72
  Number of Links: 3

    Link connected to: another Router (point-to-point)
      Link Metric: 10
      Local Interface ID: 1
      Neighbor Interface ID: 3
      Neighbor Router ID: 192.0.2.21

    Link connected to: another Router (point-to-point)
      Link Metric: 10
      Local Interface ID: 2
      Neighbor Interface ID: 2
      Neighbor Router ID: 192.0.2.22

    Link connected to: another Router (point-to-point)
      Link Metric: 10
      Local Interface ID: 3
      Neighbor Interface ID: 2
      Neighbor Router ID: 192.0.2.23

leaf1#show ipv6 ospf database network

            OSPFv3 Router with ID (192.0.2.21) (Process ID 1)

                Net Link States (Area 0)

  LS age: 1240
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Network Links
  Link State ID: 3 (Interface ID of Designated Router)
  Advertising Router: 192.0.2.23
  LS Seq Number: 80000002
  Checksum: 0x2C10
  Length: 40

        Attached Router: 192.0.2.23
        Attached Router: 192.0.2.22

leaf1#show ipv6 ospf database link

            OSPFv3 Router with ID (192.0.2.21) (Process ID 1)

                Link (Type-8) Link States (Area 0)

  LS age: 1203
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Link-LSA (Interface: Ethernet1/1)
  Link State ID: 1 (Interface ID)
  Advertising Router: 192.0.2.21
  LS Seq Number: 80000002
  Checksum: 0x661E
  Length: 40
  Router Priority: 1
  Link Local Address: FE80::21:1
  Number of Prefixes: 0

  LS age: 1203
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Link-LSA (Interface: Ethernet1/2)
  Link State ID: 2 (Interface ID)
  Advertising Router: 192.0.2.21
  LS Seq Number: 80000002
  Checksum: 0x1E29
  Length: 40
  Router Priority: 1
  Link Local Address: FE80::21:2
  Number of Prefixes: 0

  LS age: 1203
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Link-LSA (Interface: Ethernet1/3)
  Link State ID: 3 (Interface ID)
  Advertising Router: 192.0.2.21
  LS Seq Number: 80000002
  Checksum: 0xD625
  Length: 40
  Router Priority: 1
  Link Local Address: FE80::21:3
  Number of Prefixes: 0

  LS age: 1199
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Link-LSA (Interface: Ethernet1/1)
  Link State ID: 1 (Interface ID)
  Advertising Router: 192.0.2.11
  LS Seq Number: 80000002
  Checksum: 0x149F
  Length: 40
  Router Priority: 1
  Link Local Address: FE80::11:1
  Number of Prefixes: 0

  LS age: 1199
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Link-LSA (Interface: Ethernet1/2)
  Link State ID: 2 (Interface ID)
  Advertising Router: 192.0.2.11
  LS Seq Number: 80000002
  Checksum: 0xCC9B
  Length: 40
  Router Priority: 1
  Link Local Address: FE80::11:2
  Number of Prefixes: 0

  LS age: 1215
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Link-LSA (Interface: Ethernet1/1)
  Link State ID: 1 (Interface ID)
  Advertising Router: 192.0.2.12
  LS Seq Number: 80000002
  Checksum: 0x14A0
  Length: 40
  Router Priority: 1
  Link Local Address: FE80::12:1
  Number of Prefixes: 0

leaf1#show ipv6 ospf database prefix

            OSPFv3 Router with ID (192.0.2.21) (Process ID 1)

                Intra Area Prefix Link States (Area 0)

  Routing Bit Set on this LSA
  LS age: 1203
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Intra-Area-Prefix-LSA
  Link State ID: 0
  Advertising Router: 192.0.2.21
  LS Seq Number: 80000002
  Checksum: 0x0FAA
  Length: 40
  Referenced LSA Type: 2001
  Referenced Link State ID: 0
  Referenced Advertising Router: 192.0.2.21
  Number of Prefixes: 2
  Prefix Address: 2001:DB8:FF::21
  Prefix Length: 128, Options: LA, Metric: 0
  Prefix Address: 2001:DB8:21::
  Prefix Length: 64, Options: None, Metric: 1

  Routing Bit Set on this LSA
  LS age: 1187
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Intra-Area-Prefix-LSA
  Link State ID: 0
  Advertising Router: 192.0.2.22
  LS Seq Number: 80000002
  Checksum: 0x0FAB
  Length: 40
  Referenced LSA Type: 2001
  Referenced Link State ID: 0
  Referenced Advertising Router: 192.0.2.22
  Number of Prefixes: 2
  Prefix Address: 2001:DB8:FF::22
  Prefix Length: 128, Options: LA, Metric: 0
  Prefix Address: 2001:DB8:22::
  Prefix Length: 64, Options: None, Metric: 1

  Routing Bit Set on this LSA
  LS age: 1240
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Intra-Area-Prefix-LSA
  Link State ID: 0
  Advertising Router: 192.0.2.23
  LS Seq Number: 80000002
  Checksum: 0x0FAC
  Length: 40
  Referenced LSA Type: 2001
  Referenced Link State ID: 0
  Referenced Advertising Router: 192.0.2.23
  Number of Prefixes: 1
  Prefix Address: 2001:DB8:FF::23
  Prefix Length: 128, Options: LA, Metric: 0

  Routing Bit Set on this LSA
  LS age: 1240
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Intra-Area-Prefix-LSA
  Link State ID: 3
  Advertising Router: 192.0.2.23
  LS Seq Number: 80000002
  Checksum: 0xE7C1
  Length: 40
  Referenced LSA Type: 2002
  Referenced Link State ID: 3
  Referenced Advertising Router: 192.0.2.23
  Number of Prefixes: 1
  Prefix Address: 2001:DB8:A::
  Prefix Length: 64, Options: None, Metric: 0

  Routing Bit Set on this LSA
  LS age: 1199
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Intra-Area-Prefix-LSA
  Link State ID: 0
  Advertising Router: 192.0.2.11
  LS Seq Number: 80000002
  Checksum: 0xBE2B
  Length: 40
  Referenced LSA Type: 2001
  Referenced Link State ID: 0
  Referenced Advertising Router: 192.0.2.11
  Number of Prefixes: 1
  Prefix Address: 2001:DB8:FF::11
  Prefix Length: 128, Options: LA, Metric: 0

  Routing Bit Set on this LSA
  LS age: 1215
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Intra-Area-Prefix-LSA
  Link State ID: 0
  Advertising Router: 192.0.2.12
  LS Seq Number: 80000002
  Checksum: 0xBE2C
  Length: 40
  Referenced LSA Type: 2001
  Referenced Link State ID: 0
  Referenced Advertising Router: 192.0.2.12
  Number of Prefixes: 1
  Prefix Address: 2001:DB8:FF::12
  Prefix Length: 128, Options: LA, Metric: 0

leaf1#show ipv6 ospf database inter-area prefix

            OSPFv3 Router with ID (192.0.2.21) (Process ID 1)

                Inter Area Prefix Link States (Area 0)

  Routing Bit Set on this LSA
  LS age: 1240
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: Inter Area Prefix Links
  Link State ID: 1
  Advertising Router: 192.0.2.23
  LS Seq Number: 80000002
  Checksum: 0xEB15
  Length: 40
  Metric: 5
  Prefix Address: 2001:DB8:100::
  Prefix Length: 48, Options: None

leaf1#show ipv6 ospf database external

            OSPFv3 Router with ID (192.0.2.21) (Process ID 1)

                Type-5 AS External Link States

  Routing Bit Set on this LSA
  LS age: 1240
  Options: (V6-Bit, E-Bit, R-bit, DC-Bit)
  LS Type: AS External Link
  Link State ID: 1
  Advertising Router: 192.0.2.23
  LS Seq Number: 80000002
  Checksum: 0x293F
  Length: 40
  Prefix Address: ::
  Prefix Length: 0, Options: None
  Metric Type: 2 (Larger than any link state path)
  Metric: 1
  External Route Tag: 0

`;

export const OSPF_SAMPLES: OspfSample[] = [
	{
		id: 'simple',
		config: SIMPLE_DATABASE,
		tries: [
			{ label: 'Calculate from R4 (192.0.2.4)', root: '192.0.2.4' },
			{ label: 'Set maximum-paths to 1', maximumPaths: 1 },
		],
	},
	{
		id: 'complex',
		config: COMPLEX_DATABASE,
		tries: [
			{ label: 'Calculate from spine 1 (192.0.2.11)', root: '192.0.2.11' },
			{ label: 'Calculate from border leaf 3 (192.0.2.23)', root: '192.0.2.23' },
		],
	},
	{
		id: 'areas',
		config: AREAS_DATABASE,
		tries: [
			{ label: 'Calculate from R1 (192.0.2.1), in the backbone only', root: '192.0.2.1' },
			{ label: 'Calculate from R4 (192.0.2.4), in the NSSA', area: '1', root: '192.0.2.4' },
		],
	},
	{
		id: 'ipv6',
		config: IPV6_DATABASE,
		tries: [
			{ label: 'Set maximum-paths to 2', maximumPaths: 2 },
			{ label: 'Calculate from spine 1 (192.0.2.11)', root: '192.0.2.11' },
		],
	},
];
