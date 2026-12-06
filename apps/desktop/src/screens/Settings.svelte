<script lang="ts">
	// Device settings (this app only) and account settings (the server's). Every change saves at
	// once and says so beside its field.
	import { onMount } from 'svelte';
	import {
		commands,
		type AccountSettings,
		type CoachVoice,
		type DeviceSettings,
		type Theme,
	} from '../lib/bindings.ts';
	import { app } from '../lib/app.svelte.ts';
	import { say } from '../lib/copy.ts';
	import { describe } from '../lib/errors.ts';
	import { withRequest } from '../lib/request.ts';

	let account = $state<AccountSettings | null>(null);
	let accountError = $state('');
	let shortcutError = $state<string | null>(null);
	let apiUrl = $state('');
	let saved = $state('');
	let error = $state('');
	let unsynced = $state(0);
	let signingOut = $state(false);
	let savedTimer: ReturnType<typeof setTimeout> | undefined;

	const controller = new AbortController();
	const call = <T,>(run: (id: string) => Promise<T>) => withRequest(run, controller.signal);
	const zones = Intl.supportedValuesOf('timeZone');
	const THEMES: [Theme, string][] = [
		['dark', 'Dark'],
		['light', 'Light'],
		['system', 'System'],
	];
	const VOICES: [CoachVoice, string][] = [
		['firm', 'Firm'],
		['strict', 'Strict'],
		['calm', 'Calm'],
	];
	const sample = (voice: CoachVoice) =>
		say('pace.behind', voice, { days: 3, date: '14 May', planned: '11 May' });

	onMount(() => {
		void call((id) => commands.accountSettings(id)).then((a) => {
			if (a.status === 'ok') account = a.data;
			else if (a.error.kind !== 'cancelled') accountError = describe(a.error);
		});
		void commands.shortcutError().then((a) => a.status === 'ok' && (shortcutError = a.data));
		void commands.apiBaseUrl().then((a) => a.status === 'ok' && (apiUrl = a.data));
		return () => controller.abort();
	});

	function flash(field: string) {
		saved = field;
		clearTimeout(savedTimer);
		savedTimer = setTimeout(() => (saved = ''), 2000);
	}

	async function setDevice(field: string, change: Partial<DeviceSettings>) {
		error = '';
		const next = { ...app.settings, ...change };
		const answer = await commands.setDeviceSettings(next);
		if (answer.status === 'error') return void (error = describe(answer.error));
		app.settings = next;
		flash(field);
		// The shortcut is registered in Rust as the settings change; read back whether it took.
		if ('quickLogShortcut' in change)
			setTimeout(() => void commands.shortcutError().then((a) => a.status === 'ok' && (shortcutError = a.data)), 300);
	}

	async function setAccount(field: string, change: Partial<Omit<AccountSettings, 'stale'>>) {
		error = '';
		const answer = await call((id) => commands.updateAccountSettings(id, change));
		if (answer.status === 'error') return void (error = describe(answer.error));
		account = answer.data;
		flash(field);
	}

	async function signOut(force: boolean) {
		signingOut = true;
		const answer = await call((id) => commands.signOut(id, force));
		signingOut = false;
		if (answer.status === 'ok') return;
		if (answer.error.kind === 'unsyncedFacts') unsynced = answer.error.count;
		else error = describe(answer.error);
	}

	const readOnly = $derived(!account || account.stale);
</script>

{#snippet done(field: string)}
	{#if saved === field}<span class="saved" aria-live="polite">Saved</span>{/if}
{/snippet}

<div class="settings enter">
	<h1>Settings</h1>
	{#if error}<p class="issue" role="alert">{error}</p>{/if}

	<section aria-labelledby="s-appearance">
		<h2 id="s-appearance">Appearance</h2>
		<div class="row">
			<span class="name" id="theme-label">Theme</span>
			<div class="segmented" role="radiogroup" aria-labelledby="theme-label">
				{#each THEMES as [value, label] (value)}
					<button
						role="radio"
						aria-checked={app.settings.theme === value}
						onclick={() => setDevice('theme', { theme: value })}>{label}</button
					>
				{/each}
			</div>
			{@render done('theme')}
		</div>
	</section>

	<section aria-labelledby="s-coach">
		<h2 id="s-coach">Coach</h2>
		<fieldset class="voices">
			<legend class="name">How the app talks to you {@render done('voice')}</legend>
			{#each VOICES as [value, label] (value)}
				<label class="voice" class:on={app.settings.coachVoice === value}>
					<input
						type="radio"
						name="voice"
						checked={app.settings.coachVoice === value}
						onchange={() => setDevice('voice', { coachVoice: value })}
					/>
					<span class="voice-name">{label}</span>
					<span class="secondary">{sample(value)}</span>
				</label>
			{/each}
		</fieldset>
	</section>

	<section aria-labelledby="s-reminders">
		<h2 id="s-reminders">Reminders</h2>
		<label class="row">
			<span class="name">Morning list</span>
			<input class="field num" type="time" value={app.settings.morningReminder} onchange={(e) => setDevice('morning', { morningReminder: e.currentTarget.value })} />
			{@render done('morning')}
		</label>
		<label class="row">
			<span class="name">Evening nudge</span>
			<input class="field num" type="time" value={app.settings.eveningReminder} onchange={(e) => setDevice('evening', { eveningReminder: e.currentTarget.value })} />
			{@render done('evening')}
		</label>
		<label class="row">
			<span class="name">Reminder emails</span>
			<input type="checkbox" disabled={readOnly} checked={account?.emailReminders ?? false} onchange={(e) => setAccount('email', { emailReminders: e.currentTarget.checked })} />
			{@render done('email')}
		</label>
		<p class="hint muted">The two times are in each goal's own timezone, on this device</p>
	</section>

	<section aria-labelledby="s-quick">
		<h2 id="s-quick">Quick log</h2>
		<label class="row">
			<span class="name">Shortcut</span>
			<input class="field num" value={app.settings.quickLogShortcut} onchange={(e) => setDevice('shortcut', { quickLogShortcut: e.currentTarget.value.trim() })} />
			{@render done('shortcut')}
		</label>
		{#if shortcutError}<p class="hint note">{shortcutError}</p>{/if}
		<label class="row">
			<span class="name">Start at login</span>
			<input type="checkbox" checked={app.settings.startAtLogin} onchange={(e) => setDevice('login', { startAtLogin: e.currentTarget.checked })} />
			{@render done('login')}
		</label>
	</section>

	<section aria-labelledby="s-account">
		<h2 id="s-account">Account</h2>
		{#if accountError}
			<p class="hint muted">Account settings need a connection: {accountError}</p>
		{:else if account?.stale}
			<p class="hint muted">Needs a connection. These are the last known values</p>
		{/if}
		<label class="row">
			<span class="name">Timezone</span>
			<select class="field" disabled={readOnly} value={account?.timezone ?? ''} onchange={(e) => setAccount('tz', { timezone: e.currentTarget.value })}>
				{#each zones as zone (zone)}<option value={zone}>{zone}</option>{/each}
			</select>
			{@render done('tz')}
		</label>
		<label class="row">
			<span class="name">AI planning</span>
			<input type="checkbox" disabled={readOnly} checked={account?.llmEnabled ?? false} onchange={(e) => setAccount('ai', { llmEnabled: e.currentTarget.checked })} />
			{@render done('ai')}
		</label>
		<div class="row">
			<span class="name">Signed in as</span>
			<span>{app.session.email}</span>
		</div>
		<div class="row">
			<span class="name">Server</span>
			<span class="num secondary">{apiUrl}</span>
		</div>
		<p class="hint muted">The server can be changed on the sign-in screen</p>
		<div class="signout">
			{#if unsynced > 0}
				<p class="issue">{unsynced} changes are not on the server yet. Signing out now loses them</p>
				<button class="btn" disabled={signingOut} onclick={() => signOut(true)}>Sign out anyway</button>
				<button class="btn quiet" onclick={() => (unsynced = 0)}>Stay signed in</button>
			{:else}
				<button class="btn" disabled={signingOut} onclick={() => signOut(false)}>Sign out</button>
			{/if}
		</div>
	</section>
</div>

<style>
	.settings {
		display: grid;
		gap: var(--sp-7);
		max-width: 720px;
	}
	h1,
	h2,
	p {
		margin: 0;
	}
	section {
		display: grid;
		gap: var(--sp-3);
	}
	h2 {
		font-size: var(--fs-3);
		padding-bottom: var(--sp-2);
		border-bottom: 1px solid var(--line);
	}
	.row {
		display: flex;
		align-items: center;
		gap: var(--sp-4);
		min-height: var(--ctl-h);
	}
	.name {
		width: 10rem;
		flex: none;
		color: var(--text-2);
	}
	.row .field {
		width: 14rem;
	}
	input[type='checkbox'] {
		width: 16px;
		height: 16px;
		accent-color: var(--accent);
	}
	.saved {
		font-size: var(--fs-1);
		color: var(--met);
	}
	.segmented {
		display: inline-flex;
		padding: 2px;
		gap: 2px;
		border: 1px solid var(--line);
		border-radius: var(--r-ctl);
	}
	.segmented button {
		border: 0;
		background: transparent;
		color: var(--text-2);
		font: inherit;
		padding: var(--sp-1) var(--sp-4);
		border-radius: calc(var(--r-ctl) - 2px);
		cursor: pointer;
		transition:
			background-color var(--dur-micro) var(--ease),
			color var(--dur-micro) var(--ease);
	}
	.segmented button[aria-checked='true'] {
		background: var(--raised);
		color: var(--text);
		box-shadow: 0 0 0 1px var(--line-strong);
	}
	.voices {
		border: 0;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-2);
	}
	.voices legend {
		width: auto;
		padding: 0 0 var(--sp-2);
	}
	.voice {
		display: grid;
		grid-template-columns: auto 5rem minmax(0, 1fr);
		align-items: baseline;
		gap: var(--sp-3);
		padding: var(--sp-3);
		border: 1px solid var(--line);
		border-radius: var(--r-ctl);
		cursor: pointer;
		transition: border-color var(--dur-micro) var(--ease);
	}
	.voice.on {
		border-color: var(--accent);
	}
	.voice input {
		accent-color: var(--accent);
	}
	.voice-name {
		font-weight: 500;
	}
	.hint {
		font-size: var(--fs-1);
	}
	.note {
		color: var(--text-2);
		padding: var(--sp-3);
		background: var(--sunken);
		border-radius: var(--r-ctl);
	}
	.signout {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-2);
		margin-top: var(--sp-2);
	}
	.signout .issue {
		flex-basis: 100%;
	}
</style>
