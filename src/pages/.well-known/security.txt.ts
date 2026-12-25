// /.well-known/security.txt, written at build time so that each deploy renews its expiry date
// (src/lib/security-txt.ts).

import type { APIRoute } from 'astro';
import { securityTxt } from '../../lib/security-txt';

export const GET: APIRoute = () => new Response(securityTxt(new Date()), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
