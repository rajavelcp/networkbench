// Runs the OSPF path and failure explainer's sweep in its Web Worker (sweep.worker.ts), newest
// request first.
import { LatestWorker } from '../worker-client';
import type { SweepRequest, SweepResult } from './whatif';

const worker = () => new Worker(new URL('./sweep.worker.ts', import.meta.url), { type: 'module', name: 'ospf-sweep' });

export const sweeper = () => new LatestWorker<SweepRequest, SweepResult>(worker, 20000, 'The sweep stopped unexpectedly.');
