// The quick-log window's input: an amount typed with either decimal mark, and a filter over
// today's activities by their name or their goal's title.

/** A positive amount, or `null` for anything else (blank, negative, words, exponents). */
export function parseAmount(text: string): number | null {
	const t = text.trim().replace(',', '.');
	if (!/^\d+(\.\d+)?$/.test(t)) return null;
	const n = Number(t);
	return n > 0 ? n : null;
}

export function filterActivities<T extends { name: string; goalTitle: string }>(
	items: T[],
	query: string,
): T[] {
	const q = query.trim().toLowerCase();
	if (!q) return items;
	return items.filter(
		(i) => i.name.toLowerCase().includes(q) || i.goalTitle.toLowerCase().includes(q),
	);
}
