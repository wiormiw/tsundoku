import type { ClientMessage, ServerEvent } from '@tsundoku/contracts';
import type { AppError } from '@tsundoku/lib/errors';
import type { Result } from '@tsundoku/lib/result';
import type { RequestContext } from '#src/shared/http/types.ts';

/**
 * Sends an event to every open socket of a user, on every API instance. It never throws and is
 * not awaited: an event lost while Valkey is down is made up by the client's next `hello`.
 */
export type Publish = (userId: string, event: ServerEvent) => void;

/** One connection, fixed when its upgrade is accepted: the upgrade's request ids and the user. */
export interface SocketContext extends RequestContext {
	userId: string;
}

/** Answers one client message. A deliberate failure is an err, sent back as an `error` event. */
export type AnswerFrame = (
	message: ClientMessage,
	signal: AbortSignal,
) => Promise<Result<ServerEvent, AppError>>;

/** What a socket needs to answer its frames. */
export interface FrameHandlerOptions {
	context: SocketContext;
	answer: AnswerFrame;
	/** A fresh deadline for each frame (the request budget, cut short by shutdown). */
	signal: () => AbortSignal;
}
