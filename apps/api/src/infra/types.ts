import type { createAuth } from '#src/infra/auth.ts';

export interface MailMessage {
	to: string;
	subject: string;
	text: string;
}

export interface Mailer {
	send(message: MailMessage, signal: AbortSignal): Promise<void>;
}

export type Auth = ReturnType<typeof createAuth>;
