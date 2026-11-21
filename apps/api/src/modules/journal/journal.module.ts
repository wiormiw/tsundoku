import type { Module } from '#src/bootstrap/types.ts';
import type { JournalModuleDeps } from '#src/modules/journal/journal.types.ts';
import { journalRouter } from '#src/modules/journal/router/journal.router.ts';

export function createJournalModule(deps: JournalModuleDeps): Module {
	return { name: 'journal', routes: journalRouter(deps) };
}
