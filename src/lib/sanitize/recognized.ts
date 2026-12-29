// Apart from sanitize.ts, so the page does not load the list of command words its worker has.
import type { Sanitized } from './sanitize';

// Nothing in it reads as a Cisco command: no secret, name or address was found, and every line holds a
// word the tool does not know. The page then says so rather than count what it did.
export const unrecognized = ({ counts, lines }: Sanitized) => {
	const written = lines.filter(({ pieces }) => pieces.some(([text]) => text.trim()));
	return !counts.secrets && !counts.names && !counts.addresses && written.length > 0 && written.every(({ pieces }) => pieces.some(([, change]) => change === 'word'));
};
