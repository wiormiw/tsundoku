import type { StateView, SyncPullQuery } from '@tsundoku/contracts';
import type { AppError } from '@tsundoku/lib/errors';
import type { Result } from '@tsundoku/lib/result';
import type { Clock } from '@tsundoku/lib/time';
import type { FoldTask } from '#src/infra/types.ts';
import type { UserDataDeps } from '#src/shared/db/types.ts';

/**
 * Computes one goal's state. Bootstrap passes the progress module's own use case over its cache
 * and singleflight, so a pull and `GET /goals/:id/state` share one fold per key and the modules
 * never import each other.
 */
export type StateLoader = (
	input: FoldTask,
	signal: AbortSignal,
) => Promise<Result<StateView, AppError>>;

export interface SyncModuleDeps extends UserDataDeps {
	/** "Today" of each goal, in its own timezone, for the states on the last page. */
	clock: Clock;
	/** `SYNC_PULL_PAGE_MAX`: the most facts one page carries, and the page size when none is asked. */
	pullPageMax: number;
	loadState: StateLoader;
}

export interface PullInput extends SyncPullQuery {
	userId: string;
}
