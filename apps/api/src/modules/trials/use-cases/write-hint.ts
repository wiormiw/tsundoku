import type { AppError } from '@tsundoku/lib/errors';
import { ok, type Result } from '@tsundoku/lib/result';
import { askChecked } from '#src/modules/trials/use-cases/attempt-job.ts';
import { hintKey } from '#src/modules/trials/use-cases/request-help.ts';
import { helpMessages, readHint } from '#src/modules/trials/use-cases/trial-prompt.ts';
import type { HelpLookup, HelpRecord, TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';

const HINT_TEMPERATURE = 0.3;

/** The job behind "I'm stuck": one hint at the asked rung. A hint already written is left as it is. */
export async function writeHint(
	deps: TrialsModuleDeps,
	{ userId, requestId }: HelpLookup,
	signal: AbortSignal,
): Promise<Result<void, AppError>> {
	const key = hintKey(userId, requestId);
	const raw = await deps.hints.get(key, signal);
	if (raw === undefined) return ok(undefined);
	const record = JSON.parse(raw) as HelpRecord;
	if (record.state !== 'pending') return ok(undefined);
	const { state: _state, hint: _hint, ...ask } = record;
	const answer = await askChecked(
		deps,
		helpMessages(ask),
		{ temperature: HINT_TEMPERATURE },
		readHint,
		signal,
	);
	const done: HelpRecord =
		answer === undefined
			? { ...record, state: 'failed' }
			: { ...record, state: 'ready', hint: answer.value };
	await deps.hints.put(key, JSON.stringify(done), deps.helpTtlS, signal);
	deps.publish(userId, { type: 'help.updated', v: 1, data: { requestId, state: done.state } });
	return ok(undefined);
}
