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
	it('reads query parameters', () => {
		expect(parse('#/goals/new?goal=g1')).toEqual({ name: 'goals.new', params: { goal: 'g1' } });
	});
	it('falls back to today', () => {
		expect(parse('')).toEqual({ name: 'today', params: {} });
		expect(parse('#/nope')).toEqual({ name: 'today', params: {} });
		expect(parse('#/goals/abc/nope')).toEqual({ name: 'today', params: {} });
	});

	it('reads a trial and the trials tab', () => {
		expect(parse('#/goals/g1/trials')).toEqual({ name: 'goal.trials', params: { id: 'g1' } });
		expect(parse('#/goals/g1/trials/m2')).toEqual({
			name: 'trial',
			params: { id: 'g1', mid: 'm2' },
		});
	});
});
