import { upgradeWebSocket } from '@hono/bun';
import { Hono } from 'hono';
import { RealtimeQuery, RealtimeTicketView } from '@tsundoku/contracts';
import { ValidationFailed } from '@tsundoku/lib/errors';
import { ok } from '@tsundoku/lib/result';
import { signedIn } from '#src/middleware/session.ts';
import { queryParams } from '#src/middleware/validate.ts';
import type { RealtimeModuleDeps } from '#src/modules/realtime/realtime.types.ts';
import { greet } from '#src/modules/realtime/use-cases/greet.ts';
import { issueTicket } from '#src/modules/realtime/use-cases/issue-ticket.ts';
import { redeemTicket } from '#src/modules/realtime/use-cases/redeem-ticket.ts';
import { reply } from '#src/shared/http/reply.ts';
import { requireUser } from '#src/shared/http/session.ts';
import type { AppEnv } from '#src/shared/http/types.ts';
import { frameHandler } from '#src/shared/ws/handler.ts';
import type { AnswerFrame, SocketContext } from '#src/shared/ws/types.ts';

/** The client messages, each to its use case. */
const answerFor =
	(deps: RealtimeModuleDeps, userId: string): AnswerFrame =>
	(message, signal) => {
		switch (message.type) {
			case 'hello':
				return greet(deps, { userId, lastSeq: message.data.lastSeq }, signal);
			case 'ping':
				return Promise.resolve(ok({ type: 'pong', v: 1, data: {} }));
		}
	};

export function realtimeRouter(deps: RealtimeModuleDeps) {
	return new Hono<AppEnv>()
		.post('/realtime/ticket', signedIn, async (c) => {
			const { user } = requireUser(c);
			return reply(c, RealtimeTicketView, await issueTicket(deps, user.id, c.var.signal));
		})
		.get('/ws', queryParams(RealtimeQuery, { redact: true }), async (c) => {
			// Checked before the ticket is spent: a plain GET would burn it and then fail to upgrade.
			if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') {
				throw new ValidationFailed('Expected a WebSocket upgrade.');
			}
			const redeemed = await redeemTicket(deps, c.req.valid('query').ticket, c.var.signal);
			if (!redeemed.ok) throw redeemed.error;
			const userId = redeemed.value;
			const context: SocketContext = {
				userId,
				requestId: c.var.requestId,
				traceId: c.var.traceId,
				logger: c.var.logger.child({ userId }),
			};
			// `ws` is a new wrapper on every event; `ws.raw` is the one Bun socket the hub keys on.
			return upgradeWebSocket(c, {
				onOpen: (_event, ws) => deps.hub.attach(userId, ws.raw),
				onMessage: frameHandler({
					context,
					answer: answerFor(deps, userId),
					signal: () => deps.lifecycle.linkedSignal(deps.budgetMs),
				}),
				onClose: (_event, ws) => deps.hub.detach(userId, ws.raw),
			});
		});
}
