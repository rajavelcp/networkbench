// Keeps IOS-XE and NX-OS whole at a line's end (`.nobr` in global.css).
const NAMES = /\b(IOS-XE|NX-OS)\b/g;

export const splitNames = (text: string) => text.split(NAMES).map((part, i) => ({ part, name: i % 2 === 1 }));

// The same for a sentence that is HTML already. The names never stand in an address or attribute.
export const keepNames = (html: string) => html.replace(NAMES, '<span class="nobr">$1</span>');
