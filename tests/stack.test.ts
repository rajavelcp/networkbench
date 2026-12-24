import { describe, expect, it } from 'vitest';
import { stack } from '../src/lib/stack';

describe('stack', () => {
	it('keeps a lone note level with its line', () => {
		expect(stack([120], [44], 8)).toEqual({ tops: [120], drift: 0 });
	});

	it('keeps notes that do not touch where they want to be', () => {
		expect(stack([0, 100], [40, 40], 8).tops).toEqual([0, 100]);
	});

	// The home page's sample at 1366 and 1440: three sentences of three, three and two lines (22px
	// each) about three lines in a row, 28px apart, below about 95px of hint and comment lines.
	// Pushed down from the first, the last drifted 94px, past the page's two rows (56px); shared
	// around their lines, none drifts more than 46px.
	it('lets the first of a crowded run rise so none drifts far', () => {
		const want = [182, 210, 238];
		const { tops, drift } = stack(want, [66, 66, 44], 8);
		expect(tops).toEqual([136, 210, 284]);
		expect(drift).toBe(46);
		expect(drift).toBeLessThanOrEqual(2 * 28);
	});

	it('never rises above the column top, and never overlaps', () => {
		const heights = [60, 60, 60];
		const { tops } = stack([0, 10, 20], heights, 8);
		expect(tops[0]).toBe(0);
		for (let i = 1; i < tops.length; i++) expect(tops[i]).toBeGreaterThanOrEqual(tops[i - 1] + heights[i - 1] + 8);
	});

	it('joins a block to the one before when settling makes them overlap', () => {
		const heights = [50, 50, 50, 50];
		const { tops } = stack([0, 200, 210, 220], heights, 10);
		for (let i = 1; i < tops.length; i++) expect(tops[i]).toBeGreaterThanOrEqual(tops[i - 1] + heights[i - 1] + 10);
	});
});
