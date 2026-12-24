import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { toolGroups } from '../src/data/tools';

// ARCHITECTURE.md explains every tool. This keeps its "The tools" part in step with
// src/data/tools.ts: each group a "###" heading and each tool a "####" heading with its address,
// in the index's order. Whether the text is still true is checked by reading, not here.
const text = readFileSync(new URL('../ARCHITECTURE.md', import.meta.url), 'utf8');
const toolsPart = text.slice(text.indexOf('\n## The tools\n'), text.indexOf('\n## ', text.indexOf('\n## The tools\n') + 1));

describe('ARCHITECTURE.md', () => {
	it('has a "The tools" part', () => {
		expect(text).toContain('\n## The tools\n');
	});

	it('has a section for every group and tool, in the order of the tools index', () => {
		const headings = [...toolsPart.matchAll(/^(###|####) (.+)$/gm)].map(([, level, title]) => `${level} ${title}`);
		const expected = toolGroups.flatMap((group) => [`### ${group.title}`, ...group.tools.map((tool) => `#### ${tool.title}`)]);
		expect(headings).toEqual(expected);
	});

	it('gives each tool its address', () => {
		for (const tool of toolGroups.flatMap((group) => group.tools)) {
			const start = toolsPart.indexOf(`#### ${tool.title}\n`);
			const section = toolsPart.slice(start, toolsPart.indexOf('\n###', start + 1));
			expect(section, tool.title).toContain(`\`${tool.href}\``);
		}
	});
});
