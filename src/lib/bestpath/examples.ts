// Sample outputs for the BGP best-path explainer, each with its router bgp settings and settings to
// try. Made-up names, documentation addresses and private AS numbers, in the shapes of Cisco's
// samples (parse.ts). tests/bestpath-view.test.ts pins what each sample and each try shows, so when
// a sample or the engine changes, update the descriptions, the tries and the tests together.
import type { Settings } from './decide';

export interface BestPathTry {
	description: string;
	settings: Partial<Settings>;
}

export interface BestPathSample {
	id: string;
	// The show output, in the shared config box.
	config: string;
	// The router bgp section, in the settings box.
	bgp: string;
	tries: BestPathTry[];
}

// An IOS-XE edge router with four transit and peering sessions and a route reflector. Path 4 is
// best, and each other path loses to it at a different step.
export const SIMPLE_OUTPUT = `edge1# show ip bgp 203.0.113.0
BGP routing table entry for 203.0.113.0/24, version 1204
Paths: (7 available, best #4, table default)
  Advertised to update-groups:
     1          2
  Refresh Epoch 1
  64503 64510
    192.0.2.13 from 192.0.2.13 (192.0.2.13)
      Origin IGP, localpref 100, valid, external
      rx pathid: 0, tx pathid: 0
  Refresh Epoch 1
  64500 64510
    192.0.2.6 from 192.0.2.6 (192.0.2.6)
      Origin IGP, metric 50, localpref 100, valid, external
      rx pathid: 0, tx pathid: 0
  Refresh Epoch 1
  64501 64520 64510
    192.0.2.9 from 192.0.2.9 (192.0.2.9)
      Origin IGP, localpref 100, valid, external
      rx pathid: 0, tx pathid: 0
  Refresh Epoch 1
  64500 64510
    192.0.2.2 from 192.0.2.2 (192.0.2.2)
      Origin IGP, metric 10, localpref 100, valid, external, best
      rx pathid: 0, tx pathid: 0x0
  Refresh Epoch 1
  64502 64510, (Received from a RR-client)
    10.0.0.9 (metric 20) from 10.0.0.2 (10.255.0.2)
      Origin IGP, localpref 100, valid, internal
      Originator: 10.255.0.9, Cluster list: 10.255.0.2
      rx pathid: 0, tx pathid: 0
  Refresh Epoch 1
  64504 64510
    192.0.2.17 from 192.0.2.17 (192.0.2.17)
      Origin IGP, localpref 80, valid, external
      rx pathid: 0, tx pathid: 0
  Refresh Epoch 1
  64505 64510
    192.0.2.21 from 192.0.2.21 (192.0.2.21)
      Origin incomplete, localpref 100, valid, external
      rx pathid: 0, tx pathid: 0
`;

export const SIMPLE_BGP = `router bgp 64496
 bgp log-neighbor-changes
 bgp deterministic-med
 bgp bestpath compare-routerid
`;

// An NX-OS leaf that learns an IPv6 prefix from three border leaves through two route
// reflectors, with iBGP multipath across different neighbor ASes.
export const COMPLEX_OUTPUT = `leaf1# show bgp ipv6 unicast 2001:db8:100::/48
BGP routing table information for VRF default, address family IPv6 Unicast
BGP routing table entry for 2001:db8:100::/48, version 88
Paths: (6 available, best #1)
Flags: (0x08001a) on xmit-list, is in u6rib, is best u6rib route, is in HW

  Advertised path-id 1
  Path type: internal, path is valid, is best path, in rib
  AS-Path: 64500 64510 , path sourced external to AS
    2001:db8:ff::11 (metric 41) from 2001:db8:ff::1 (198.51.100.1)
      Origin IGP, MED 0, localpref 100, weight 0
      Originator: 198.51.100.11 Cluster list: 198.51.100.1

  Path type: internal, path is valid, is multi-path, in rib
  AS-Path: 64501 64510 , path sourced external to AS
    2001:db8:ff::12 (metric 41) from 2001:db8:ff::1 (198.51.100.1)
      Origin IGP, MED 0, localpref 100, weight 0
      Originator: 198.51.100.12 Cluster list: 198.51.100.1

  Path type: internal, path is valid, not best reason: MED, not in rib
  AS-Path: 64500 64510 , path sourced external to AS
    2001:db8:ff::13 (metric 41) from 2001:db8:ff::2 (198.51.100.2)
      Origin IGP, MED 50, localpref 100, weight 0
      Originator: 198.51.100.13 Cluster list: 198.51.100.2

  Path type: internal, path is invalid, not best reason: Invalid path, not in rib
  AS-Path: 64502 64510 , path sourced external to AS
    2001:db8:ff::14 (metric 0) from 2001:db8:ff::2 (198.51.100.2)
      Origin IGP, MED 0, localpref 100, weight 0
      Originator: 198.51.100.14 Cluster list: 198.51.100.2

  Path type: internal, path is valid, not best reason: Local Preference, not in rib
  AS-Path: 64503 64510 , path sourced external to AS
    2001:db8:ff::15 (metric 41) from 2001:db8:ff::1 (198.51.100.1)
      Origin IGP, MED 0, localpref 50, weight 0
      Originator: 198.51.100.15 Cluster list: 198.51.100.1

  Path type: internal, path is valid, not best reason: IGP metric, not in rib
  AS-Path: 64504 64510 , path sourced external to AS
    2001:db8:ff::16 (metric 61) from 2001:db8:ff::2 (198.51.100.2)
      Origin IGP, MED 0, localpref 100, weight 0
      Originator: 198.51.100.16 Cluster list: 198.51.100.2

  Path-id 1 advertised to peers:
    2001:db8:ff::21
`;

export const COMPLEX_BGP = `router bgp 64496
  router-id 198.51.100.31
  bestpath as-path multipath-relax
  address-family ipv6 unicast
    maximum-paths ibgp 2
  neighbor 2001:db8:ff::1
    remote-as 64496
    address-family ipv6 unicast
  neighbor 2001:db8:ff::2
    remote-as 64496
    address-family ipv6 unicast
`;

export const BEST_PATH_SAMPLES: BestPathSample[] = [
	{
		id: 'simple',
		config: SIMPLE_OUTPUT,
		bgp: SIMPLE_BGP,
		tries: [
			{ description: 'Turn on always-compare-med, which the router does not have', settings: { alwaysCompareMed: true } },
			{ description: 'Turn off deterministic-med: the order of arrival then counts', settings: { deterministicMed: false } },
			{ description: 'Turn off compare-routerid: path 1 against path 4 needs the order of arrival', settings: { compareRouterId: false } },
		],
	},
	{
		id: 'complex',
		config: COMPLEX_OUTPUT,
		bgp: COMPLEX_BGP,
		tries: [
			{ description: 'Without multipath-relax: path 2 has a different AS path', settings: { multipathRelax: false } },
			{ description: 'With maximum-paths ibgp 1: one path only', settings: { maximumPathsIbgp: 1 } },
		],
	},
];
