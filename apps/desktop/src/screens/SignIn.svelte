<script lang="ts">
	import { onMount } from 'svelte';
	import { commands, events } from '../lib/bindings.ts';
	import { describe } from '../lib/errors.ts';
	import { withRequest } from '../lib/request.ts';

	let email = $state('');
	let password = $state('');
	let apiUrl = $state('');
	let message = $state('');
	let busy = $state(false);
	let showServer = $state(false);
	const lifetime = new AbortController();

	async function signIn(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		message = '';
		const answer = await withRequest(
			(id) => commands.signInEmail(id, email, password),
			lifetime.signal,
		);
		busy = false;
		if (answer.status === 'error') message = describe(answer.error);
		else password = '';
	}

	async function google() {
		message = '';
		const answer = await commands.signInGoogle();
		message = answer.status === 'error' ? describe(answer.error) : 'Continue in your browser';
	}

	async function saveServer(event: SubmitEvent) {
		event.preventDefault();
		const answer = await commands.setApiBaseUrl(apiUrl);
		message =
			answer.status === 'error' ? describe(answer.error) : 'Saved. Restart the app to use it';
	}

	onMount(() => {
		const stop = events.signInFailed.listen((e) => (message = e.payload));
		void commands.apiBaseUrl().then((a) => {
			if (a.status === 'ok') apiUrl = a.data;
		});
		return () => {
			lifetime.abort();
			void stop.then((unlisten) => unlisten());
		};
	});
</script>

<div class="wrap enter">
	<h1>Tsundoku</h1>
	<p class="secondary lead">Big goals, a little every day</p>

	<form class="panel" onsubmit={signIn}>
		<label>
			<span class="label">Email</span>
			<input class="field" type="email" autocomplete="username" bind:value={email} required />
		</label>
		<label>
			<span class="label">Password</span>
			<input
				class="field"
				type="password"
				autocomplete="current-password"
				bind:value={password}
				required
			/>
		</label>
		<button class="btn primary" disabled={busy}>{busy ? 'Signing in' : 'Sign in'}</button>
		<button type="button" class="btn" onclick={google}>Continue with Google</button>
		{#if message}<p role="status" class="secondary">{message}</p>{/if}
	</form>

	<button class="btn quiet small" onclick={() => (showServer = !showServer)} aria-expanded={showServer}
		>Server</button
	>
	{#if showServer}
		<form class="server" onsubmit={saveServer}>
			<input class="field num" type="url" bind:value={apiUrl} required aria-label="Server address" />
			<button class="btn">Save</button>
		</form>
	{/if}
</div>

<style>
	.wrap {
		max-width: 360px;
		margin: 12vh auto 0;
		padding: 0 var(--sp-6);
		display: grid;
		gap: var(--sp-4);
	}
	.lead {
		margin-top: calc(var(--sp-2) * -1);
	}
	form.panel {
		display: grid;
		gap: var(--sp-4);
		padding: var(--sp-6);
	}
	label {
		display: grid;
		gap: var(--sp-1);
	}
	.server {
		display: flex;
		gap: var(--sp-2);
	}
	.server input {
		flex: 1;
		min-width: 0;
	}
	.btn.quiet {
		justify-self: start;
	}
</style>
