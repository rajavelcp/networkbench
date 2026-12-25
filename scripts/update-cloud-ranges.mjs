// Refreshes the *-ranges.txt lists in public/data, behind the cloud row of /tools/ip-whois. A GitHub workflow runs this daily (.github/workflows/update-cloud-ranges.yml);
// `npm run update:clouds` runs it by hand.
//
// AWS, Google and Oracle each publish one file at a fixed address, whenever their ranges change. Azure publishes a new file
// every week for each of its clouds (public, US Government and China), whose address is only on that
// cloud's download page. If one list fails, the others are still written and the script ends with an error, so the workflow's run fails and GitHub emails.

import { readFile, writeFile } from 'node:fs/promises';
import { fromAws, fromAzure, fromGoogle, fromOracle, parseList } from '../src/lib/cloud-ranges.ts';

const AWS = 'https://ip-ranges.amazonaws.com/ip-ranges.json';
const GOOGLE = 'https://www.gstatic.com/ipranges/cloud.json';
const ORACLE = 'https://docs.oracle.com/iaas/tools/public_ip_ranges.json';
const AZURE_PAGE = 'https://www.microsoft.com/en-us/download/details.aspx?id=';
const AZURE_FILE = /https:\/\/download\.microsoft\.com\/[^"'\\\s]*\/ServiceTags_([A-Za-z]+)_(\d{4})(\d{2})(\d{2})\.json/;

async function get(url) {
	const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
	if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
	return response;
}

async function aws() {
	return fromAws(await (await get(AWS)).json());
}

async function google() {
	return fromGoogle(await (await get(GOOGLE)).json());
}

async function oracle() {
	return fromOracle(await (await get(ORACLE)).json());
}

// The id of the cloud's download page, and the cloud as the file's name has it.
const azure = (id, cloud) => async () => {
	const link = (await (await get(AZURE_PAGE + id)).text()).match(AZURE_FILE);
	if (link?.[1] !== cloud) throw new Error(`${AZURE_PAGE}${id}: no link to a ServiceTags_${cloud} file`);
	const [url, , year, month, day] = link;
	return fromAzure(await (await get(url)).json(), `${year}-${month}-${day}`);
};

// Every provider publishes far more often than this. An older list means it now publishes elsewhere
// and left the old file up, which no failed download would show.
const STALE_DAYS = 90;

async function update(name, read, atLeast) {
	const out = new URL(`../public/data/${name}-ranges.txt`, import.meta.url);
	const text = await read();
	const { ranges, published } = parseList(text);
	if (ranges.size < atLeast) throw new Error(`Only ${ranges.size} ranges found; not overwriting the list.`);
	const previous = await readFile(out, 'utf8').catch(() => '');
	// A list that shrinks by half is more likely a broken file than a real change.
	if (previous && ranges.size < parseList(previous).ranges.size / 2) throw new Error(`Only ${ranges.size} ranges found, half of before; not overwriting the list.`);
	await writeFile(out, text);
	console.log(`${name}: ${ranges.size} ranges, published ${published}${previous === text ? ', unchanged' : ''}`);
	if (Date.now() - Date.parse(published) > STALE_DAYS * 86400000) throw new Error(`Published ${published}, more than ${STALE_DAYS} days ago; check whether the file has moved.`);
}

for (const [name, read, atLeast] of [
	['aws', aws, 5000],
	['azure', azure(56519, 'Public'), 5000],
	['azure-government', azure(57063, 'AzureGovernment'), 1000],
	['azure-china', azure(57062, 'China'), 1000],
	['google', google, 300],
	['oracle', oracle, 300],
]) {
	try {
		await update(name, read, atLeast);
	} catch (error) {
		console.error(`${name}: ${error.message}`, error.cause ?? '');
		process.exitCode = 1;
	}
}
