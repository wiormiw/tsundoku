import * as v from 'valibot';
import { Uuid, type HelpView } from '@tsundoku/contracts';
import { TrialNotFound, type AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import { hintKey } from '#src/modules/trials/use-cases/request-help.ts';
import type { HelpLookup, HelpRecord, TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';

/** The hint, or that it is still being written; gone after a day. */
export async function getHelp(
	deps: TrialsModuleDeps,
	{ userId, requestId }: HelpLookup,
	signal: AbortSignal,
): Promise<Result<HelpView, AppError>> {
	const raw = v.is(Uuid, requestId)
		? await deps.hints.get(hintKey(userId, requestId), signal)
		: undefined;
	if (raw === undefined) return err(new TrialNotFound('No such hint.'));
	const { state, hint } = JSON.parse(raw) as HelpRecord;
	return ok({ requestId, state, ...(hint === undefined ? {} : { hint }) });
}
