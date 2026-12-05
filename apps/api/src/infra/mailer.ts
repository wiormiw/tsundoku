import type { Logger } from '@tsundoku/lib/log';
import type { Mailer, ResendOptions } from '#src/infra/types.ts';

// Written once so config validates against it.
export const MAIL_TRANSPORTS = ['log', 'resend'] as const;

/** Writes the message to the log instead of sending it: for a laptop, where the link is the point. */
export function createLogMailer(logger: Logger): Mailer {
	const log = logger.child({ component: 'mailer' });
	return {
		async send(message) {
			log.info({ to: message.to, subject: message.subject, text: message.text }, 'mail');
		},
	};
}

/** Sends through Resend. Throws when it refuses, so the caller's retry applies. */
export function createResendMailer({
	apiKey,
	from,
	fetch = globalThis.fetch,
}: ResendOptions): Mailer {
	return {
		async send({ to, subject, text, idempotencyKey }, signal) {
			const response = await fetch('https://api.resend.com/emails', {
				method: 'POST',
				headers: {
					authorization: `Bearer ${apiKey}`,
					'content-type': 'application/json',
					...(idempotencyKey && { 'idempotency-key': idempotencyKey }),
				},
				body: JSON.stringify({ from, to, subject, text }),
				signal,
			});
			if (!response.ok) throw new Error(`resend answered ${response.status}`);
		},
	};
}
