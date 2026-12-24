// Runs the route policy simulator's work in its Web Worker (policy.worker.ts), newest request first.
import { LatestWorker } from '../worker-client';
import type { PolicyRequest, PolicyResult } from './report';

const worker = () => new Worker(new URL('./policy.worker.ts', import.meta.url), { type: 'module', name: 'route-policy' });

export const simulator = () => new LatestWorker<PolicyRequest, PolicyResult>(worker, 8000, 'The simulator stopped unexpectedly.');
