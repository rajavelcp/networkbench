// Runs the config remediation in its Web Worker (remediate.worker.ts), newest request first.
import { LatestWorker } from '../worker-client';
import type { RemediationRequest, RemediationResult } from './remediate-job';

const worker = () => new Worker(new URL('./remediate.worker.ts', import.meta.url), { type: 'module', name: 'config-remediation' });

export const remediator = () => new LatestWorker<RemediationRequest, RemediationResult>(worker, 8000, 'The comparison stopped unexpectedly.');
