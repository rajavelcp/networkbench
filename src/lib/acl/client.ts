// Runs the ACL analyzer's work in its Web Worker (analyze.worker.ts), newest request first.
import { LatestWorker } from '../worker-client';
import type { AclRequest, AclResult } from './report';

const worker = () => new Worker(new URL('./analyze.worker.ts', import.meta.url), { type: 'module', name: 'acl-analyzer' });

// Analysis follows typing, so it gets a short limit; a cleanup analyzes the list again after each
// line it removes, so it gets longer.
export const analyzer = () => new LatestWorker<AclRequest, AclResult>(worker, 8000, 'The analyzer stopped unexpectedly.');
export const comparer = () => new LatestWorker<AclRequest, AclResult>(worker, 20000, 'The analyzer stopped unexpectedly.');
export const flowTester = () => new LatestWorker<AclRequest, AclResult>(worker, 20000, 'The analyzer stopped unexpectedly.');
export const cleaner = () => new LatestWorker<AclRequest, AclResult>(worker, 30000, 'The analyzer stopped unexpectedly.');
