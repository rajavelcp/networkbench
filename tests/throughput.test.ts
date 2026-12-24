import { describe, expect, it } from 'vitest';
import { formatBytes, formatRate, throughput } from '../src/lib/throughput';

const path = { link: 1e9, rtt: 0.1, window: 65535, mss: 1460, loss: 0 };

describe('throughput', () => {
	it('is held by the window on a long path', () => {
		const t = throughput(path)!;
		// 65,535 bytes every 100 ms.
		expect(t.single).toBeCloseTo(5_242_800);
		expect(t.limiter).toBe('the TCP window');
		expect(t.bdp).toBe(12_500_000);
		expect(t.lossLimit).toBe(Infinity);
		expect(t.streams).toBe(191);
	});

	it('is held by loss, by the Mathis formula', () => {
		const t = throughput({ ...path, window: 16 * 2 ** 20, loss: 0.0001 })!;
		// 1460 bytes / 100 ms, times 1.22 / 0.01.
		expect(t.single).toBeCloseTo(14_249_600);
		expect(t.limiter).toBe('packet loss');
	});

	it('fills the link when nothing else holds it, in one stream', () => {
		expect(throughput({ ...path, window: 16 * 2 ** 20 })).toMatchObject({ single: 1e9, limiter: 'the link', streams: 1 });
	});

	it('says nothing without a value it needs', () => {
		for (const missing of ['link', 'rtt', 'window', 'mss']) expect(throughput({ ...path, [missing]: 0 }), missing).toBeNull();
	});

	it('writes rates in decimal units and sizes in binary ones', () => {
		expect([999, 1500, 12.5e6, 1e9].map(formatRate)).toEqual(['999 bps', '1.5 Kbps', '12.5 Mbps', '1 Gbps']);
		expect([512, 1536, 12_500_000].map(formatBytes)).toEqual(['512 bytes', '1.5 KiB', '11.92 MiB']);
	});
});
