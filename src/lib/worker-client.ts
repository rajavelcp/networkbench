// Runs jobs in a Web Worker for a tool page. One job runs at a time; while it runs, only the
// newest request waits, so typing never builds a queue. A job that takes longer than the time
// limit is stopped by ending the worker, and a fresh one is started for the next request.
// Used by the automation playground's renderer and the config tools' workers; `serve` is the
// worker's side of the same messages.

import { CHOOSE_PLATFORM } from './vendor';

export type Outcome<Result> =
	| { status: 'done'; result: Result; ms: number }
	// Replaced by a newer request before it started.
	| { status: 'superseded' }
	| { status: 'timeout'; ms: number }
	| { status: 'failed'; message: string };

// What the page sends to the worker, and what it answers.
export interface WorkerMessage<Request> {
	id: number;
	request: Request;
}
export interface WorkerReply<Result> {
	id: number;
	result: Result;
}

// In the worker: answers each message with what `handle` returns, or, when it throws, with what
// `failed` makes of the error's message.
export function serve<Request, Result>(handle: (request: Request) => Result, failed: (message: string) => Result) {
	self.addEventListener('message', (event: MessageEvent<WorkerMessage<Request>>) => {
		const { id, request } = event.data;
		let result: Result;
		try {
			result = handle(request);
		} catch (error) {
			result = failed(error instanceof Error ? error.message : String(error));
		}
		self.postMessage({ id, result } satisfies WorkerReply<Result>);
	});
}

// The error result of the config tools' jobs, for `serve`.
export const errorResult = (message: string) => ({ kind: 'error' as const, message });

// On the page: the result of the kind it waits for, or what to tell the visitor instead. Nothing
// (undefined) when a newer request replaced this one; otherwise a message for a timeout, a
// worker that stopped, an error result, a paste of another platform (src/lib/vendor.ts), or a
// result of another kind.
export function resultOf<Result extends { kind: string }, Kind extends Result['kind']>(
	outcome: Outcome<Result>,
	kind: Kind,
	words: { timeout: string; failed: string },
): Extract<Result, { kind: Kind }> | string | undefined {
	switch (outcome.status) {
		case 'superseded':
			return undefined;
		case 'timeout':
			return words.timeout;
		case 'failed':
			return outcome.message;
		case 'done': {
			const { result } = outcome;
			if (result.kind === kind) return result as Extract<Result, { kind: Kind }>;
			if (result.kind === 'refused' && 'message' in result) return `${result.message} ${CHOOSE_PLATFORM}`;
			return result.kind === 'error' && 'message' in result ? String(result.message) : words.failed;
		}
	}
}

interface Job<Request, Result> {
	request: Request;
	resolve: (outcome: Outcome<Result>) => void;
}

export class LatestWorker<Request, Result> {
	private worker: Worker | null = null;
	private running: (Job<Request, Result> & { id: number; started: number; timer: ReturnType<typeof setTimeout> }) | null = null;
	private waiting: Job<Request, Result> | null = null;
	private nextId = 1;

	constructor(
		private makeWorker: () => Worker,
		private timeoutMs: number,
		private crashMessage = 'The worker stopped unexpectedly.',
	) {}

	run(request: Request): Promise<Outcome<Result>> {
		return new Promise((resolve) => {
			this.waiting?.resolve({ status: 'superseded' });
			this.waiting = { request, resolve };
			this.next();
		});
	}

	// Ends the worker, for when the page no longer needs it.
	dispose() {
		this.stop();
		this.waiting?.resolve({ status: 'superseded' });
		this.waiting = null;
	}

	private next() {
		if (this.running || !this.waiting) return;
		const job = this.waiting;
		this.waiting = null;
		const id = this.nextId++;
		const started = performance.now();

		let worker: Worker;
		try {
			worker = this.ensureWorker();
		} catch (error) {
			job.resolve({ status: 'failed', message: error instanceof Error ? error.message : String(error) });
			return;
		}
		const timer = setTimeout(() => this.finish(id, { status: 'timeout', ms: this.timeoutMs }, true), this.timeoutMs);
		this.running = { ...job, id, started, timer };
		worker.postMessage({ id, request: job.request } satisfies WorkerMessage<Request>);
	}

	private ensureWorker() {
		if (this.worker) return this.worker;
		const worker = this.makeWorker();
		worker.addEventListener('message', (event: MessageEvent<WorkerReply<Result>>) => {
			const ms = this.running ? performance.now() - this.running.started : 0;
			this.finish(event.data.id, { status: 'done', result: event.data.result, ms }, false);
		});
		worker.addEventListener('error', (event) => {
			event.preventDefault();
			if (this.running) this.finish(this.running.id, { status: 'failed', message: event.message || this.crashMessage }, true);
		});
		this.worker = worker;
		return worker;
	}

	private finish(id: number, outcome: Outcome<Result>, restart: boolean) {
		if (!this.running || this.running.id !== id) return;
		clearTimeout(this.running.timer);
		const { resolve } = this.running;
		this.running = null;
		if (restart) this.stop();
		resolve(outcome);
		this.next();
	}

	private stop() {
		this.worker?.terminate();
		this.worker = null;
		if (this.running) {
			clearTimeout(this.running.timer);
			this.running = null;
		}
	}
}
