import type { GoalView } from '@tsundoku/contracts';
import type { Singleflight } from '@tsundoku/lib/singleflight';
import type { Clock } from '@tsundoku/lib/time';
import type { StateCache } from '#src/infra/types.ts';
import type { WorkerPool } from '#src/infra/worker-pool.ts';
import type { UserDataDeps } from '#src/shared/db/types.ts';

export interface ProgressModuleDeps extends UserDataDeps {
	/** "Today" of each goal, in its own timezone. */
	clock: Clock;
	/** Folds a goal off the main thread; a test passes a spy over the real one. */
	pool: Pick<WorkerPool, 'run'>;
	cache: StateCache;
	/** Herds of identical requests share one fold. */
	flights: Pick<Singleflight, 'run'>;
}

/** A goal of one user, named by the id in the URL (which may not be an id at all). */
export interface GoalLookup {
	userId: string;
	goalId: string;
}

/** A goal to compute the state of, as of its local date `today`. */
export interface StateInput extends GoalLookup {
	today: string;
}

/** What `GET /today` reads of a running goal before it asks for the state. */
export type RunningGoal = Pick<GoalView, 'id' | 'title' | 'timezone'>;
