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

/** What `start` remembers about a native sign-in until the browser comes back from Google. */
export interface NativeFlow {
	codeChallenge: string;
	redirectUri: string;
	clientState: string;
}

/** What a one-time code stands for: the session to hand over, if the verifier matches. */
export interface NativeGrant {
	sessionToken: string;
	codeChallenge: string;
	userId: string;
}

/** Flows and codes live briefly and are read once: a take removes what it returns, atomically. */
export interface AuthCodeStore {
	putFlow(id: string, flow: NativeFlow, ttlS: number, signal: AbortSignal): Promise<void>;
	takeFlow(id: string, signal: AbortSignal): Promise<NativeFlow | undefined>;
	putCode(code: string, grant: NativeGrant, ttlS: number, signal: AbortSignal): Promise<void>;
	takeCode(code: string, signal: AbortSignal): Promise<NativeGrant | undefined>;
}
