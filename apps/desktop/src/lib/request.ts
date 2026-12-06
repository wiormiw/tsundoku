import { commands } from './bindings.ts';

/**
 * Runs a cancellable command: `run` gets a fresh request id, and aborting `signal` (a component
 * going away) asks the Rust side to cancel that request. Once it settles, aborting does nothing.
 */
export async function withRequest<T>(
	run: (id: string) => Promise<T>,
	signal: AbortSignal,
): Promise<T> {
	const id = crypto.randomUUID();
	const cancel = () => void commands.cancelRequest(id);
	signal.addEventListener('abort', cancel, { once: true });
	try {
		return await run(id);
	} finally {
		signal.removeEventListener('abort', cancel);
	}
}
