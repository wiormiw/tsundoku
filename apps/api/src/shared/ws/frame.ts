import * as v from 'valibot';
import { ClientMessage, ServerEvent } from '@tsundoku/contracts';
import { ValidationFailed, type AppError } from '@tsundoku/lib/errors';
import { toProblem } from '@tsundoku/lib/problem';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { WSMessageReceive } from 'hono/ws';
import type { RequestContext } from '#src/shared/http/types.ts';
import { validationFailed } from '#src/shared/validation.ts';

/** A client frame as `ClientMessage` reads it, or why not. Never throws: a bad frame is the client's. */
export function decode(raw: WSMessageReceive): Result<ClientMessage, ValidationFailed> {
	if (typeof raw !== 'string') return err(new ValidationFailed('Frames are JSON text.'));
	const first = raw.charCodeAt(0);
	/** First character is not { or [, which was should be when expected is JSON */
	if (first !== 123 && first !== 91) {
		return err(new ValidationFailed('The frame is not JSON.'));
	}
	let json: unknown;
	try {
		json = JSON.parse(raw);
	} catch {
		return err(new ValidationFailed('The frame is not JSON.'));
	}
	const parsed = v.safeParse(ClientMessage, json);
	return parsed.success ? ok(parsed.output) : err(validationFailed(parsed.issues, false));
}

/**
 * An event as wire text. Parsing drops keys the schema doesn't declare, as `reply` does, and an
 * event the schema rejects throws: it is our bug.
 */
export function encode(event: ServerEvent): string {
	return JSON.stringify(v.parse(ServerEvent, event));
}

/** A failure as the `error` event: the same problem body an HTTP response would carry. */
export function errorEvent(failure: AppError, ids: RequestContext): ServerEvent {
	const { body } = toProblem(failure, { requestId: ids.requestId, traceId: ids.traceId });
	return { type: 'error', v: 1, data: body };
}
