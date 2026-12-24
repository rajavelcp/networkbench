// The preview image for every page that is not a tool, written to /og.png at build time
// (siteCard in src/lib/og.ts).

import type { APIRoute } from 'astro';
import { siteImage } from '../lib/og';

export const GET: APIRoute = async () => new Response(new Uint8Array(await siteImage()), { headers: { 'Content-Type': 'image/png' } });
