import type { Module } from '#src/bootstrap/types.ts';
import type { RealtimeModuleDeps } from '#src/modules/realtime/realtime.types.ts';
import { realtimeRouter } from '#src/modules/realtime/router/realtime.router.ts';

export function createRealtimeModule(deps: RealtimeModuleDeps): Module {
	return { name: 'realtime', routes: realtimeRouter(deps) };
}
