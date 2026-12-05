import type { SyncPullQuery } from '@tsundoku/contracts';
import type { Clock } from '@tsundoku/lib/time';
import type { StateLoader } from '#src/infra/types.ts';
import type { UserDataDeps } from '#src/shared/db/types.ts';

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
