export * from './schema/index.ts';
export * as schema from './schema/index.ts';
export { relations } from './relations.ts';
export { BunSqlDatabase, type DatabaseOptions, type Db, type Executor, type Tx } from './client.ts';
export type {
	AsUserOptions,
	AuditAction,
	AuditEntry,
	SqlTarget,
	AppendResult,
	GoalSnapshotRow,
	NewFact,
	CurrentPlan,
	DeviceRow,
	GoalRow,
	NewArea,
	NewDevice,
	NewGoal,
	NewPlan,
	UnreadableSnapshot,
} from './types.ts';
export { inTransaction } from './transaction.ts';
export { asUser } from './rls.ts';
export { eraseAudit, recordAudit } from './audit.ts';
export {
	appendFacts,
	lockUserLog,
	latestReadableSnapshotBefore,
	latestSnapshotBefore,
	knownFactIds,
	lastSeqOf,
	lateFactExists,
	factsAfter,
	loadGoalFacts,
	upsertSnapshots,
} from './facts.ts';
export {
	activeAreaCount,
	currentPlan,
	goalViews,
	goalsOf,
	insertGoal,
	insertPlan,
	setGoalStatus,
	touchDevice,
	upsertDevice,
} from './goals.ts';
