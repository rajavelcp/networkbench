// Building SVG in the page, for the tools that draw.

const NS = 'http://www.w3.org/2000/svg';

export function svg<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number> = {}, ...content: (string | Node)[]): SVGElementTagNameMap[K] {
	const el = document.createElementNS(NS, tag);
	for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, String(value));
	el.append(...content);
	return el;
}

// A drawn 16px line icon, in the colour of the text around it; the page sets its size and stroke.
export const lineIcon = (path: string) => svg('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' }, svg('path', { d: path }));
