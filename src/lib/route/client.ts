// Runs the route lookup in its Web Worker (route.worker.ts), newest request first.
import { LatestWorker } from '../worker-client';
import type { LookupRequest, LookupResult } from './lookup';

const worker = () => new Worker(new URL('./route.worker.ts', import.meta.url), { type: 'module', name: 'route-lookup' });

export const routeLookup = () => new LatestWorker<LookupRequest, LookupResult>(worker, 10_000, 'The lookup stopped unexpectedly.');
