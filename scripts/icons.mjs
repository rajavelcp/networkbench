// Renders the site's icons from public/favicon.svg: `npm run icons`, after changing that file.
//
// - favicon.ico: 16, 32 and 48px. The 16px image is drawn here pixel by pixel (SMALL below), as
//   the outlines scaled to 16px blur into grey: each stem is one whole pixel and the counters
//   stay open. Keep it the same drawing as the SVG when that changes.
// - favicon-192.png: the SVG as it is, with its rounded corners.
// - apple-touch-icon.png: 180px with square corners and no transparency, as iOS fills
//   transparent pixels with black and rounds the corners itself.

import { Resvg } from '@resvg/resvg-js';
import { readFile, writeFile } from 'node:fs/promises';

const pub = (name) => new URL(`../public/${name}`, import.meta.url);
const svg = await readFile(pub('favicon.svg'), 'utf8');
const color = (name) => svg.match(new RegExp(`<${name}[^>]*fill="(#[0-9a-f]{6})"`))[1];
const [tile, ink] = [color('rect'), color('path')];
const block = svg.match(/<rect x=[^>]*fill="(#[0-9a-f]{6})"/)[1];

// The 16px icon, one character per pixel: n and b in the letters' colour (# whole, + half
// covered, for the round shoulders), = the block. Rows 5 to 10 hold the letters, the baseline
// under row 10; the block runs a row above b's ascender and a row below the baseline, as in
// the SVG. The tile's corners are left to the rounded rectangle.
const SMALL = [
	'................',
	'................',
	'................',
	'................',
	'...........====.',
	'......#....====.',
	'......#....====.',
	'.###+.###+.====.',
	'.#..#.#..#.====.',
	'.#..#.#..#.====.',
	'.#..#.###+.====.',
	'...........====.',
	'................',
	'................',
	'................',
	'................',
];
const pixels = SMALL.flatMap((row, y) =>
	[...row].map((c, x) => {
		if (c === '#') return `<rect x="${x}" y="${y}" width="1" height="1" fill="${ink}"/>`;
		if (c === '+') return `<rect x="${x}" y="${y}" width="1" height="1" fill="${ink}" opacity="0.5"/>`;
		if (c === '=') return `<rect x="${x}" y="${y}" width="1" height="1" fill="${block}"/>`;
		return '';
	}),
).join('');
const small = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" shape-rendering="crispEdges"><rect width="16" height="16" rx="3.5" fill="${tile}" shape-rendering="geometricPrecision"/>${pixels}</svg>`;

const png = (source, size) => Buffer.from(new Resvg(source, { fitTo: { mode: 'width', value: size } }).render().asPng());

// An ICO file of PNG images (Windows Vista and every current browser read these).
function ico(images) {
	const header = Buffer.alloc(6 + 16 * images.length);
	header.writeUInt16LE(1, 2);
	header.writeUInt16LE(images.length, 4);
	let offset = header.length;
	images.forEach(({ size, data }, i) => {
		const entry = 6 + 16 * i;
		header.writeUInt8(size % 256, entry);
		header.writeUInt8(size % 256, entry + 1);
		header.writeUInt16LE(1, entry + 4);
		header.writeUInt16LE(32, entry + 6);
		header.writeUInt32LE(data.length, entry + 8);
		header.writeUInt32LE(offset, entry + 12);
		offset += data.length;
	});
	return Buffer.concat([header, ...images.map((image) => image.data)]);
}

await writeFile(pub('favicon.ico'), ico([16, 32, 48].map((size) => ({ size, data: size === 16 ? png(small, 16) : png(svg, size) }))));
await writeFile(pub('favicon-192.png'), png(svg, 192));
await writeFile(pub('apple-touch-icon.png'), png(svg.replace(/ rx="[\d.]+"/, ''), 180));
console.log('Wrote favicon.ico, favicon-192.png and apple-touch-icon.png');
