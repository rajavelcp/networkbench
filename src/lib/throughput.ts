// What one TCP stream can carry over a path, for the throughput calculator. Tests:
// tests/throughput.test.ts.

export interface Path {
	// Bits per second.
	link: number;
	// Seconds.
	rtt: number;
	// Bytes.
	window: number;
	mss: number;
	// The share of packets lost, 0 to 1.
	loss: number;
}

export interface Throughput {
	// The window in bytes that fills the link.
	bdp: number;
	// Bits per second each limit allows; the loss limit is Infinity with no loss.
	windowLimit: number;
	lossLimit: number;
	single: number;
	limiter: 'the link' | 'the TCP window' | 'packet loss';
	// Streams like this one that together fill the link.
	streams: number;
}

// Null when a value that everything depends on is missing or zero.
export function throughput({ link, rtt, window, mss, loss }: Path): Throughput | null {
	if (!link || !rtt || !window || !mss) return null;
	const windowLimit = (window * 8) / rtt;
	// Mathis et al.: a TCP stream with loss p tops out around (MSS / RTT) × 1.22 / √p.
	const lossLimit = loss > 0 ? ((mss * 8) / rtt) * (1.22 / Math.sqrt(loss)) : Infinity;
	const single = Math.min(link, windowLimit, lossLimit);
	return {
		bdp: (link * rtt) / 8,
		windowLimit,
		lossLimit,
		single,
		limiter: single === link ? 'the link' : single === windowLimit ? 'the TCP window' : 'packet loss',
		streams: single < link ? Math.ceil(link / single) : 1,
	};
}

export function formatRate(bps: number): string {
	const [unit, size] = bps >= 1e9 ? ['Gbps', 1e9] : bps >= 1e6 ? ['Mbps', 1e6] : bps >= 1e3 ? ['Kbps', 1e3] : ['bps', 1];
	return `${(bps / size).toLocaleString('en', { maximumFractionDigits: bps / size < 10 ? 2 : 1 })} ${unit}`;
}

export function formatBytes(n: number): string {
	const [unit, size] = n >= 2 ** 30 ? ['GiB', 2 ** 30] : n >= 2 ** 20 ? ['MiB', 2 ** 20] : n >= 1024 ? ['KiB', 1024] : ['bytes', 1];
	return `${(n / size).toLocaleString('en', { maximumFractionDigits: 2 })} ${unit}`;
}
