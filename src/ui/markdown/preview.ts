// The preview of the Markdown table editor: the tree of render.ts as elements, made one by one, so that
// nothing in the text can become HTML of its own.
import { make, outsideLink } from '../../lib/dom';
import type { Rendered, View } from '../../lib/markdown/render';

const TAGS = new Set('a blockquote br code dd del div dl dt em h1 h2 h3 h4 h5 h6 hr li ol p pre strong table tbody td th thead tr ul'.split(' '));

// &nbsp; and the like. The text is one character reference, which cannot hold a tag.
const decode = (reference: string) => new DOMParser().parseFromString(reference, 'text/html').documentElement.textContent ?? reference;

// `top` is the level of the text's highest heading, which goes right below the page's "Preview".
function node(view: View | string, top: number): Node {
	if (typeof view === 'string') return document.createTextNode(view);
	const { tag, attrs, children } = view;
	if (tag === '#entity') return document.createTextNode(decode(String(children[0])));
	if (tag === '#html') return make('span', 'html', String(children[0]));
	// An image is not loaded: that would tell its server that this text was read.
	if (tag === 'img') return make('span', 'image', `Image: ${attrs.alt || attrs.src}`);
	const inside = children.map((child) => node(child, top));
	// An address without a server points into NetBox, not into this site.
	if (tag === 'a') return /^[a-z][a-z0-9+.-]*:/i.test(attrs.href ?? '') ? outsideLink(fragment(inside), attrs.href) : make('span', 'link', ...inside);
	if (!TAGS.has(tag)) return fragment(inside);
	const el = document.createElement(/^h[1-6]$/.test(tag) ? 'p' : tag);
	if (el.tagName === 'P' && tag !== 'p') {
		// A heading of the text, not of this page: a screen reader hears it below the page's own.
		el.className = `heading ${tag}`;
		el.setAttribute('role', 'heading');
		el.setAttribute('aria-level', String(3 + Number(tag[1]) - top));
	}
	if (attrs.align) el.className = attrs.align;
	el.append(...inside);
	return el;
}

function fragment(nodes: Node[]) {
	const all = document.createDocumentFragment();
	all.append(...nodes);
	return all;
}

const levels = (view: View | string): number[] => (typeof view === 'string' ? [] : [...(/^h[1-6]$/.test(view.tag) ? [Number(view.tag[1])] : []), ...view.children.flatMap(levels)]);

export const previewNodes = ({ blocks }: Rendered): Node[] => {
	const top = Math.min(6, ...blocks.flatMap(levels));
	return blocks.map((block) => node(block, top));
};
