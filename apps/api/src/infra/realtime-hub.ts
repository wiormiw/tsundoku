import { metrics } from '@opentelemetry/api';
import { WS_CLOSE, type ServerEvent } from '@tsundoku/contracts';
import { untilAborted } from '@tsundoku/lib/abort';
import type { Resource } from '@tsundoku/lib/lifecycle';
import type { Logger } from '@tsundoku/lib/log';
import type { HubSocket } from '#src/infra/types.ts';
import type { Valkey } from '#src/infra/valkey.ts';
import { encode } from '#src/shared/ws/frame.ts';

const CHANNEL = 'realtime:events';

interface RealtimeHubOptions {
	valkey: Pick<Valkey, 'command' | 'subscriber'>;
	/** `WS_MAX_PER_USER`: a user's next socket past it closes their oldest. */
	maxPerUser: number;
	logger: Logger;
}

/**
 * The sockets open on this instance, by user, joined to the other instances through one Valkey
 * channel. Every event goes through the channel, local ones too, so there is one delivery path.
 * A message is `<userId>\n<event text>`: the event is encoded once and sent as is.
 */
export class RealtimeHub implements Resource {
	readonly name = 'realtime';
	#valkey: RealtimeHubOptions['valkey'];
	#maxPerUser: number;
	#log: Logger;
	#sockets = new Map<string, Set<HubSocket>>();
	#closed = false;

	constructor(options: RealtimeHubOptions) {
		this.#valkey = options.valkey;
		this.#maxPerUser = options.maxPerUser;
		this.#log = options.logger.child({ component: 'realtime' });
	}

	async start(signal: AbortSignal): Promise<void> {
		// A reconnect drops the subscription without a word (trap 45): subscribe again, and tell every
		// socket here that events may have been missed while the link was down.
		this.#valkey.subscriber.onconnect = () => {
			// Bun still holds the old listener: subscribing over it would deliver every event twice.
			this.#valkey.subscriber
				.unsubscribe(CHANNEL)
				.then(() => this.#subscribe())
				.then(
					() => this.#broadcast(encode({ type: 'resync', v: 1, data: {} })),
					(error: unknown) => this.#log.error({ err: error }, 'realtime resubscribe failed'),
				);
		};
		await untilAborted(this.#subscribe(), signal);
		metrics
			.getMeter('tsundoku')
			.createObservableGauge('realtime.sockets', { description: 'Open WebSockets.' })
			.addCallback((result) =>
				result.observe(this.#sockets.values().reduce((sum, open) => sum + open.size, 0)),
			);
	}

	/** Never throws: a lost event is made up by the client's next `hello`. */
	publish(userId: string, event: ServerEvent): void {
		this.#valkey.command
			.publish(CHANNEL, `${userId}\n${encode(event)}`)
			.catch((error: unknown) =>
				this.#log.warn({ err: error, event: event.type }, 'realtime publish failed'),
			);
	}

	/** Adds a socket. Once draining, it is closed at once, so the client reconnects elsewhere. */
	attach(userId: string, socket: HubSocket): void {
		if (this.#closed) {
			socket.close(WS_CLOSE.restart, 'restarting');
			return;
		}
		let sockets = this.#sockets.get(userId);
		if (!sockets) this.#sockets.set(userId, (sockets = new Set()));
		if (sockets.size >= this.#maxPerUser) {
			// A Set iterates in insertion order: the first is the oldest, likely a dead connection
			// whose client has already reconnected.
			const [oldest] = sockets;
			sockets.delete(oldest!);
			oldest!.close(WS_CLOSE.policy, 'too many connections');
		}
		sockets.add(socket);
	}

	detach(userId: string, socket: HubSocket): void {
		const sockets = this.#sockets.get(userId);
		sockets?.delete(socket);
		if (sockets?.size === 0) this.#sockets.delete(userId);
	}

	/**
	 * Says `server.restart` and closes every socket with 1012, then refuses new ones. Shutdown calls
	 * it before `server.stop()`, which otherwise waits for open sockets until the drain window ends.
	 */
	closeAll(): void {
		this.#closed = true;
		const goodbye = encode({ type: 'server.restart', v: 1, data: {} });
		for (const sockets of this.#sockets.values()) {
			for (const socket of sockets) {
				socket.send(goodbye);
				socket.close(WS_CLOSE.restart, 'restarting');
			}
		}
		this.#sockets.clear();
	}

	async drain(): Promise<void> {
		this.closeAll();
	}

	/** Valkey, disposed after this, closes the subscriber connection. */
	async [Symbol.asyncDispose](): Promise<void> {
		this.closeAll();
	}

	// One listener for the life of the hub.
	#listener = (message: string): void => this.#deliver(message);

	#subscribe(): Promise<number> {
		return this.#valkey.subscriber.subscribe(CHANNEL, this.#listener);
	}

	#broadcast(text: string): void {
		for (const sockets of this.#sockets.values()) for (const socket of sockets) socket.send(text);
	}

	#deliver(message: string): void {
		const cut = message.indexOf('\n');
		const sockets = this.#sockets.get(message.slice(0, cut));
		if (!sockets) return;
		const text = message.slice(cut + 1);
		for (const socket of sockets) socket.send(text);
	}
}
