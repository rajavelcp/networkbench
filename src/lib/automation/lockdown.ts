// Takes network and storage access away from the render worker before any template runs.
// render.ts already blocks the known way out of a template (.constructor), so this is the second
// line of defence: if a template still found a way to run its own code, it could not send the
// variables anywhere. Dynamic import() cannot be removed from JavaScript, so the worker file is
// also served with a Content-Security-Policy that blocks loading anything (public/_headers).

const REMOVE = [
	'fetch',
	'XMLHttpRequest',
	'WebSocket',
	'WebTransport',
	'EventSource',
	'importScripts',
	'indexedDB',
	'caches',
	'BroadcastChannel',
	'Worker',
	'SharedWorker',
	'RTCPeerConnection',
];

export function lockdown(scope: object = globalThis) {
	for (const name of REMOVE) {
		// These live on the global object's prototypes, so delete them everywhere along the chain,
		// then pin an undefined value on the global object itself.
		for (let o: object | null = scope; o; o = Object.getPrototypeOf(o)) {
			try {
				if (Object.hasOwn(o, name)) delete (o as Record<string, unknown>)[name];
			} catch {}
		}
		try {
			Object.defineProperty(scope, name, { value: undefined, writable: false, configurable: false });
		} catch {}
	}
}
