import { WS_CLOSE } from '@tsundoku/contracts';
import type { WSContext, WSMessageReceive } from 'hono/ws';
import { decode, encode, errorEvent } from '#src/shared/ws/frame.ts';
import type { FrameHandlerOptions } from '#src/shared/ws/types.ts';

/**
 * The socket's error funnel, as the error handler is HTTP's (Hono's `onError` does not run after
 * an upgrade). A frame that does not parse, or an answer that is an err, comes back as an `error`
 * event and the socket stays open; a throw is our bug or infrastructure failing, so it is logged
 * and the socket closed with 1011 for the client to reconnect.
 */
export function frameHandler({ context, answer, signal }: FrameHandlerOptions) {
	return (event: MessageEvent<WSMessageReceive>, ws: WSContext): void => {
		const decoded = decode(event.data);
		if (!decoded.ok) {
			ws.send(encode(errorEvent(decoded.error, context)));
			return;
		}
		answer(decoded.value, signal()).then(
			(result) => ws.send(encode(result.ok ? result.value : errorEvent(result.error, context))),
			(error: unknown) => {
				context.logger.error({ err: error, frame: decoded.value.type }, 'socket frame failed');
				ws.close(WS_CLOSE.internal, 'internal error');
			},
		);
	};
}
