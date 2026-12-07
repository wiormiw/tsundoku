import { describe, expect, it } from 'vitest';
import copy from './copy.json';
import { say } from './copy.ts';

describe('say', () => {
	it('fills placeholders', () => {
		const line = say('pace.behind', 'calm', { days: 12, date: '14 May', planned: '21 March' });
		expect(line).toContain('12');
		expect(line).toContain('14 May');
		expect(line).toContain('21 March');
		expect(line).not.toContain('{');
	});

	it('leaves no brace behind when a value is missing', () => {
		expect(say('pace.young', 'firm')).not.toMatch(/[{}]/);
	});

	it('has every line in all three voices', () => {
		for (const [key, voices] of Object.entries(copy)) {
			expect(Object.keys(voices).sort(), key).toEqual(['calm', 'firm', 'strict']);
			for (const line of Object.values(voices)) {
				expect(line.trim(), key).not.toBe('');
				expect(line, key).not.toContain('!');
				expect(line.endsWith('.'), key).toBe(false);
			}
		}
	});

	it('never calls a trial or a hint a failure', () => {
		for (const [key, voices] of Object.entries(copy)) {
			if (!key.startsWith('trial.') && !key.startsWith('help.')) continue;
			for (const line of Object.values(voices)) expect(line, key).not.toMatch(/fail/i);
		}
		for (const key of [
			'trial.ready',
			'trial.notYet',
			'trial.passed',
			'trial.overTime',
			'trial.selfScored',
			'trial.gradingFailed',
			'help.prompt',
		])
			expect(Object.keys(copy), key).toContain(key);
	});
});
