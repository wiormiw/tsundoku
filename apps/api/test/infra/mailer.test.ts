import { expect, test } from 'bun:test';
import { captureLogger } from '@tsundoku/lib/testing';
import { createLogMailer, createResendMailer } from '#src/infra/mailer.ts';

test('the log mailer logs the whole message at info, once', async () => {
	const { logger, lines } = captureLogger();
	await createLogMailer(logger).send(
		{ to: 'a@example.test', subject: 'Verify', text: 'http://x/verify?token=t' },
		AbortSignal.timeout(1000),
	);
	expect(lines).toHaveLength(1);
	expect(lines[0]).toMatchObject({
		level: 30,
		to: 'a@example.test',
		subject: 'Verify',
		text: 'http://x/verify?token=t',
	});
});

test('the resend mailer sends once per key and throws when refused', async () => {
	const calls: RequestInit[] = [];
	let status = 200;
	const mailer = createResendMailer({
		apiKey: 'k',
		from: 'T <t@example.test>',
		fetch: async (_url, init) => {
			calls.push(init);
			return new Response('{}', { status });
		},
	});
	const message = { to: 'a@example.test', subject: 'S', text: 'T', idempotencyKey: 'r/1' };
	await mailer.send(message, new AbortController().signal);
	expect(new Headers(calls[0]!.headers).get('idempotency-key')).toBe('r/1');
	expect(JSON.parse(String(calls[0]!.body))).toEqual({
		from: 'T <t@example.test>',
		to: 'a@example.test',
		subject: 'S',
		text: 'T',
	});
	status = 422;
	expect(mailer.send(message, new AbortController().signal)).rejects.toThrow('422');
});
