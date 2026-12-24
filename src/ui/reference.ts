// The closed reference under a tool: a link to a part of it (#findings) opens it first.
export function openReference(id: string) {
	const target = document.getElementById(id);
	const fold = target?.closest('details');
	if (!target || !fold) return;
	fold.open = true;
	target.scrollIntoView();
}

// The part the address names, as links from other pages do.
export function openLinkedReference() {
	if (location.hash) openReference(location.hash.slice(1));
}
