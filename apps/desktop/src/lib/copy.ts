// The coach's lines (one table with the notifications in Rust: copy.json).
import type { CoachVoice } from './bindings.ts';
import copy from './copy.json';

export type CopyKey = keyof typeof copy;

/** The line for `key` in `voice`, placeholders filled; a missing value leaves nothing behind. */
export function say(
	key: CopyKey,
	voice: CoachVoice,
	vars: Record<string, string | number> = {},
): string {
	return copy[key][voice]
		.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? ''))
		.replace(/\s{2,}/g, ' ')
		.trim();
}
