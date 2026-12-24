// Requests to outside services, and what a failed one tells the visitor. The page can only see
// how a request failed, not why, so the message says what is known: no answer in time, no
// connection at all (the service is down, the visitor is offline or an extension blocked it),
// or an error from the service itself, which is the only case that shows the service is at fault.

export type FailureKind = 'timeout' | 'unreachable' | 'http' | 'unreadable';

export class ServiceError extends Error {
	constructor(
		readonly service: string,
		readonly kind: FailureKind,
		readonly status?: number,
		options?: ErrorOptions,
	) {
		super(kind === 'http' ? `${service}: HTTP ${status}` : `${service}: ${kind}`, options);
		this.name = 'ServiceError';
	}
}

const timedOut = (error: unknown) => error instanceof DOMException && error.name === 'TimeoutError';

// The timeout covers reading the answer too, so a stalled body is a timeout, not a hang.
async function load<T>(service: string, url: string, timeout: number, init: RequestInit, read: (r: Response) => Promise<T>): Promise<T> {
	let response: Response;
	try {
		response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout) });
	} catch (error) {
		throw new ServiceError(service, timedOut(error) ? 'timeout' : 'unreachable', undefined, { cause: error });
	}
	if (!response.ok) throw new ServiceError(service, 'http', response.status);
	try {
		return await read(response);
	} catch (error) {
		throw new ServiceError(service, timedOut(error) ? 'timeout' : 'unreadable', undefined, { cause: error });
	}
}

export const fetchJson = <T = any>(service: string, url: string, timeout: number, init: RequestInit = {}) =>
	load<T>(service, url, timeout, init, (r) => r.json());

export const fetchText = (service: string, url: string, timeout: number, init: RequestInit = {}) =>
	load(service, url, timeout, init, (r) => r.text());

// One or two sentences on why a request failed, for a note under the results.
export function describeFailure(error: unknown): string {
	if (!(error instanceof ServiceError)) return 'Something went wrong. The browser console has the details.';
	const { service, status } = error;
	switch (error.kind) {
		case 'timeout':
			return `${service} did not answer in time. It is usually quick again after a moment.`;
		case 'unreachable':
			return `${service} could not be reached. It may be down, or a browser extension may be blocking it.`;
		case 'unreadable':
			return `${service} sent an answer that could not be read.`;
		case 'http':
			if (status === 429) return `${service} is limiting requests right now (HTTP 429).`;
			if (status! >= 500) return `${service} answered with an error (HTTP ${status}), so it is having problems of its own.`;
			return `${service} turned the request down (HTTP ${status}).`;
	}
}
