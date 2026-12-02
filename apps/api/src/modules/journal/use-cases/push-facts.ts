import {
	appendFacts,
	asUser,
	knownFactIds,
	lastSeqOf,
	lockUserLog,
	touchDevice,
	type Tx,
} from '@tsundoku/db';
import { isClientFact, type PushResultView, type PushedFact } from '@tsundoku/contracts';
import { FactIdTaken, TooManyFacts, UnknownDevice, type AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { JournalModuleDeps, PushFactsInput } from '#src/modules/journal/journal.types.ts';
import { goalsForPush } from '#src/modules/journal/repository/journal.repository.ts';
import { classifyFact } from '#src/modules/journal/use-cases/classify-fact.ts';

type PushResult = PushResultView['results'][number];

/**
 * Takes the facts a device made. The user's log is locked first, then each fact is classified against
 * its goal and the accepted ones are appended in one transaction, so a failure leaves nothing. An id that belongs to another user
 * rolls that append back whole; those ids are answered `id_taken` and the push runs once more
 * without them, in a fresh transaction. Results come in input order.
 */
export async function pushFacts(
	deps: JournalModuleDeps,
	input: PushFactsInput,
	signal: AbortSignal,
): Promise<Result<PushResultView, AppError>> {
	const { facts } = input.body;
	if (facts.length > deps.factsPushMax) {
		return err(new TooManyFacts(undefined, { details: { max: deps.factsPushMax } }));
	}
	const first = await pushOnce(deps, input, signal, new Set());
	const result =
		first.ok || !(first.error instanceof FactIdTaken)
			? first
			: await pushOnce(deps, input, signal, new Set(first.error.details?.['ids'] as string[]));
	// After the commit, and only when the log grew: a push of duplicates tells nobody anything.
	if (result.ok && result.value.results.some((r) => r.outcome === 'stored')) {
		const { lastSeq } = result.value;
		deps.publish(input.userId, { type: 'facts.appended', v: 1, data: { lastSeq } });
	}
	return result;
}

function pushOnce(
	deps: JournalModuleDeps,
	input: PushFactsInput,
	signal: AbortSignal,
	taken: ReadonlySet<string>,
): Promise<Result<PushResultView, AppError>> {
	const { userId, body } = input;
	return asUser(
		deps.database,
		{ userId, signal, operation: 'journal.push_facts', logger: deps.logger },
		async (tx: Tx) => {
			if (!(await touchDevice(tx, userId, body.deviceId))) return err(new UnknownDevice());
			// Before anything is read: a concurrent push of the same fact then finishes first, so this
			// one sees it as known and answers duplicate whatever the goal has become (Ruling X).
			await lockUserLog(tx, userId);
			const goalIds = body.facts.flatMap((f) => (f.goalId === null ? [] : [f.goalId]));
			const goals = await goalsForPush(tx, userId, goalIds);

			// Idempotency first: a fact this user already has is a duplicate whatever the rules say now.
			const known = await knownFactIds(
				tx,
				userId,
				body.facts.map((f) => f.id),
			);
			// One verdict per fact; a taken id is refused whatever else is true of it.
			const verdicts = body.facts.map((f) =>
				known.has(f.id)
					? undefined
					: taken.has(f.id)
						? ('id_taken' as const)
						: classifyFact(f, goals),
			);
			const accepted: PushedFact[] = [];
			body.facts.forEach((f, i) => {
				if (verdicts[i] === undefined && !known.has(f.id) && isClientFact(f)) accepted.push(f);
			});
			const appended = await appendFacts(tx, userId, accepted);
			if (!appended.ok) return err(appended.error);

			const stored = new Set(appended.value.appended.map((a) => a.id));
			const seen = new Set<string>();
			const results: PushResult[] = body.facts.map((f, i) => {
				const reason = verdicts[i];
				if (reason !== undefined) return { id: f.id, outcome: 'rejected', reason };
				// The same id twice in one push: the first accepted copy is stored and later copies are
				// duplicates (the first copy may itself have been rejected).
				const repeat = seen.has(f.id);
				seen.add(f.id);
				return {
					id: f.id,
					outcome: stored.has(f.id) && !repeat && !known.has(f.id) ? 'stored' : 'duplicate',
				};
			});
			return ok({ results, lastSeq: await lastSeqOf(tx, userId) });
		},
	);
}
