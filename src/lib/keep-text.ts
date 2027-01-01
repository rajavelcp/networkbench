// Keeps the visitor's own text when Clear, an example or a file replaces it, and gives it back:
// "Undo clear", or "Back to your text". Kept in the page's memory only, until the next edit. And since
// nothing a visitor pastes is stored, the browser asks before a reload or a link takes a long one away.
interface Field {
	value: string;
	focus: () => void;
}

// Shorter text is quicker to type again than a question is to answer.
export const worthAsking = (texts: string[]) => texts.some((text) => text.length > 200 || text.trim().split('\n').length > 2);

const ask = (event: BeforeUnloadEvent) => event.preventDefault();

// Call what it returns after each change. It listens only while there is something to lose, as a page
// that listens is slower to go back to.
export const leaveGuard = (mine: () => boolean, texts: () => string[]) => () => {
	if (mine() && worthAsking(texts())) addEventListener('beforeunload', ask);
	else removeEventListener('beforeunload', ask);
};

interface Options {
	// Every field that is replaced together with the text.
	fields: Field[];
	clear: HTMLButtonElement;
	undo: HTMLButtonElement;
	// Whether the fields hold the visitor's own text, not nothing and not an example.
	own: () => boolean;
	// After the text was put back.
	restored: () => void;
	// Whether leaving the page would lose the text; left out, it does. A page that keeps the text in its
	// address, or asks by itself, says no.
	lost?: () => boolean;
}

export function keepText({ fields, clear, undo, own, restored, lost = () => true }: Options) {
	let kept: string[] | null = null;
	const guard = leaveGuard(
		() => own() && lost(),
		() => fields.map((field) => field.value),
	);
	// Once the caller has put the new text in.
	const afterwards = () => queueMicrotask(guard);
	const show = (label: string) => {
		undo.hidden = kept === null;
		undo.textContent = label;
		// The two share a place while there is nothing left to clear.
		clear.hidden = kept !== null && label === CLEARED;
	};
	undo.addEventListener('click', () => {
		if (!kept) return;
		// Let go of first: an editor reports the text put back in it as a change.
		const texts = kept;
		kept = null;
		fields.forEach((field, i) => (field.value = texts[i]));
		show('');
		restored();
		guard();
		fields[0].focus();
	});
	return {
		// Call before the fields are replaced. An example over an example keeps the text from before.
		save(label = REPLACED) {
			if (own()) kept = fields.map((field) => field.value);
			if (kept) show(label);
			afterwards();
		},
		// The visitor went on with another text.
		edited() {
			afterwards();
			if (!kept) return;
			kept = null;
			show('');
		},
		// The page put a text in by itself, such as one handed over by another tool, or what `lost` says changed.
		guard,
	};
}

export const CLEARED = 'Undo clear';
export const REPLACED = 'Back to your text';
