import * as v from 'valibot';

export const HealthView = v.object({ status: v.literal('ok') });

/** One boolean per dependency check beside the status, so the set can grow without a contract bump. */
export const ReadinessView = v.looseObject({
	status: v.picklist(['ready', 'draining', 'degraded']),
});
