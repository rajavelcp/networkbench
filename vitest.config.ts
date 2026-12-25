import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		// Only stops a test that hangs; it says nothing about speed. The random cross-checks take
		// seconds, and GitHub's machines can take twice as long from one run to the next, so Vitest's
		// 5 seconds failed tests that had found nothing wrong. A test of speed sets its own limit and
		// checks the time itself.
		testTimeout: 60_000,
	},
});
