// Keeps the visitor's own text when Clear, an example or a file replaces it, and gives it back:
// "Undo clear", or "Back to your text". Kept in the page's memory only, until the next edit.
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

interface Options {
	// Every field that is replaced together with the text.
	fields: Field[];
	clear: HTMLButtonElement;
	undo: HTMLButtonElement;
	// Whether the fields hold the visitor's own text, not nothing and not an example.
	own: () => boolean;
	// After the text was put back.
	restored: () => void;
}

export function keepText({ fields, clear, undo, own, restored }: Options) {
	let kept: string[] | null = null;
	const show = (label: string) => {
		undo.hidden = kept === null;
		undo.textContent = label;
		// The two share a place while there is nothing left to clear.
		clear.hidden = kept !== null && label === CLEARED;
	};
	undo.addEventListener('click', () => {
		if (!kept) return;
		fields.forEach((field, i) => (field.value = kept![i]));
		kept = null;
		show('');
		restored();
		fields[0].focus();
	});
	return {
		// Call before the fields are replaced. An example over an example keeps the text from before.
		save(label = REPLACED) {
			if (own()) kept = fields.map((field) => field.value);
			if (kept) show(label);
		},
		// The visitor went on with another text.
		edited() {
			if (!kept) return;
			kept = null;
			show('');
		},
	};
}

export const CLEARED = 'Undo clear';
export const REPLACED = 'Back to your text';
