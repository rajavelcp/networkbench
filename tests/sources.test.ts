import { describe, expect, it } from 'vitest';
import { SOURCES } from '../src/data/sources';
import { toolGroups } from '../src/data/tools';

const tools = toolGroups.flatMap((group) => group.tools);

describe('the documents each tool links to', () => {
	it('has an entry for every tool and no other', () => {
		expect(Object.keys(SOURCES).sort()).toEqual(tools.map((tool) => tool.href).sort());
	});

	it('links over https, each document once a tool', () => {
		for (const [href, docs] of Object.entries(SOURCES)) {
			expect(new Set(docs.map((doc) => doc.href)).size, href).toBe(docs.length);
			for (const doc of docs) {
				expect(doc.href, doc.name).toMatch(/^https:\/\//);
				// The command references of developer.cisco.com have addresses without a file name.
				if (/(?:^|\.)cisco\.com$/.test(new URL(doc.href).hostname)) expect(doc.href, doc.name).toMatch(/\.html$|^https:\/\/developer\.cisco\.com\/docs\/[\w./-]+[a-z]$/);
			}
		}
	});

	it('links every RFC named under a tool’s title', () => {
		for (const tool of tools) {
			const linked = SOURCES[tool.href].map((doc) => doc.href).join(' ');
			// "RFCs 2328, 5340 (OSPFv3), 3101 (NSSAs) and 6987" names four.
			const named = /RFC/.test(tool.source) ? (tool.source.replace('IEEE 802', '').match(/\b\d{3,4}\b/g) ?? []) : [];
			for (const number of named) expect(linked, `${tool.href} RFC ${number}`).toContain(`/rfc${number}`);
		}
	});

	it('links no document for a tool that works from the arithmetic alone', () => {
		for (const tool of tools) if (/alone\.$/.test(tool.source)) expect(SOURCES[tool.href], tool.href).toEqual([]);
	});
});
