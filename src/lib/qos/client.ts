// Runs the QoS policy analyzer's work in its Web Worker (analyze.worker.ts), newest request first.
import { LatestWorker } from '../worker-client';
import type { QosRequest, QosResult } from './report';

const worker = () => new Worker(new URL('./analyze.worker.ts', import.meta.url), { type: 'module', name: 'qos-analyzer' });

export const analyzer = () => new LatestWorker<QosRequest, QosResult>(worker, 8000, 'The analyzer stopped unexpectedly.');
