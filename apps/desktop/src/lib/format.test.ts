import { describe, expect, it } from 'vitest';
import { ago } from './format.ts';

describe('ago', () => {
	const now = new Date('2026-12-07T10:00:00Z');
	it('reads like a person', () => {
		expect(ago('2026-12-07T09:59:30Z', now)).toBe('just now');
		expect(ago('2026-12-07T09:58:00Z', now)).toBe('2 min ago');
		expect(ago('2026-12-07T07:00:00Z', now)).toBe('3 h ago');
		expect(ago('2026-12-06T09:00:00Z', now)).toBe('1 day ago');
		expect(ago('2026-12-04T09:00:00Z', now)).toBe('3 days ago');
	});
});
