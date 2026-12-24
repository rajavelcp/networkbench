import { describe, expect, it } from 'vitest';
import { filterNeighbours, positionShares, readNeighbours } from '../src/lib/neighbours';

// Rows in the shape RIPEstat's asn-neighbours returns, with documentation AS numbers (RFC 5398).
// Expected values are counted by hand from these rows.
const A = 64496;
const B = 64497;
const C = 64498;
const D = 64499;
const E = 64500;

const row = (asn: unknown, type: unknown, v4?: unknown, v6?: unknown) => ({ asn, type, power: 1, v4_peers: v4, v6_peers: v6 });

const SAMPLE = {
	neighbour_counts: { left: 2, right: 2, unique: 4, uncertain: 1 },
	neighbours: [
		row(A, 'left', 659, 656),
		row(A, 'right', 0, 4), // A listed twice: merged, routes added up
		row(B, 'left', 20096, 76481),
		row(C, 'right', 13, 0), // IPv4 only
		row(D, 'uncertain', 0, 30), // IPv6 only
		row(D, 'right', 0, 2),
		row(E, 'right', 100, 1563),
	],
};

describe('AS neighbours', () => {
	it('merges the rows of each AS and ranks by all routes', () => {
		const t = readNeighbours(SAMPLE);
		expect(t.neighbours.map(({ asn, positions, routes }) => ({ asn, positions, routes }))).toEqual([
			{ asn: B, positions: ['upstream'], routes: { 4: 20096, 6: 76481 } },
			{ asn: E, positions: ['downstream'], routes: { 4: 100, 6: 1563 } },
			{ asn: A, positions: ['upstream', 'downstream'], routes: { 4: 659, 6: 660 } },
			{ asn: D, positions: ['downstream', 'uncertain'], routes: { 4: 0, 6: 32 } },
			{ asn: C, positions: ['downstream'], routes: { 4: 13, 6: 0 } },
		]);
		expect([t.ranked, t.counts, t.skipped]).toEqual([true, { 4: 4, 6: 4 }, 0]);
	});

	it('ranks each family by its own routes and leaves out ASes without any', () => {
		const t = readNeighbours(SAMPLE);
		expect(filterNeighbours(t, { family: 4 }).map((n) => n.asn)).toEqual([B, A, E, C]);
		expect(filterNeighbours(t, { family: 6 }).map((n) => n.asn)).toEqual([B, E, A, D]);
	});

	it('breaks ties by AS number', () => {
		const t = readNeighbours({ neighbours: [row(C, 'left', 5, 5), row(A, 'left', 5, 5), row(B, 'left', 9, 1)] });
		expect(t.neighbours.map((n) => n.asn)).toEqual([A, B, C]);
		expect(filterNeighbours(t, { family: 4 }).map((n) => n.asn)).toEqual([B, A, C]);
	});

	it('filters by position, an AS listed in several matching each', () => {
		const t = readNeighbours(SAMPLE);
		expect(filterNeighbours(t, { position: 'upstream' }).map((n) => n.asn)).toEqual([B, A]);
		expect(filterNeighbours(t, { position: 'downstream' }).map((n) => n.asn)).toEqual([E, A, D, C]);
		expect(filterNeighbours(t, { position: 'uncertain', family: 4 })).toEqual([]);
		// In a family's list, only where routes of that family were seen: A is downstream in IPv6 only.
		expect(filterNeighbours(t, { position: 'downstream', family: 4 }).map((n) => n.asn)).toEqual([E, C]);
		expect(filterNeighbours(t, { position: 'downstream', family: 6 }).map((n) => n.asn)).toEqual([E, A, D]);
		expect(filterNeighbours(t, { position: 'uncertain', family: 6 }).map((n) => n.asn)).toEqual([D]);
	});

	it('finds an AS by the start of its number, and by nothing else', () => {
		const t = readNeighbours(SAMPLE);
		expect(filterNeighbours(t, { query: 'AS64496' }).map((n) => n.asn)).toEqual([A]);
		expect(filterNeighbours(t, { query: ' as 6449 ' }).map((n) => n.asn)).toEqual([B, A, D, C]); // not 64500
		expect(filterNeighbours(t, { query: '64497' }).map((n) => n.asn)).toEqual([B]);
		expect(filterNeighbours(t, { query: '4496' })).toEqual([]); // the start only
		expect(filterNeighbours(t, { query: 'transit' })).toEqual([]); // holder names are not searched
		expect(filterNeighbours(t, { query: 'AS' })).toEqual([]);
		expect(filterNeighbours(t, { query: '  ' })).toHaveLength(5);
	});

	it('splits the routes by position, most first, with their shares', () => {
		// AS174 next to AS9009 in November 2026: 405,228 IPv4 routes upstream, 2,888 downstream.
		const t = readNeighbours({ neighbours: [row(A, 'right', 2888, 0), row(A, 'left', 405228, 39128), row(B, 'left', 60, 0), row(B, 'right', 40, 0), row(C, 'left', 995, 0), row(C, 'right', 5, 0)] });
		const a = t.neighbours.find((n) => n.asn === A)!;
		expect(a.byPosition).toEqual({ upstream: { 4: 405228, 6: 39128 }, downstream: { 4: 2888, 6: 0 } });
		expect(a.routes).toEqual({ 4: 408116, 6: 39128 });
		expect(positionShares(a, 4)).toEqual([
			{ position: 'upstream', routes: 405228, share: '>99%' },
			{ position: 'downstream', routes: 2888, share: '<1%' },
		]);
		expect(positionShares(a, 6)).toEqual([{ position: 'upstream', routes: 39128, share: '' }]); // no IPv6 downstream
		expect(positionShares(t.neighbours.find((n) => n.asn === B)!, 4).map((p) => p.share)).toEqual(['60%', '40%']);
		expect(positionShares(t.neighbours.find((n) => n.asn === C)!, 4).map((p) => p.share)).toEqual(['>99%', '<1%']); // 99.5 and 0.5
		const tie = readNeighbours({ neighbours: [row(D, 'uncertain', 5, 0), row(D, 'right', 5, 0)] }).neighbours[0];
		expect(positionShares(tie, 4)).toEqual([
			{ position: 'downstream', routes: 5, share: '50%' },
			{ position: 'uncertain', routes: 5, share: '50%' },
		]);
	});

	it('gives the positions alone when there are no counts', () => {
		const t = readNeighbours({ neighbours: [{ asn: A, type: 'right' }, { asn: A, type: 'left' }] });
		expect(t.neighbours[0].byPosition).toBeNull();
		expect(positionShares(t.neighbours[0], 4)).toEqual([
			{ position: 'upstream', routes: 0, share: '' },
			{ position: 'downstream', routes: 0, share: '' },
		]);
	});

	it('lists ASes without route counts after the counted ones, by AS number, never ranked', () => {
		const t = readNeighbours({ neighbours: [{ asn: C, type: 'left' }, { asn: A, type: 'right' }, row(B, 'left', 1, 0)] });
		expect(t.neighbours.map((n) => [n.asn, n.routes])).toEqual([
			[B, { 4: 1, 6: 0 }],
			[A, null],
			[C, null],
		]);
		expect([t.ranked, t.counts]).toEqual([true, { 4: 1, 6: 0 }]);
		expect(filterNeighbours(t, { family: 4 }).map((n) => n.asn)).toEqual([B]);
	});

	it('gives an AS no total when one of its rows has no counts', () => {
		const t = readNeighbours({ neighbours: [row(A, 'left', 10, 10), { asn: A, type: 'right' }, row(B, 'right', 10, 10), row(B, 'left', 1.5, 0)] });
		expect(t.neighbours.map((n) => [n.asn, n.routes])).toEqual([
			[A, null],
			[B, null],
		]);
		expect(t.ranked).toBe(false);
	});

	it('shows every AS by number when no counts are given, ignoring the family', () => {
		// The AS6939 case: hundreds of neighbours, no route counts.
		const t = readNeighbours({ neighbours: [{ asn: C, type: 'left' }, { asn: A, type: 'right' }, { asn: B, type: 'uncertain' }] });
		expect([t.ranked, t.counts]).toEqual([false, { 4: 0, 6: 0 }]);
		expect(filterNeighbours(t, { family: 6 }).map((n) => n.asn)).toEqual([A, B, C]);
		expect(filterNeighbours(t, { family: 6, position: 'upstream' }).map((n) => n.asn)).toEqual([C]);
	});

	it('skips rows it does not understand', () => {
		const t = readNeighbours({
			neighbours: [row(A, 'left', 1, 1), row('64497', 'left', 1, 1), row(0, 'left'), row(4294967296, 'left'), row(1.5, 'left'), row(B, 'sideways', 1, 1), null, 'x'],
		});
		expect(t.neighbours.map((n) => n.asn)).toEqual([A]);
		expect(t.skipped).toBe(7);
		expect(readNeighbours({ neighbours: [row(4294967295, 'right', 0, 0)] }).neighbours).toHaveLength(1);
	});

	it('reads an empty or missing answer as no neighbours', () => {
		for (const data of [{ neighbours: [] }, {}, null, { neighbours: 'none' }]) {
			expect(readNeighbours(data)).toEqual({ neighbours: [], ranked: false, counts: { 4: 0, 6: 0 }, skipped: 0 });
		}
	});
});
