import type { ActivityTotal, GoalView } from '@tsundoku/contracts';
import type { Singleflight } from '@tsundoku/lib/singleflight';
import type { Clock } from '@tsundoku/lib/time';
import type { StateCache } from '#src/infra/types.ts';
import type { WorkerPool } from '#src/infra/worker-pool.ts';
import type { GoalLookup, UserDataDeps } from '#src/shared/db/types.ts';
import type { Publish } from '#src/shared/ws/types.ts';

export interface ProgressModuleDeps extends UserDataDeps {
	/** "Today" of each goal, in its own timezone. */
	clock: Clock;
	/** Folds a goal off the main thread; a test passes a spy over the real one. */
	pool: Pick<WorkerPool, 'run'>;
	cache: StateCache;
	/** Herds of identical requests share one fold. */
	flights: Pick<Singleflight, 'run'>;
}

export interface RecomputeDeps extends ProgressModuleDeps {
	/** Tells the user's devices the state is ready. */
	publish: Publish;
	/** `DAY_CLOSE_SPREAD_S`: everyone's day ends at once, so the folds are spread over this long. */
	daySpreadS: number;
}

/** A goal to compute the state of, as of its local date `today`. */
export interface StateInput extends GoalLookup {
	today: string;
}

/** What `GET /today` reads of a running goal before it asks for the state. */
export type RunningGoal = Pick<GoalView, 'id' | 'title' | 'timezone'>;

/** An activity's logs over the whole goal, before the plan names it. */
export type LoggedTotal = Omit<ActivityTotal, 'name' | 'unit'>;
