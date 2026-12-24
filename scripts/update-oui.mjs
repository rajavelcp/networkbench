// Refreshes public/data/oui.txt, the vendor list behind /tools/mac.
//
// The source is Wireshark's copy of the IEEE MA-L, MA-M and MA-S registries, which it rebuilds
// weekly; IEEE's own site blocks scripted downloads. A GitHub workflow runs this monthly
// (.github/workflows/update-oui.yml); `npm run update:oui` runs it by hand.
//
// Output starts with a "# Updated" line giving the day the blocks last changed (the MAC lookup
// page shows it), then one block per line: the block's hex digits (6, 7 or 9 of them for a /24, /28 or
// /36), a tab, and the vendor name.

import { mkdir, readFile, writeFile } from 'node:fs/promises';

const SOURCE = 'https://www.wireshark.org/download/automated/data/manuf';
const OUT = new URL('../public/data/oui.txt', import.meta.url);

const response = await fetch(SOURCE);
if (!response.ok) throw new Error(`${SOURCE}: HTTP ${response.status}`);
const text = await response.text();

const lines = [];
for (const line of text.split('\n')) {
	if (!line.trim() || line.startsWith('#')) continue;
	const [block, short, long] = line.split('\t').map((part) => part?.trim());
	const match = block.match(/^([0-9A-F:]+)(?:\/(\d+))?$/i);
	if (!match) continue;
	const bits = Number(match[2] ?? 24);
	if (![24, 28, 36].includes(bits)) continue;
	const hex = match[1].replace(/:/g, '').toUpperCase().slice(0, bits / 4);
	const name = (long || short || '').replace(/\s+/g, ' ').trim();
	if (name) lines.push(`${hex}\t${name}`);
}

if (lines.length < 30000) throw new Error(`Only ${lines.length} blocks found; not overwriting the list.`);
await mkdir(new URL('.', OUT), { recursive: true });
// The date marks the last change to the blocks, so an unchanged list is left as it is and the
// monthly workflow has nothing to commit.
const blocks = `${lines.sort().join('\n')}\n`;
const previous = await readFile(OUT, 'utf8').catch(() => '');
if (previous.replace(/^# .*\n/, '') === blocks) {
	console.log(`No change in ${lines.length} blocks; ${OUT.pathname} left as it is.`);
	process.exit(0);
}
const updated = new Date().toISOString().slice(0, 10);
await writeFile(OUT, `# Updated ${updated} from ${SOURCE}\n${blocks}`);
console.log(`Wrote ${lines.length} blocks to ${OUT.pathname}`);
