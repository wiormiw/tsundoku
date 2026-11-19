import { RedisClient } from 'bun';
import { isAbortOf, untilAborted } from '@tsundoku/lib/abort';
import type { HealthResult, Resource } from '@tsundoku/lib/lifecycle';
import type { Logger } from '@tsundoku/lib/log';
import { traced } from '@tsundoku/lib/tracing';

export interface ValkeyOptions {
	url: string;
	connectTimeoutMs: number;
	logger: Logger;
}

/** A health check that waits longer than this is already a failed one. */
const CHECK_TIMEOUT_MS = 1000;

export class Valkey implements Resource {
	readonly name = 'valkey';
	#command: RedisClient;
	#subscriber: RedisClient | undefined;
	#log: Logger;
	#host: string;
	#disposal: Promise<void> | undefined;

	/** Builds the command client. Nothing connects until `start`. */
	static create(options: ValkeyOptions): Valkey {
		const client = new RedisClient(options.url, {
			autoReconnect: true,
			connectionTimeout: options.connectTimeoutMs,
		});
		return new Valkey(client, options);
	}

	constructor(command: RedisClient, options: ValkeyOptions) {
		this.#command = command;
		this.#log = options.logger.child({ component: 'valkey' });
		this.#host = URL.canParse(options.url) ? new URL(options.url).hostname : 'unknown';
	}

	/** Application commands. Never subscribe on it: a subscribed connection refuses commands. */
	get command(): RedisClient {
		return this.#command;
	}

	/** Own connection for pub/sub, made by `start`. */
	get subscriber(): RedisClient {
		if (!this.#subscriber) throw new Error('valkey not started');
		return this.#subscriber;
	}

	async start(signal: AbortSignal): Promise<void> {
		try {
			await untilAborted(this.#command.connect(), signal);
			// duplicate() opens a second connection with the same options.
			this.#subscriber = await untilAborted(this.#command.duplicate(), signal);
			await untilAborted(this.#command.send('PING', []), signal);
		} catch (error) {
			if (isAbortOf(error, signal)) throw error;
			this.#log.error({ err: error }, 'valkey unreachable');
			throw new Error('valkey unreachable', { cause: error });
		}
	}

	async check(signal: AbortSignal): Promise<HealthResult> {
		if (this.#disposal) return { ok: false, detail: 'valkey closed' };
		// While the server is down the client queues commands and retries the connection, so a PING
		// would wait for it; the timeout is what makes check return promptly.
		const limit = AbortSignal.any([signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]);
		try {
			await traced(
				'valkey.command',
				{
					'db.system.name': 'valkey',
					'db.operation.name': 'PING',
					'server.address': this.#host,
				},
				() => untilAborted(this.#command.send('PING', []), limit),
				{ signal: limit },
			);
			return { ok: true };
		} catch (error) {
			return { ok: false, detail: error instanceof Error ? error.message : String(error) };
		}
	}

	[Symbol.asyncDispose](): Promise<void> {
		this.#disposal ??= (async () => {
			this.#subscriber?.close();
			this.#command.close();
			this.#log.info('valkey connections closed');
		})();
		return this.#disposal;
	}
}
