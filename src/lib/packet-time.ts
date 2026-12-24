// When packets were captured, and how long between them, for the packet decoder.

// When a packet was captured: nanoseconds since 1970 in UTC, and how many digits of a second
// the capture gave (6 for microseconds, 9 for nanoseconds), so it is never shown finer than it is.
export interface Time {
	ns: bigint;
	digits: number;
}

// "2026-12-09 05:04:27.123456 UTC", to the digits the capture gave.
export function formatTime(time: Time): string {
	const seconds = time.ns / 1_000_000_000n;
	const date = new Date(Number(seconds) * 1000).toISOString().slice(0, 19).replace('T', ' ');
	const fraction = (time.ns % 1_000_000_000n).toString().padStart(9, '0').slice(0, time.digits);
	return `${date}${fraction ? `.${fraction}` : ''} UTC`;
}

// Seconds from one time to another, to the digits the capture gave: "12.345678".
export function formatSince(ns: bigint, digits: number): string {
	const sign = ns < 0n ? '-' : '';
	const abs = ns < 0n ? -ns : ns;
	const fraction = (abs % 1_000_000_000n).toString().padStart(9, '0').slice(0, digits);
	return `${sign}${abs / 1_000_000_000n}${fraction ? `.${fraction}` : ''}`;
}

// How long between two packets, in words for a row: "0.123 ms", "12.3 ms", "1.250 s". Never
// finer than the capture gave, and at most three decimals.
export function formatGap(ns: bigint, digits: number): string {
	const sign = ns < 0n ? '-' : '';
	const abs = Number(ns < 0n ? -ns : ns);
	if (abs < 1e9) return `${sign}${(abs / 1e6).toFixed(Math.min(3, Math.max(0, digits - 3)))} ms`;
	return `${sign}${(abs / 1e9).toFixed(Math.min(3, digits))} s`;
}
