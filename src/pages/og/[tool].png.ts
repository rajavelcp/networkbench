// One preview image per tool, written to /og/<tool>.png at build time (src/lib/og.ts).

import type { APIRoute, GetStaticPaths } from 'astro';
import { type Tool, toolGroups } from '../../data/tools';
import { slugOf, toolImage } from '../../lib/og';

export const getStaticPaths = (() =>
	toolGroups.flatMap((group) => group.tools).map((tool) => ({ params: { tool: slugOf(tool) }, props: { tool } }))) satisfies GetStaticPaths;

export const GET: APIRoute<{ tool: Tool }> = async ({ props }) =>
	new Response(new Uint8Array(await toolImage(props.tool)), { headers: { 'Content-Type': 'image/png' } });
