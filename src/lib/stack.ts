// Where to put a column of notes beside the lines they are about: each as near the height it
// wants as the notes around it allow, in order, never overlapping and never above the column's
// top. Used by the home page to set the ACL analyzer's sentences beside their lines.
//
// Notes that would overlap form a block, stacked with `gap` between them; a block sits where its
// notes want it on average, so the first may rise above its line while the last falls below
// its own, rather than every note pushed down from the first. Blocks that then overlap join.
// Returns each note's top, and the drift: how far the furthest note is from where it wants to be.
export function stack(want: number[], heights: number[], gap: number, min = 0): { tops: number[]; drift: number } {
	type Block = { first: number; count: number; top: number; height: number };
	const settle = (block: Block) => {
		let offset = 0;
		let sum = 0;
		for (let i = block.first; i < block.first + block.count; i++) {
			sum += want[i] - offset;
			offset += heights[i] + gap;
		}
		block.height = offset - gap;
		block.top = Math.max(min, sum / block.count);
	};
	const blocks: Block[] = [];
	for (let i = 0; i < want.length; i++) {
		const block = { first: i, count: 1, top: 0, height: 0 };
		settle(block);
		blocks.push(block);
		while (blocks.length > 1) {
			const before = blocks[blocks.length - 2];
			const after = blocks[blocks.length - 1];
			if (before.top + before.height + gap <= after.top) break;
			before.count += after.count;
			blocks.pop();
			settle(before);
		}
	}
	const tops: number[] = [];
	for (const block of blocks) {
		let top = block.top;
		for (let i = block.first; i < block.first + block.count; i++) {
			tops.push(top);
			top += heights[i] + gap;
		}
	}
	const drift = Math.max(0, ...tops.map((top, i) => Math.abs(top - want[i])));
	return { tops, drift };
}
