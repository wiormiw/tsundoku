import { describe, expect, it } from 'vitest';
import { parse } from './router.svelte.ts';

describe('parse', () => {
	it('reads a goal tab with its id', () => {
		expect(parse('#/goals/abc/plan')).toEqual({ name: 'goal.plan', params: { id: 'abc' } });
	});
	it('reads the fixed routes', () => {
		expect(parse('#/goals')).toEqual({ name: 'goals', params: {} });
		expect(parse('#/goals/new')).toEqual({ name: 'goals.new', params: {} });
		expect(parse('#/settings')).toEqual({ name: 'settings', params: {} });
		expect(parse('#/goals/abc/retro')).toEqual({ name: 'goal.retro', params: { id: 'abc' } });
	});
	it('falls back to today', () => {
		expect(parse('')).toEqual({ name: 'today', params: {} });
		expect(parse('#/nope')).toEqual({ name: 'today', params: {} });
		expect(parse('#/goals/abc/nope')).toEqual({ name: 'today', params: {} });
	});
});
