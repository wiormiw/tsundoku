import { Hono } from 'hono';
import { DeviceView, PushFactsBody, PushResultView, RegisterDeviceBody } from '@tsundoku/contracts';
import { signedIn } from '#src/middleware/session.ts';
import { jsonBody } from '#src/middleware/validate.ts';
import type { JournalModuleDeps } from '#src/modules/journal/journal.types.ts';
import { pushFacts } from '#src/modules/journal/use-cases/push-facts.ts';
import { registerDevice } from '#src/modules/journal/use-cases/register-device.ts';
import { respond } from '#src/shared/http/reply.ts';
import { requireUser } from '#src/shared/http/session.ts';
import type { AppEnv } from '#src/shared/http/types.ts';

export function journalRouter(deps: JournalModuleDeps) {
	return new Hono<AppEnv>()
		.post('/devices', signedIn, jsonBody(RegisterDeviceBody), async (c) => {
			const { user } = requireUser(c);
			const body = c.req.valid('json');
			return respond(
				c,
				await registerDevice(deps, { userId: user.id, body }, c.var.signal),
				DeviceView,
			);
		})
		.post('/facts', signedIn, jsonBody(PushFactsBody), async (c) => {
			const { user } = requireUser(c);
			const body = c.req.valid('json');
			return respond(
				c,
				await pushFacts(deps, { userId: user.id, body }, c.var.signal),
				PushResultView,
			);
		});
}
