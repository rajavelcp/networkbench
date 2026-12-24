// Runs the link config checker in its Web Worker (link.worker.ts), newest request first.
import { LatestWorker } from '../worker-client';
import type { LinkRequest, LinkResult } from './report';

const worker = () => new Worker(new URL('./link.worker.ts', import.meta.url), { type: 'module', name: 'link-check' });

export const linkChecker = () => new LatestWorker<LinkRequest, LinkResult>(worker, 8000, 'The comparison stopped unexpectedly.');
