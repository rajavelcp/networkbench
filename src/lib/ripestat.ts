// RIPEstat's data API, for the tools that show routing data.

import { ServiceError, fetchJson } from './service';

export const ripestatUrl = (call: string, resource: string, extra = '') =>
	`https://stat.ripe.net/data/${call}/data.json?resource=${encodeURIComponent(resource)}${extra}&sourceapp=networkbench`;

// The data of one call. RIPEstat answers most calls in well under a second, but now and then
// takes half a minute on data it has not cached. It carries on and caches the answer, so a call
// that gives up is tried once more, which then usually comes back at once.
export async function ripestat<T = any>(call: string, resource: string, { extra = '', timeout = 12000, retry = true } = {}): Promise<T> {
	try {
		return (await fetchJson('RIPEstat', ripestatUrl(call, resource, extra), timeout)).data;
	} catch (error) {
		if (retry && error instanceof ServiceError && error.kind === 'timeout') return ripestat(call, resource, { extra, timeout, retry: false });
		throw error;
	}
}
