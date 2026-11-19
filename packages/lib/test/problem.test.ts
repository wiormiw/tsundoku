import { describe, expect, test } from 'bun:test';
import { Forbidden, UnexpectedError } from '@tsundoku/lib/errors';
import { toProblem } from '@tsundoku/lib/problem';

describe('problem', () => {
	test('a kind decides the status, and the code is on the body', () => {
		const { status, body } = toProblem(new Forbidden('Taken.'), 't1');
		expect(status).toBe(403);
		expect(body).toMatchObject({ code: 'common.auth.forbidden', detail: 'Taken.', traceId: 't1' });
	});

	test('an internal error never shows its message', () => {
		const { status, body } = toProblem(new UnexpectedError('password=hunter2'), 't1');
		expect(status).toBe(500);
		expect(body.detail).not.toContain('hunter2');
	});
});
