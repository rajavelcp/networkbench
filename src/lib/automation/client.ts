// Runs the playground's renders in its Web Worker (render.worker.ts), with the newest request
// winning and a two-second limit; see src/lib/worker-client.ts. A render over the limit (a loop
// over range(100000000), say) is stopped and the worker restarted.
import { LatestWorker, type Outcome as WorkerOutcome } from '../worker-client';
import type { RenderRequest, RenderResult } from './render';

export type Outcome = WorkerOutcome<RenderResult>;

const defaultWorker = () => new Worker(new URL('./render.worker.ts', import.meta.url), { type: 'module', name: 'playground-render' });

export class Renderer extends LatestWorker<RenderRequest, RenderResult> {
	constructor(timeoutMs = 2000, makeWorker: () => Worker = defaultWorker) {
		super(makeWorker, timeoutMs, 'The renderer stopped unexpectedly.');
	}

	render(request: RenderRequest) {
		return this.run(request);
	}
}
