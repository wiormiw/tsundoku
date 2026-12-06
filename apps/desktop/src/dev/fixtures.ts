// What the mock answers, per command (snake_case, as invoked). Grown with each screen.
const signedIn = new URLSearchParams(location.search).get('mock') !== 'signedout';

export const fixtures: Record<string, unknown> = {
	session: { signedIn, email: 'joy@example.com', name: 'Joy' },
	sync_status: {
		state: 'idle',
		lastOk: new Date(Date.now() - 120_000).toISOString(),
		pending: 0,
	},
	device_settings: {
		theme: new URLSearchParams(location.search).get('theme') ?? 'dark',
		coachVoice: 'firm',
		morningReminder: '08:00',
		eveningReminder: '20:00',
		quickLogShortcut: 'Ctrl+Shift+L',
		startAtLogin: true,
	},
	api_base_url: 'http://127.0.0.1:4600',
};
