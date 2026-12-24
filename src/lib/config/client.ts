// Runs the config reference audit in its Web Worker (references.worker.ts), newest request first.
import { LatestWorker } from '../worker-client';
import type { AuditRequest, AuditResult } from './report';

const worker = () => new Worker(new URL('./references.worker.ts', import.meta.url), { type: 'module', name: 'config-references' });

export const auditor = () => new LatestWorker<AuditRequest, AuditResult>(worker, 8000, 'The audit stopped unexpectedly.');
