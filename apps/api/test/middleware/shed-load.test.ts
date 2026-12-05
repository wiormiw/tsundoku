import { expect, test } from 'bun:test';
import { ProblemView } from '@tsundoku/contracts';
import * as v from 'valibot';
import { priorityOf } from '#src/middleware/shed-load.ts';
import { testApp } from '../support/app.ts';

test('a refused request is a 503 problem with Retry-After; probes are never refused', async () => {
	const { app } = testApp({ shedder: { admit: () => undefined } });
	const refused = await app.request('/_debug/sleep?ms=1');
	expect(refused.status).toBe(503);
	expect(Number(refused.headers.get('retry-after'))).toBeWithin(1, 4);
	expect(v.parse(ProblemView, await refused.json()).requestId).not.toBe('');
	expect((await app.request('/healthz')).status).toBe(200);
});

test('a place is given back when the request ends, however it ends', async () => {
	let open = 0;
	const { app } = testApp({ shedder: { admit: () => (open++, () => void open--) } });
	await app.request('/_debug/sleep?ms=1');
	await app.request('/_debug/sleep?ms=nope');
	await app.request('/nowhere');
	expect(open).toBe(0);
});

test('facts, sync and sign-in are critical; drafts and retrospectives can wait', () => {
	expect(priorityOf('POST', '/facts')).toBe('critical');
	expect(priorityOf('GET', '/sync/pull')).toBe('critical');
	expect(priorityOf('POST', '/auth/sign-in/email')).toBe('critical');
	expect(priorityOf('GET', '/today')).toBe('normal');
	expect(priorityOf('GET', '/goals/x/draft')).toBe('normal');
	expect(priorityOf('POST', '/goals/x/draft')).toBe('low');
	expect(priorityOf('GET', '/goals/x/retrospective')).toBe('low');
});
