// What every screen reads: the session, the sync status and this device's settings. Rust owns
// them; this mirrors them from commands and events.
import {
	commands,
	events,
	type DeviceSettings,
	type SessionView_Serialize,
	type SyncStatus_Serialize,
} from './bindings.ts';
import { applyTheme } from './theme.svelte.ts';

const DEFAULT_SETTINGS: DeviceSettings = {
	theme: 'system',
	coachVoice: 'firm',
	morningReminder: '08:00',
	eveningReminder: '20:00',
	quickLogShortcut: 'Ctrl+Shift+L',
	startAtLogin: true,
};

export const app = $state({
	ready: false,
	session: { signedIn: false, email: null, name: null } as SessionView_Serialize,
	sync: null as SyncStatus_Serialize | null,
	settings: DEFAULT_SETTINGS,
	/** Bumped whenever local data changed; screens re-read on it. */
	revision: 0,
});

/** Loads the first values and listens; returns the function that stops listening. */
export function startApp(): () => void {
	const stops = [
		events.sessionChanged.listen((e) => {
			app.session = e.payload;
			app.revision++;
		}),
		events.syncStatusChanged.listen((e) => (app.sync = e.payload)),
		events.dataChanged.listen(() => app.revision++),
		events.deviceSettingsChanged.listen((e) => {
			app.settings = e.payload;
			applyTheme(e.payload.theme);
		}),
	];
	applyTheme(app.settings.theme);
	void (async () => {
		const [session, sync, settings] = await Promise.all([
			commands.session(),
			commands.syncStatus(),
			commands.deviceSettings(),
		]);
		if (session.status === 'ok') app.session = session.data;
		if (sync.status === 'ok') app.sync = sync.data;
		if (settings.status === 'ok') {
			app.settings = settings.data;
			applyTheme(settings.data.theme);
		}
		app.ready = true;
	})();
	return () => {
		for (const stop of stops) void stop.then((unlisten) => unlisten());
	};
}
