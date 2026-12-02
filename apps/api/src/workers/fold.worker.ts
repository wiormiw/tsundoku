import { BunSqlDatabase } from '@tsundoku/db';
import { AppError, RequestCancelled, UnexpectedError } from '@tsundoku/lib/errors';
import { silentLogger } from '@tsundoku/lib/log';
import type {
	ErrorMessage,
	FoldMessage,
	InboundMessage,
	InitMessage,
	FoldTaskDeps,
	OutboundMessage,
} from '#src/infra/types.ts';
import { createEngine } from '#src/infra/engine.ts';
import { foldForUser } from '#src/workers/fold-task.ts';

// The fold worker's entry point: it installs its handler when loaded, like main.ts starts the API.
// Everything it needs arrives in `init`; it reads none of the parent's environment. It has no
// OpenTelemetry provider (trap 40), so the parent records spans and metrics from what it reports.
declare const self: Worker;

const post = (message: OutboundMessage) => postMessage(message);

let database: BunSqlDatabase | undefined;
let deps: Pick<FoldTaskDeps, 'engine' | 'rules' | 'rulesKey' | 'snapshotSteps'> | undefined;
// One controller per running task: an AbortSignal cannot be posted (trap 39), so `cancel` finds it.
const running = new Map<number, AbortController>();

async function init(message: InitMessage): Promise<void> {
	const { database: options } = message;
	try {
		database = new BunSqlDatabase({
			url: options.url,
			poolMax: options.poolMax,
			idleTimeoutS: options.idleTimeoutS,
			connectTimeoutS: options.connectTimeoutS,
			closeTimeoutS: options.closeTimeoutS,
			maxLifetimeS: options.maxLifetimeS,
			checkTimeoutMs: options.connectTimeoutS * 1000,
			// The parent logs; a slow fold is measured there.
			slowQueryMs: Number.POSITIVE_INFINITY,
			applicationName: options.applicationName,
			limits: options.limits,
			logger: silentLogger(),
		});
		await database.start(AbortSignal.timeout(options.connectTimeoutS * 1000));
		// Loads the engine now, so a missing library or rules it refuses fail the start, not a fold.
		const engine = createEngine(message.engineLibraryPath);
		deps = {
			engine,
			rules: message.rules,
			rulesKey: engine.rulesKey(message.rules),
			snapshotSteps: message.snapshotSteps,
		};
		post({ type: 'ready' });
	} catch (error) {
		post({ type: 'failed', message: error instanceof Error ? error.message : String(error) });
	}
}

function asErrorMessage(taskId: number, error: unknown): ErrorMessage {
	// Anything not deliberate is ours: the parent shows the client nothing of its message.
	const known = error instanceof AppError ? error : new UnexpectedError(String(error));
	return { type: 'error', taskId, kind: known.kind, code: known.code, message: known.message };
}

async function fold(message: FoldMessage): Promise<void> {
	const { taskId } = message;
	const controller = new AbortController();
	running.set(taskId, controller);
	try {
		if (database === undefined || deps === undefined) throw new Error('fold before init');
		const result = await foldForUser(
			{
				...deps,
				target: database,
				onBackend: (pid) => post({ type: 'started', taskId, pid }),
				onUnreadableSnapshot: (found) => post({ type: 'unreadable', taskId, ...found }),
			},
			message,
			controller.signal,
		);
		if (result.ok) post({ type: 'done', taskId, ...result.value });
		else post(asErrorMessage(taskId, result.error));
	} catch (error) {
		// A throw here would kill the worker (trap 40), so every failure is an answer.
		post(asErrorMessage(taskId, controller.signal.aborted ? new RequestCancelled() : error));
	} finally {
		running.delete(taskId);
	}
}

/** Cancels what runs and gives the database's connections back before the thread is ended. */
async function close(): Promise<void> {
	for (const controller of running.values()) controller.abort(new Error('closing'));
	try {
		await database?.[Symbol.asyncDispose]();
	} catch {
		// The parent terminates the thread at its bound either way.
	}
	post({ type: 'closed' });
}

self.onmessage = (event: MessageEvent<InboundMessage>) => {
	const message = event.data;
	switch (message.type) {
		case 'init':
			void init(message);
			break;
		case 'fold':
			void fold(message);
			break;
		case 'cancel':
			running.get(message.taskId)?.abort(new Error('cancelled'));
			break;
		case 'close':
			void close();
			break;
	}
};
post({ type: 'online' });
