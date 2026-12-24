// Runs the config sanitizer in its Web Worker (sanitize.worker.ts), newest request first.
import { LatestWorker } from '../worker-client';
import type { SanitizeRequest, SanitizeResult } from './sanitize';

const worker = () => new Worker(new URL('./sanitize.worker.ts', import.meta.url), { type: 'module', name: 'config-sanitizer' });

export const sanitizeRunner = () => new LatestWorker<SanitizeRequest, SanitizeResult>(worker, 10_000, 'The sanitizer stopped unexpectedly.');
