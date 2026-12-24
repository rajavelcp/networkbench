import { describe, expect, it } from 'vitest';
import { AUTHOR, LINKS, SITE_NAME } from '../src/consts';
import { toolGroups } from '../src/data/tools';
import { homeData, jsonLd, toolData, toolsIndexData } from '../src/lib/structured';

const SITE = 'https://networkbench.net';
const tools = toolGroups.flatMap((group) => group.tools);
const graph = (data: Record<string, unknown>) => data['@graph'] as Record<string, any>[];

describe('home page', () => {
	it('describes the site and its author, with fixed IDs', () => {
		const [site, person] = graph(homeData(SITE));
		expect(homeData(SITE)['@context']).toBe('https://schema.org');
		expect(site).toMatchObject({ '@type': 'WebSite', name: SITE_NAME, '@id': 'https://networkbench.net/#website', url: 'https://networkbench.net/', author: { '@id': 'https://networkbench.net/#person' } });
		expect(person).toMatchObject({ '@type': 'Person', '@id': 'https://networkbench.net/#person', name: AUTHOR, url: LINKS.personal, sameAs: [LINKS.personal, LINKS.linkedin, LINKS.github, LINKS.bluesky] });
	});
});

describe('tool pages', () => {
	it('describe each tool from its entry in tools.ts', () => {
		for (const tool of tools) {
			const [app, crumbs] = graph(toolData(SITE, tool));
			expect(app, tool.href).toEqual({
				'@type': 'WebApplication',
				'@id': `${SITE}${tool.href}`,
				name: tool.title,
				description: tool.text,
				url: `${SITE}${tool.href}`,
				applicationCategory: 'UtilitiesApplication',
				operatingSystem: 'Any',
				browserRequirements: 'Requires JavaScript.',
				isAccessibleForFree: true,
				inLanguage: 'en',
				isPartOf: { '@id': `${SITE}/#website` },
				author: { '@id': `${SITE}/#person` },
			});
			expect(crumbs, tool.href).toEqual({
				'@type': 'BreadcrumbList',
				itemListElement: [
					{ '@type': 'ListItem', position: 1, name: 'Tools', item: `${SITE}/tools/` },
					{ '@type': 'ListItem', position: 2, name: tool.title, item: `${SITE}${tool.href}` },
				],
			});
		}
	});

	it('point to the author and site the home page defines', () => {
		const ids = new Set(graph(homeData(SITE)).map((node) => node['@id']));
		for (const tool of tools) {
			const [app] = graph(toolData(SITE, tool));
			expect(ids.has(app.author['@id']) && ids.has(app.isPartOf['@id']), tool.href).toBe(true);
		}
		const index = toolsIndexData(SITE) as Record<string, any>;
		expect(ids.has(index.author['@id']) && ids.has(index.isPartOf['@id'])).toBe(true);
	});
});

describe('tools index', () => {
	it('lists every tool once, in the order of the page', () => {
		const index = toolsIndexData(SITE) as Record<string, any>;
		expect(index).toMatchObject({ '@type': 'CollectionPage', '@id': `${SITE}/tools/`, url: `${SITE}/tools/` });
		expect(index.mainEntity.numberOfItems).toBe(tools.length);
		expect(index.mainEntity.itemListElement).toEqual(tools.map((tool, i) => ({ '@type': 'ListItem', position: i + 1, name: tool.title, url: `${SITE}${tool.href}` })));
		expect(new Set(tools.map((t) => t.href)).size).toBe(tools.length);
	});
});

describe('jsonLd', () => {
	it('escapes "<" so nothing can close the script tag, and still reads back the same', () => {
		const data = { name: '</script><script>alert(1)</script>', note: 'a < b' };
		const text = jsonLd(data);
		expect(text).not.toContain('<');
		expect(JSON.parse(text)).toEqual(data);
	});
});
