import type { Module } from '#src/bootstrap/types.ts';
import { syncRouter } from '#src/modules/sync/router/sync.router.ts';
import type { SyncModuleDeps } from '#src/modules/sync/sync.types.ts';

export function createSyncModule(deps: SyncModuleDeps): Module {
	return { name: 'sync', routes: syncRouter(deps) };
}
