// Structured data (schema.org JSON-LD) for search engines: the site and its author on the home
// page, the list of tools on /tools/, and on each tool page the tool as a web application plus
// a breadcrumb. Everything comes from src/data/tools.ts and src/consts.ts. The author and the
// site have fixed IDs, so every page points to the same ones. Tests: tests/structured.test.ts.

import { AUTHOR, LINKS, SITE_DESCRIPTION, SITE_NAME } from '../consts';
import { type Tool, toolGroups } from '../data/tools';

type Node = Record<string, unknown>;

const CONTEXT = 'https://schema.org';
const url = (site: URL | string, path: string) => new URL(path, site).href;
const personId = (site: URL | string) => url(site, '/#person');
const websiteId = (site: URL | string) => url(site, '/#website');

export function homeData(site: URL | string): Node {
	return {
		'@context': CONTEXT,
		'@graph': [
			{
				'@type': 'WebSite',
				'@id': websiteId(site),
				name: SITE_NAME,
				url: url(site, '/'),
				description: SITE_DESCRIPTION,
				inLanguage: 'en',
				author: { '@id': personId(site) },
			},
			{
				'@type': 'Person',
				'@id': personId(site),
				name: AUTHOR,
				// His own site; this one is the workbench he builds.
				url: LINKS.personal,
				jobTitle: 'Network Architect',
				sameAs: [LINKS.personal, LINKS.linkedin, LINKS.github, LINKS.bluesky],
			},
		],
	};
}

const breadcrumb = (site: URL | string, trail: [string, string][]): Node => ({
	'@type': 'BreadcrumbList',
	itemListElement: trail.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: url(site, path) })),
});

export function toolsIndexData(site: URL | string): Node {
	const tools = toolGroups.flatMap((group) => group.tools);
	return {
		'@context': CONTEXT,
		'@type': 'CollectionPage',
		'@id': url(site, '/tools/'),
		name: 'Tools',
		url: url(site, '/tools/'),
		isPartOf: { '@id': websiteId(site) },
		author: { '@id': personId(site) },
		mainEntity: {
			'@type': 'ItemList',
			numberOfItems: tools.length,
			itemListElement: tools.map((tool, i) => ({ '@type': 'ListItem', position: i + 1, name: tool.title, url: url(site, tool.href) })),
		},
	};
}

export function toolData(site: URL | string, tool: Tool): Node {
	return {
		'@context': CONTEXT,
		'@graph': [
			{
				'@type': 'WebApplication',
				'@id': url(site, tool.href),
				name: tool.title,
				description: tool.text,
				url: url(site, tool.href),
				applicationCategory: 'UtilitiesApplication',
				operatingSystem: 'Any',
				browserRequirements: 'Requires JavaScript.',
				isAccessibleForFree: true,
				inLanguage: 'en',
				isPartOf: { '@id': websiteId(site) },
				author: { '@id': personId(site) },
			},
			breadcrumb(site, [
				['Tools', '/tools/'],
				[tool.title, tool.href],
			]),
		],
	};
}

// For a <script type="application/ld+json">: "<" is escaped so nothing in a title or
// description can close the script tag early.
export const jsonLd = (data: Node) => JSON.stringify(data).replace(/</g, '\\u003c');
