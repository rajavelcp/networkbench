import { describe, expect, it } from 'vitest';
import { readOverview, readSightings } from '../src/lib/ripestat';

// The answers below are RIPEstat's own, of 2026-12-25, cut to the fields the page reads.
const microsoft = [{ asn: 8075, holder: 'MICROSOFT-CORP-MSN-AS-BLOCK - Microsoft Corporation' }];

describe('readOverview', () => {
	it('does not take the covering prefix’s announcement for the one asked for', () => {
		const data = { resource: '20.0.0.0/11', announced: true, is_less_specific: true, asns: microsoft, related_prefixes: [] };
		for (const asked of ['20.31.253.108/32', '20.31.253.0/24'])
			expect(readOverview(asked, data), asked).toEqual({ announced: false, covering: '20.0.0.0/11', more: [], less: [] });
	});

	it('splits the related prefixes: inside the one asked for, and around the covering one', () => {
		const data = { resource: '8.0.0.0/12', announced: true, is_less_specific: true, asns: [{ asn: 3356, holder: 'LEVEL3' }], related_prefixes: ['8.0.0.0/9', '8.8.4.0/24', '8.8.8.0/24'] };
		expect(readOverview('8.8.0.0/16', data)).toEqual({ announced: false, covering: '8.0.0.0/12', more: ['8.8.4.0/24', '8.8.8.0/24'], less: ['8.0.0.0/9'] });
	});

	it('reads an announced prefix, however its IPv6 address is written', () => {
		const google = [{ asn: 15169, holder: 'GOOGLE - Google LLC' }];
		expect(readOverview('2a00:1450:4001::/48', { resource: '2a00:1450:4001::/48', announced: true, is_less_specific: false, asns: google, related_prefixes: ['2a00:1450::/32'] })).toEqual({
			announced: true,
			covering: null,
			more: [],
			less: ['2a00:1450::/32'],
		});
		expect(readOverview('2a00:1450:4001:0::/48', { resource: '2a00:1450:4001::/48', announced: true, is_less_specific: true, asns: google }).covering).toBeNull();
	});

	it('names no covering prefix when there is none', () => {
		expect(readOverview('192.0.2.0/24', { resource: '192.0.2.0/24', announced: false, is_less_specific: false, asns: [], related_prefixes: [] })).toEqual({ announced: false, covering: null, more: [], less: [] });
		expect(readOverview('8.0.0.0/8', { resource: '8.0.0.0/8', announced: false, is_less_specific: false, asns: [], related_prefixes: ['8.0.0.0/9'] })).toMatchObject({ announced: false, covering: null, more: ['8.0.0.0/9'] });
	});
});

describe('readSightings', () => {
	it('counts the peers with a route and names the origins they see', () => {
		expect(readSightings({ bgp_state: [{ source_id: '00-1', path: [1299, 3356] }, { source_id: '00-1', path: [3356] }, { source_id: '01-2', path: [174, 3356] }] })).toEqual({ peers: 2, origins: [3356] });
		expect(readSightings({ bgp_state: [] })).toEqual({ peers: 0, origins: [] });
	});
});
