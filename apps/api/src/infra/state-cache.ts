import * as v from 'valibot';
import { StateView } from '@tsundoku/contracts';
import { rulesKey, type Rules } from '@tsundoku/engines/rules';
import { untilAborted } from '@tsundoku/lib/abort';
import type { FailOpenOptions, FoldTask, StateCache } from '#src/infra/types.ts';
import type { Valkey } from '#src/infra/valkey.ts';

/** The key namespace of cached goal states. */
export const STATE_CACHE_PREFIX = 'state:';

/**
 * The namespace of a cache whose states were folded under `rules`: entries under other rules sit
 * under another prefix and are unreachable, so a restart with changed `RULE_*` values never serves
 * a state the old rules computed.
 */
export function stateCachePrefix(rules: Readonly<Rules>): string {
	return `${STATE_CACHE_PREFIX}${rulesKey(rules)}:`;
}

interface StateCacheOptions extends FailOpenOptions {
	/** `STATE_CACHE_TTL_S`; each entry lives this long, give or take the jitter. */
	ttlS: number;
	/** `CACHE_TTL_JITTER_RATIO`: entries written together must not expire together. */
	jitterRatio: number;
	/** A draw in [0, 1): the jitter's source, a test's seam. */
	random?: () => number;
}

interface StateKeyParts extends FoldTask {
	/** The goal's highest fact seq: a new fact makes the old entry unreachable. */
	lastSeq: string;
}

export function stateCacheKey({ userId, goalId, lastSeq, today }: StateKeyParts): string {
	return `${STATE_CACHE_PREFIX}${userId}:${goalId}:${lastSeq}:${today}`;
}

/** `ttlS` seconds in milliseconds, spread by +-`ratio` from `random()`; at least 1 ms. */
export function jitteredTtlMs(ttlS: number, ratio: number, random: () => number): number {
	return Math.max(1, Math.round(ttlS * 1000 * (1 + (random() * 2 - 1) * ratio)));
}

/**
 * The state cache on Valkey. It fails open: an error or a timeout reads as a miss (and a failed
 * set is dropped) with a warning, because the state can always be recomputed, and readiness already
 * takes the instance out of rotation while Valkey is down. An entry that does not parse as a
 * `StateView` (written by another version) is a miss too. A caller's own abort is not a cache
 * failure and rejects with its reason.
 */
export function createStateCache(
	valkey: Pick<Valkey, 'command'>,
	options: StateCacheOptions,
): StateCache {
	const log = options.logger.child({ component: 'state-cache' });
	const random = options.random ?? Math.random;
	const limited = (signal: AbortSignal) =>
		AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]);

	return {
		async get(key, signal) {
			try {
				const raw = await untilAborted(
					valkey.command.send('GET', [`${options.prefix}${key}`]),
					limited(signal),
				);
				if (raw === null || raw === undefined) return undefined;
				const parsed = v.safeParse(StateView, JSON.parse(String(raw)));
				if (parsed.success) return parsed.output;
				log.warn('cached state does not parse; recomputing');
				return undefined;
			} catch (error) {
				if (signal.aborted) throw signal.reason;
				log.warn({ err: error }, 'state cache unavailable');
				return undefined;
			}
		},
		async set(key, view, signal) {
			try {
				await untilAborted(
					valkey.command.send('SET', [
						`${options.prefix}${key}`,
						JSON.stringify(view),
						'PX',
						String(jitteredTtlMs(options.ttlS, options.jitterRatio, random)),
					]),
					limited(signal),
				);
			} catch (error) {
				if (signal.aborted) throw signal.reason;
				log.warn({ err: error }, 'state cache unavailable');
			}
		},
	};
}
