// npm runs this before every `npm run build`. Cloudflare builds and publishes main whatever the
// GitHub Check workflow says, so its build of main runs the type check and the tests itself, and a
// failure stops it before anything is published. Other builds skip them: GitHub checks each push,
// and a preview is not the live site.
import { spawnSync } from 'node:child_process';

// Set by Cloudflare's build machine.
const { WORKERS_CI, WORKERS_CI_BRANCH } = process.env;

if (WORKERS_CI === '1' && WORKERS_CI_BRANCH === 'main') {
	for (const script of ['check', 'test']) {
		const { status } = spawnSync('npm', ['run', script], { stdio: 'inherit' });
		if (status !== 0) {
			console.error(`"npm run ${script}" failed, so this build stops and the live site stays as it is.`);
			process.exit(1);
		}
	}
}
