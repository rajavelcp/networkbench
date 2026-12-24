import { describe, expect, it } from 'vitest';
import { type Settings, decide, defaultSettings } from '../src/lib/bestpath/decide';
import { detectOutputPlatform, parseBgpOutput, settingsFromConfig, withArrival } from '../src/lib/bestpath/parse';
import { parseAddress } from '../src/lib/ip';

const ip = (t: string) => parseAddress(t)?.value;

// The outputs below follow the shapes of Cisco's samples (IOS IP Routing: BGP Command Reference,
// "show ip bgp" and "bgp deterministic-med"; Nexus 9000 10.6(x) unicast routing guide), with
// documentation addresses and private AS numbers in place of the originals.

// "bgp deterministic-med" in the command reference: the same three paths, received in two
// orders without deterministic-med, then with it.
const DMED_FIRST = `Router# show ip bgp 203.0.113.0
BGP routing table entry for 203.0.113.0/24, version 40
Paths: (3 available, best #3, advertised over IBGP, EBGP)
  64509
    192.0.2.10 from 192.0.2.10 (192.0.2.1)
      Origin IGP, metric 0, localpref 100, valid, internal
  64551
    192.0.2.22 from 192.0.2.22 (192.0.2.2)
      Origin IGP, metric 20, localpref 100, valid, internal
  64551
    192.0.2.3 from 192.0.2.3 (198.51.100.1)
      Origin IGP, metric 30, valid, external, best
`;
const DMED_SECOND = `Router# show ip bgp 203.0.113.0
BGP routing table entry for 203.0.113.0/24, version 2
Paths: (3 available, best #3, advertised over EBGP)
  64509
    192.0.2.10 from 192.0.2.10 (192.0.2.1)
      Origin IGP, metric 0, localpref 100, valid, internal
  64551
    192.0.2.3 from 192.0.2.3 (198.51.100.1)
      Origin IGP, metric 30, valid, external
  64551
    192.0.2.22 from 192.0.2.22 (192.0.2.2)
      Origin IGP, metric 20, localpref 100, valid, internal, best
`;
const DMED_ON = `Router# show ip bgp 203.0.113.0
BGP routing table entry for 203.0.113.0/24, version 15
Paths: (3 available, best #1, advertised over EBGP)
  64509
    192.0.2.10 from 192.0.2.10 (192.0.2.1)
      Origin IGP, metric 0, localpref 100, valid, internal, best
  64551
    192.0.2.22 from 192.0.2.22 (192.0.2.2)
      Origin IGP, metric 20, localpref 100, valid, internal
  64551
    192.0.2.3 from 192.0.2.3 (198.51.100.1)
      Origin IGP, metric 30, valid, external
`;

// "show ip bgp 10.3.3.3 255.255.255.255": three eBGP paths, one with weight 100.
const IOS_WEIGHT = `Device# show ip bgp 198.51.100.3 255.255.255.255
BGP routing table entry for 198.51.100.3/32, version 35
Paths: (3 available, best #2, table default)
Multipath: eBGP
Flag: 0x860
  Advertised to update-groups:
     1
  64500
    192.0.2.165 from 192.0.2.165 (198.51.100.102)
      Origin incomplete, localpref 100, valid, external, backup/repair
      Only allowed to recurse through connected route
  64500
    192.0.2.166 from 192.0.2.166 (198.51.100.102)
      Origin incomplete, localpref 100, weight 100, valid, external, best
      Only allowed to recurse through connected route
  64500
    192.0.2.167 from 192.0.2.167 (198.51.100.104)
      Origin incomplete, localpref 100, valid, external,
      Only allowed to recurse through connected route
`;

// "show ip bgp 192.168.1.0": an update group number just above the first AS path.
const IOS_GROUPS = `Device# show ip bgp 203.0.113.0
BGP routing table entry for 203.0.113.0/24, version 22
Paths: (2 available, best #2, table default)
  Additional-path
  Advertised to update-groups:
     3
  64510 64510
    192.0.2.32 from 198.51.100.12 (198.51.100.22)
      Origin IGP, metric 0, localpref 100, valid, internal, backup/repair
  64510 64510
    192.0.2.12 from 192.0.2.12 (198.51.100.33)
      Origin IGP, localpref 100, valid, external, best , recursive-via-connected
`;

// "show bgp ipv6 unicast 2010::1/128": a link-local next hop in parentheses, and the RPKI state.
const IOS_V6 = `Router# show bgp ipv6 unicast 2001:db8:10::1/128
BGP routing table entry for 2001:db8:10::1/128, version 5
Paths: (1 available, best #1, table default)
  Advertised to update-groups:
     1          2
  Refresh Epoch 1
  64503
    2001:db8:2::1 (FE80::A8BB:CCFF:FE00:300) from 2001:db8:2::1 (192.0.2.3)
      Origin IGP, metric 0, localpref 100, valid, external, best
      path 079ECBD0 RPKI State not found
`;

// Additional-paths sample shapes: Refresh Epoch, a route reflector client, Originator and
// Cluster list, a recursive next hop with its metric, and a local network. The
// "(received-only)" and "(inaccessible)" marks are not in Cisco's samples; they are written as
// IOS prints them and must be checked on a device.
const IOS_MIXED = `BGP routing table entry for 198.51.100.0/24, version 7
Paths: (4 available, best #4, table default)
  Refresh Epoch 1
  64500, (received-only)
    192.0.2.1 from 192.0.2.1 (192.0.2.1)
      Origin IGP, localpref 100, valid, external
      rx pathid: 0, tx pathid: 0
  Refresh Epoch 1
  Local, (Received from a RR-client)
    10.0.0.9 (inaccessible) from 10.0.0.2 (10.255.0.2)
      Origin IGP, metric 0, localpref 100, valid, internal
      Originator: 10.255.0.9, Cluster list: 10.255.0.3
  Refresh Epoch 1
  64501 {64502,64503}
    10.0.0.7 (metric 20) from 10.0.0.3 (10.255.0.3)
      Origin EGP, metric 5, localpref 200, valid, internal
      Originator: 10.255.0.7, Cluster list: 10.255.0.3 10.255.0.4
      Community: 64501:100
      Updated on Nov 3 2026 10:00:00 UTC
  Refresh Epoch 1
  Local
    0.0.0.0 from 0.0.0.0 (10.255.0.1)
      Origin IGP, metric 0, localpref 100, weight 32768, valid, sourced, local, best
      rx pathid: 0, tx pathid: 0x0
`;

// NX-OS "Configure BGP PIC Edge": an internal backup path and the external best path.
const NXOS_BACKUP = `switch(config)# show ip bgp 203.0.113.0/24
BGP routing table information for VRF default, address family IPv4 Unicast
BGP routing table entry for 203.0.113.0/24, version 4
Paths: (2 available, best #2)
Flags: (0x00001a) on xmit-list, is in urib, is best urib route

  Path type: internal, path is valid, not best reason: Internal path, backup path
  AS-Path: 64600 , path sourced external to AS
    192.0.2.6 (metric 0) from 192.0.2.6 (192.0.2.6)
      Origin IGP, MED not set, localpref 100, weight 0

  Advertised path-id 1
  Path type: external, path is valid, is best path
  AS-Path: 64600 , path sourced external to AS
    198.51.100.6 (metric 0) from 198.51.100.6 (203.0.113.1)
      Origin IGP, MED not set, localpref 100, weight 0

  Path-id 1 advertised to peers:
    192.0.2.6
`;

// NX-OS link bandwidth: two equal eBGP paths, the best and a multipath.
const NXOS_MULTIPATH = `switch# show bgp ipv4 unicast 198.51.100.1/32
BGP routing table information for VRF default, address family IPv4 Unicast
BGP routing table entry for 198.51.100.1/32, version 403
Paths: (2 available, best #1)
Flags: (0x8000001a) (high32 0x002000) on xmit-list, is in urib, is best urib route, is in HW

  Advertised path-id 1
  Path type: external, path is valid, is best path, no labeled nexthop, in rib
  AS-Path: 64510 64520 64530 {64540} , path sourced external to AS
    192.0.2.2 (metric 0) from 192.0.2.2 (192.0.2.2)
      Origin EGP, MED 2219, localpref 100, weight 0
      Community: 64510:1
      Extcommunity: LB:1:125000000

  Path type: external, path is valid, is multi-path, no labeled nexthop, in rib
  AS-Path: 64510 64520 64530 {64540} , path sourced external to AS
    192.0.2.3 (metric 0) from 192.0.2.2 (192.0.2.2)
      Origin EGP, MED 2219, localpref 100, weight 0
      Community: 64510:1
      Extcommunity: LB:1:250000000
`;

// NX-OS VRF verification samples: reflected paths with Originator and Cluster list, IPv6 with an
// IPv4-mapped next hop.
const NXOS_V6 = `switch(config-vrf)# show bgp ipv6 unicast 2001:db8:1::1/64
BGP routing table information for VRF default, address family IPv6 Unicast
BGP routing table entry for 2001:db8:1::1/64, version 13
Paths: (1 available, best #1)
Flags: (0x08041a) on xmit-list, is in u6rib, is best u6rib route, is in HW

  Advertised path-id 1
  Path type: internal, path is valid, is best path
             Imported from 192.0.2.33:3:2001:db8:1::1/64 (VRF vni100)
  AS-Path: 64650 , path sourced external to AS
    ::ffff:192.0.2.10 (metric 81) from 198.51.100.101 (198.51.100.101)
      Origin incomplete, MED 0, localpref 100, weight 0
      Received label 100
      Extcommunity:
          RT:100:100
          ENCAP:8
          Router MAC:5254.004e.a437
      Originator: 192.0.2.10 Cluster list: 198.51.100.101

  Path-id 1 advertised to peers:
    2001:db8:30::2
`;

const s = (platform: 'ios' | 'nxos', over: Partial<Settings> = {}): Settings => ({ ...defaultSettings(platform), ...over });
const run = (text: string, settings: Settings) => {
	const parsed = parseBgpOutput(text);
	expect(parsed.problems).toEqual([]);
	return { parsed, decision: decide(withArrival(parsed, settings), settings) };
};

describe('IOS-XE output', () => {
	it('reads every field of a path', () => {
		const p = parseBgpOutput(IOS_MIXED);
		expect(p.platform).toBe('ios');
		expect(p.prefix).toBe('198.51.100.0/24');
		expect([p.available, p.listedBest]).toEqual([4, 4]);
		expect(p.notes).toEqual([]);
		const [ro, inacc, reflected, local] = p.paths.map((x) => x.path);
		expect(ro).toMatchObject({ asPath: '64500', kind: 'ebgp', invalid: 'received only (kept by soft reconfiguration, not used)', localPref: 100, med: null });
		expect(inacc).toMatchObject({ asPath: '', kind: 'ibgp', invalid: 'next hop inaccessible', originatorId: ip('10.255.0.9'), clusterListLength: 1 });
		expect(reflected).toEqual({
			id: '3',
			asPath: '64501 {64502,64503}',
			origin: 'egp',
			med: 5,
			localPref: 200,
			weight: 0,
			kind: 'ibgp',
			igpMetric: 20,
			routerId: ip('10.255.0.3'),
			originatorId: ip('10.255.0.7'),
			clusterListLength: 2,
			peer: parseAddress('10.0.0.3'),
			received: null,
			routerBest: false,
		});
		expect(local).toMatchObject({ kind: 'local', source: 'sourced', peer: null, weight: 32768, routerBest: true, routerId: ip('10.255.0.1') });
	});

	it('agrees with the router in Cisco’s deterministic-med example, in both orders of arrival', () => {
		const first = run(DMED_FIRST, s('ios'));
		expect(first.decision.best).toBe('3');
		expect(first.decision.agreesWithRouter).toBe(true);
		const second = run(DMED_SECOND, s('ios'));
		expect(second.decision.best).toBe('3');
		expect(second.decision.agreesWithRouter).toBe(true);
		// The external path wins in the first order on eBGP over iBGP, the internal one in the
		// second on MED, as Cisco's example explains.
		expect(first.decision.trace.at(-1)).toMatchObject({ winner: '3', step: 'peer-type' });
		expect(second.decision.trace.at(-1)).toMatchObject({ winner: '3', step: 'med', detail: 'MED 20 against MED 30' });
		const on = run(DMED_ON, s('ios', { deterministicMed: true }));
		expect(on.decision.best).toBe('1');
		expect(on.decision.agreesWithRouter).toBe(true);
	});

	it('takes the order of arrival from the list only without deterministic-med', () => {
		const p = parseBgpOutput(DMED_FIRST);
		expect(withArrival(p, s('ios')).map((x) => x.received)).toEqual([2, 1, 0]);
		expect(withArrival(p, s('ios', { deterministicMed: true })).map((x) => x.received)).toEqual([null, null, null]);
	});

	it('reads weight, connected next hops and update groups', () => {
		const w = run(IOS_WEIGHT, s('ios'));
		expect(w.parsed.notes).toEqual([]);
		expect(w.decision).toMatchObject({ best: '2', agreesWithRouter: true });
		expect(w.decision.paths[0].againstBest).toMatchObject({ step: 'weight', detail: 'weight 100 against weight 0' });
		const g = run(IOS_GROUPS, s('ios'));
		expect(g.parsed.notes).toEqual([]);
		expect(g.parsed.paths.map((x) => x.path.asPath)).toEqual(['64510 64510', '64510 64510']);
		expect(g.decision).toMatchObject({ best: '2', agreesWithRouter: true });
		expect(g.decision.paths[0].againstBest?.step).toBe('peer-type');
	});

	it('reads IPv6 paths with a link-local next hop', () => {
		const p = parseBgpOutput(IOS_V6);
		expect(p.notes).toEqual([]);
		expect(p.paths[0].path).toMatchObject({ peer: parseAddress('2001:db8:2::1'), routerId: ip('192.0.2.3'), routerBest: true });
	});
});

describe('NX-OS output', () => {
	it('reads the guide’s backup-path sample and agrees with the router', () => {
		const r = run(NXOS_BACKUP, s('nxos'));
		expect(r.parsed.platform).toBe('nxos');
		expect(r.parsed.notes).toEqual([]);
		expect(r.parsed.paths.map((x) => x.path.kind)).toEqual(['ibgp', 'ebgp']);
		expect(r.decision).toMatchObject({ best: '2', agreesWithRouter: true });
	});

	it('reads multipath marks, and the current best decides between equal eBGP paths', () => {
		const r = run(NXOS_MULTIPATH, s('nxos', { maximumPaths: 2 }));
		expect(r.parsed.notes).toEqual([]);
		expect(r.parsed.paths.map((x) => [x.path.routerBest, x.multipath])).toEqual([
			[true, false],
			[false, true],
		]);
		expect(r.parsed.paths[0].path).toMatchObject({ origin: 'egp', med: 2219, asPath: '64510 64520 64530 {64540}' });
		expect(r.decision).toMatchObject({ best: '1', agreesWithRouter: true, usedRouterMarker: true });
		expect(r.decision.multipath?.installed).toEqual(['1', '2']);
	});

	it('reads reflected IPv6 paths', () => {
		const p = parseBgpOutput(NXOS_V6);
		expect(p.notes).toEqual([]);
		expect(p.paths[0].path).toMatchObject({
			kind: 'ibgp',
			igpMetric: 81,
			med: 0,
			origin: 'incomplete',
			originatorId: ip('192.0.2.10'),
			clusterListLength: 1,
			routerId: ip('198.51.100.101'),
		});
	});

	it('reads local paths and a missing AS path', () => {
		const p = parseBgpOutput(`BGP routing table entry for 203.0.113.0/24, version 2
Paths: (1 available, best #1)
  Path type: local, path is valid, is best path
  AS-Path: NONE, path locally originated
    0.0.0.0 (metric 0) from 0.0.0.0 (192.0.2.1)
      Origin IGP, MED not set, localpref 100, weight 32768
`);
		expect(p.notes).toEqual([]);
		expect(p.paths[0].path).toMatchObject({ kind: 'local', asPath: '', peer: null, weight: 32768 });
	});
});

describe('what the parser refuses or notes', () => {
	it('refuses the table of all prefixes and more than one prefix', () => {
		expect(parseBgpOutput('     Network          Next Hop            Metric LocPrf Weight Path\n *>  10.0.0.0/8 192.0.2.1 0 0 64500 i').problems).toHaveLength(1);
		expect(parseBgpOutput(DMED_FIRST + DMED_SECOND).problems).toEqual(['The output holds more than one prefix. Paste the paths of one prefix.']);
		expect(parseBgpOutput('hello').problems).toHaveLength(1);
	});

	it('names each line it did not read', () => {
		const p = parseBgpOutput(DMED_FIRST.replace('valid, internal\n', 'valid, internal, frobnicated\n      Some new line\n'));
		expect(p.notes).toEqual(['Line 6: "frobnicated" was not read.', 'Line 7: "Some new line" was not read.']);
	});

	it('marks attributes the engine does not compare', () => {
		const aigp = parseBgpOutput(DMED_FIRST.replace('valid, internal\n', 'valid, internal\n      AIGP metric 10\n'));
		expect(aigp.paths[0].path.unmodelled).toEqual(['an AIGP metric']);
		const cost = parseBgpOutput(NXOS_BACKUP.replace('weight 0\n', 'weight 0\n      Extcommunity: COST:pre-bestpath:128:100\n'));
		expect(cost.paths[0].path.unmodelled).toEqual(['a cost community']);
		expect(decide(withArrival(cost, s('nxos')), s('nxos')).status).toBe('not-modelled');
	});

	it('notes a header that does not match the paths', () => {
		expect(parseBgpOutput(DMED_FIRST.replace('3 available', '4 available')).notes).toEqual(['The output says 4 paths are available, and 3 were read.']);
	});

	it('detects the platform', () => {
		expect(detectOutputPlatform(DMED_FIRST)).toBe('ios');
		expect(detectOutputPlatform(NXOS_BACKUP)).toBe('nxos');
		expect(detectOutputPlatform('nothing')).toBeNull();
	});
});

describe('settings from a router bgp section', () => {
	it('reads IOS-XE settings inside router bgp only', () => {
		const r = settingsFromConfig(
			`router ospf 1
 maximum-paths 8
!
router bgp 64500
 bgp always-compare-med
 bgp deterministic-med
 bgp bestpath med confed missing-as-worst
 bgp bestpath compare-routerid
 bgp default local-preference 150
 bgp bestpath igp-metric ignore
 !
 address-family ipv4
  maximum-paths 4
  maximum-paths ibgp 2
 exit-address-family
!
line vty 0 4
 maximum-paths 9
`,
			'ios',
		);
		expect(r.settings).toEqual({
			alwaysCompareMed: true,
			deterministicMed: true,
			medConfed: true,
			medMissingAsWorst: true,
			compareRouterId: true,
			defaultLocalPref: 150,
			maximumPaths: 4,
			maximumPathsIbgp: 2,
		});
		expect(r.notes).toEqual(['"bgp bestpath igp-metric ignore" is not in Cisco’s IOS-XE best-path document, so it is not modelled.']);
	});

	it('reads NX-OS settings, and leaves a setting with two values unset', () => {
		const r = settingsFromConfig(
			`router bgp 64600
  bestpath as-path multipath-relax
  bestpath med non-deterministic
  bestpath igp-metric ignore
  address-family ipv4 unicast
    maximum-paths 4
  vrf blue
    address-family ipv4 unicast
      maximum-paths 8
`,
			'nxos',
		);
		expect(r.settings).toEqual({ multipathRelax: true, deterministicMed: false, igpMetricIgnore: true });
		expect(r.notes).toEqual(['"maximumPaths" has more than one value in the configuration (4, 8), in different address families or VRFs; set it below.']);
	});

	it('reads pasted lines without a router bgp line', () => {
		expect(settingsFromConfig('bgp deterministic-med\nmaximum-paths 2', 'ios').settings).toEqual({ deterministicMed: true, maximumPaths: 2 });
	});
});
