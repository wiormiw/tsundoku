// Dev only (`?mock` on the Vite URL): stands in for the Tauri bridge so screens can be looked at
// and screenshotted in a plain browser. Answers come from `fixtures`; events never fire.
import { fixtures } from './fixtures.ts';

type Internals = {
	invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
	transformCallback: (cb: unknown) => number;
	unregisterCallback: (id: number) => void;
};

export function installMock(): void {
	let next = 1;
	const internals: Internals = {
		async invoke(cmd, args) {
			if (cmd.startsWith('plugin:event|')) return next++;
			const answer = fixtures[cmd];
			if (answer === undefined) {
				console.warn('mock: no fixture for', cmd, args);
				return null;
			}
			return typeof answer === 'function' ? answer(args ?? {}) : answer;
		},
		transformCallback: () => next++,
		unregisterCallback: () => {},
	};
	Object.assign(window, {
		__TAURI_INTERNALS__: internals,
		__TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
	});
}
