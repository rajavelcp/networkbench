// Runs something once its calls pause for `ms`, as typing in a box does. A page that acts at once
// instead (a sample loaded, say) cancels what is waiting.
export function debounce<Args extends unknown[]>(run: (...args: Args) => unknown, ms: number) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const later = (...args: Args) => {
		clearTimeout(timer);
		timer = setTimeout(run, ms, ...args);
	};
	later.cancel = () => clearTimeout(timer);
	return later;
}
