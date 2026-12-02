import { asUser, lastSeqOf } from '@tsundoku/db';
import type { ServerEvent } from '@tsundoku/contracts';
import type { AppError } from '@tsundoku/lib/errors';
import { ok, type Result } from '@tsundoku/lib/result';
import type { GreetInput, RealtimeModuleDeps } from '#src/modules/realtime/realtime.types.ts';

/**
 * Answers `hello`: the user's last seq, and whether the client is behind it and should pull. This
 * is how a client catches up on events it missed while disconnected.
 */
export function greet(
	deps: RealtimeModuleDeps,
	input: GreetInput,
	signal: AbortSignal,
): Promise<Result<ServerEvent, AppError>> {
	const { userId } = input;
	return asUser(
		deps.database,
		{ userId, signal, operation: 'realtime.greet', logger: deps.logger },
		async (tx): Promise<Result<ServerEvent, AppError>> => {
			const lastSeq = await lastSeqOf(tx, userId);
			const pull = BigInt(lastSeq) > BigInt(input.lastSeq);
			return ok({ type: 'welcome', v: 1, data: { lastSeq, pull } });
		},
	);
}
