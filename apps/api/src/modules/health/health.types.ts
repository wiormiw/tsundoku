import type { HealthResult, Lifecycle } from '@tsundoku/lib/lifecycle';
import type { Logger } from '@tsundoku/lib/log';

/** One named check per dependency; the signal bounds the whole round. */
export type ReadinessChecks = (signal: AbortSignal) => Promise<Record<string, HealthResult>>;

export interface HealthModuleDeps {
	lifecycle: Lifecycle;
	checks: ReadinessChecks;
	logger: Logger;
	/** How long one readiness round may take. */
	budgetMs: number;
}

export interface CheckReadinessDeps {
	lifecycle: Lifecycle;
	checks: ReadinessChecks;
	logger: Logger;
	/** Checks currently reported failing; kept across calls so only a change is logged. */
	failing: Set<string>;
}

/** `flags` is one boolean per check, never a detail: a detail could carry a host or a message. */
export interface Readiness {
	status: 'ready' | 'degraded' | 'draining';
	flags: Record<string, boolean>;
}
