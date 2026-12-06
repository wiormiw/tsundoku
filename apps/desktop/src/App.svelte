<script lang="ts">
	// The C1 shell: every command reachable, no design yet (C2 designs it). State lives in Rust;
	// this only asks and listens.
	import { onMount } from 'svelte';
	import {
		commands,
		events,
		type AppError,
		type GoalSummary,
		type Rejection,
		type SessionView_Serialize,
		type SyncStatus_Serialize,
	} from './lib/bindings.ts';
	import { withRequest } from './lib/request.ts';

	type Answer<T> = { status: 'ok'; data: T } | { status: 'error'; error: AppError };

	let session = $state<SessionView_Serialize>({ signedIn: false, email: null, name: null });
	let status = $state<SyncStatus_Serialize | null>(null);
	let goals = $state<GoalSummary[]>([]);
	let rejections = $state<Rejection[]>([]);
	let apiUrl = $state('');
	let email = $state('');
	let password = $state('');
	let message = $state('');
	let busy = $state(false);
	const lifetime = new AbortController();

	function describe(error: AppError): string {
		switch (error.kind) {
			case 'signedOut':
				return 'Signed out.';
			case 'offline':
				return 'The server cannot be reached; changes wait on this device.';
			case 'cancelled':
				return 'Cancelled.';
			case 'api':
				return error.detail || error.code;
			case 'unsyncedFacts':
				return `${error.count} change(s) are not on the server yet.`;
			default:
				return error.message;
		}
	}

	/** Shows an error and returns null, or returns the data. */
	function read<T>(answer: Answer<T>): T | null {
		if (answer.status === 'error') {
			message = describe(answer.error);
			return null;
		}
		return answer.data;
	}

	async function refresh() {
		goals = read(await commands.goals()) ?? goals;
		rejections = read(await commands.rejections()) ?? rejections;
	}

	async function signIn(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		message = '';
		const answer = await withRequest(
			(id) => commands.signInEmail(id, email, password),
			lifetime.signal,
		);
		busy = false;
		if (read(answer)) password = '';
	}

	async function google() {
		message = '';
		if (read(await commands.signInGoogle()) !== null) message = 'Continue in your browser.';
	}

	async function signOut() {
		busy = true;
		let answer = await withRequest((id) => commands.signOut(id, false), lifetime.signal);
		if (answer.status === 'error' && answer.error.kind === 'unsyncedFacts') {
			const lose = confirm(`${describe(answer.error)} Sign out anyway and lose them?`);
			if (lose) answer = await withRequest((id) => commands.signOut(id, true), lifetime.signal);
		}
		busy = false;
		if (answer.status === 'error' && answer.error.kind !== 'unsyncedFacts') read(answer);
	}

	async function logFloor(goal: GoalSummary, activity: GoalSummary['activities'][number]) {
		message = '';
		read(await commands.logActivity(goal.id, activity.id, activity.floor, null));
	}

	async function saveApiUrl(event: SubmitEvent) {
		event.preventDefault();
		if (read(await commands.setApiBaseUrl(apiUrl)) !== null)
			message = 'Saved; restart the app to use it.';
	}

	onMount(() => {
		const stops = [
			events.sessionChanged.listen((e) => (session = e.payload)),
			events.syncStatusChanged.listen((e) => (status = e.payload)),
			events.dataChanged.listen(() => void refresh()),
			events.signInFailed.listen((e) => (message = e.payload)),
		];
		void (async () => {
			session = read(await commands.session()) ?? session;
			status = read(await commands.syncStatus()) ?? status;
			apiUrl = read(await commands.apiBaseUrl()) ?? '';
			await refresh();
		})();
		return () => {
			lifetime.abort();
			for (const stop of stops) void stop.then((unlisten) => unlisten());
		};
	});
</script>

<main>
	<h1>Tsundoku</h1>
	{#if message}<p role="status">{message}</p>{/if}

	{#if !session.signedIn}
		<form onsubmit={signIn}>
			<label>Email <input type="email" autocomplete="username" bind:value={email} required /></label>
			<label>
				Password
				<input type="password" autocomplete="current-password" bind:value={password} required />
			</label>
			<button disabled={busy}>Sign in</button>
		</form>
		<button onclick={google}>Continue with Google</button>

		<form onsubmit={saveApiUrl}>
			<label>Server <input type="url" bind:value={apiUrl} required /></label>
			<button>Save</button>
		</form>
	{:else}
		<p>Signed in as {session.email}</p>
		{#if status}
			<p>Sync: {status.state}, {status.pending} waiting{status.lastOk ? `, last ${status.lastOk}` : ''}</p>
		{/if}
		<button onclick={() => void commands.syncNow()}>Sync now</button>
		<button onclick={signOut} disabled={busy}>Sign out</button>

		{#each goals as goal (goal.id)}
			<section>
				<h2>{goal.title} <small>({goal.status})</small></h2>
				<ul>
					{#each goal.activities as activity (activity.id)}
						<li>
							{activity.name}: {activity.floor}
							{activity.unit}
							<button onclick={() => logFloor(goal, activity)}>Log floor</button>
						</li>
					{/each}
				</ul>
			</section>
		{:else}
			<p>No goals yet.</p>
		{/each}

		{#if rejections.length > 0}
			<h2>Refused by the server</h2>
			<ul>
				{#each rejections as rejection (rejection.id)}
					<li>{rejection.kind} at {rejection.at}: {rejection.reason}</li>
				{/each}
			</ul>
		{/if}
	{/if}
</main>
