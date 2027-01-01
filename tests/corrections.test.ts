import { describe, expect, it } from 'vitest';
import { correctionId, corrections, correctionsFor, fullDay } from '../src/data/corrections';
import { findTool } from '../src/data/tools';

describe('corrections', () => {
	it('has one entry per tool, for tools that exist', () => {
		expect(new Set(corrections.map((c) => c.href)).size).toBe(corrections.length);
		expect(new Set(corrections.map(correctionId)).size).toBe(corrections.length);
		for (const { href } of corrections) if (href !== '/tools/') expect(findTool(href), href).toBeDefined();
	});

	it('keeps them newest first', () => {
		const dates = corrections.map((c) => c.date);
		expect(dates).toEqual([...dates].sort().reverse());
	});

	// Shown under the tool's title, so it has to fit there and end without its own full stop.
	it('keeps the line under a tool’s title short', () => {
		for (const { urgent, tool } of corrections) if (urgent) expect(urgent, tool).toMatch(/^[a-z].{10,70}[^.]$/);
		expect(correctionsFor('/tools/config-remediation/')[0].urgent).toBeTruthy();
	});

	it('shows an entry about several tools on each of them, after the tool’s own', () => {
		for (const entry of corrections) {
			if (!findTool(entry.href)) expect(entry.tools?.length, entry.tool).toBeGreaterThan(0);
			for (const href of entry.tools ?? []) {
				expect(findTool(href), href).toBeDefined();
				expect(correctionsFor(href).at(-1), href).toBe(entry);
			}
		}
		expect(correctionsFor('/tools/config-remediation/').map((c) => c.tool)).toEqual(['Config remediation', 'All config tools']);
		expect(correctionsFor('/tools/time/')).toEqual([]);
	});

	it('gives the year where no month stands over the date', () => {
		expect(fullDay('2026-12-25')).toBe('December 25, 2026');
	});
});
