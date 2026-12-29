import { describe, expect, it } from 'vitest';
import { correctionFor, correctionId, corrections } from '../src/data/corrections';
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
		expect(correctionFor('/tools/config-remediation/')?.urgent).toBeTruthy();
	});
});
