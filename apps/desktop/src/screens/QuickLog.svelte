<script lang="ts">
	// A small always-on-top window: filter today's activities, pick one, Enter logs the typed
	// amount or what is left of the floor. Esc or leaving the window hides it.
	import { onMount, tick } from 'svelte';
	import { getCurrentWindow } from '@tauri-apps/api/window';
	import { commands, events } from '../lib/bindings.ts';
	import { describe } from '../lib/errors.ts';
	import { amount as words } from '../lib/format.ts';
	import { enterAction, filterActivities } from '../lib/quicklog.ts';
	import { applyTheme } from '../lib/theme.svelte.ts';

	type Item = {
		goalId: string;
		goalTitle: string;
		activityId: string;
		name: string;
		unit: string;
		left: number;
		stale: boolean;
	};

	let items = $state<Item[]>([]);
	let query = $state('');
	let amountText = $state('');
	let selected = $state(0);
	let message = $state('');
	let failed = $state(false);
	let busy = $state(false);
	let filter = $state<HTMLInputElement>();

	const shown = $derived(filterActivities(items, query));
	const current = $derived(shown[Math.min(selected, shown.length - 1)]);

	async function load() {
		const answer = await commands.today();
		if (answer.status === 'error') {
			failed = true;
			message = describe(answer.error);
			return;
		}
		items = answer.data
			.filter((g) => g.phase === 'running' && !g.offlineToday)
			.flatMap((g) =>
				g.activities.map((a) => ({
					goalId: g.goalId,
					goalTitle: g.title,
					activityId: a.activityId,
					name: a.name,
					unit: a.unit,
					left: Math.max(0, a.total - a.loggedToday),
					stale: g.stale,
				})),
			);
	}

	// Every time the window comes back: fresh figures, an empty form, the cursor in the filter.
	async function reset() {
		query = '';
		amountText = '';
		selected = 0;
		message = '';
		failed = false;
		busy = false;
		await load();
		await tick();
		filter?.focus();
	}

	const hide = () => void getCurrentWindow().hide();

	async function submit() {
		if (!current || busy) return;
		const action = enterAction(amountText, current.left, current.stale);
		if ('say' in action) {
			failed = action.failed ?? false;
			message = action.say;
			return;
		}
		const value = action.log;
		busy = true;
		const answer = await commands.logActivity(current.goalId, current.activityId, value, null);
		if (answer.status === 'error') {
			busy = false;
			failed = true;
			message = describe(answer.error);
			return;
		}
		failed = false;
		message = `Logged ${words(value, current.unit)}`;
		setTimeout(hide, 700);
	}

	// Help needs room: the main window opens it on Today, for the selected activity.
	async function stuck() {
		if (!current) return;
		const route = `#/today?goal=${encodeURIComponent(current.goalId)}&activity=${encodeURIComponent(current.activityId)}`;
		const answer = await commands.openInMain(route);
		if (answer.status === 'error') {
			failed = true;
			message = describe(answer.error);
		} else hide();
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') hide();
		else if (event.key === 'ArrowDown') selected = Math.min(selected + 1, shown.length - 1);
		else if (event.key === 'ArrowUp') selected = Math.max(selected - 1, 0);
		else if (event.key === 'Enter') void submit();
		else return;
		event.preventDefault();
	}

	onMount(() => {
		void commands.deviceSettings().then((a) => a.status === 'ok' && applyTheme(a.data.theme));
		const stop = events.deviceSettingsChanged.listen((e) => applyTheme(e.payload.theme));
		window.addEventListener('focus', reset);
		void reset();
		return () => {
			window.removeEventListener('focus', reset);
			void stop.then((unlisten) => unlisten());
		};
	});
</script>

<svelte:window {onkeydown} />

<main>
	<div class="inputs">
		<input
			class="field"
			bind:this={filter}
			bind:value={query}
			oninput={() => (selected = 0)}
			placeholder="Activity"
			aria-label="Filter activities"
			aria-controls="quick-items"
		/>
		<input
			class="field num amount"
			bind:value={amountText}
			inputmode="decimal"
			placeholder={current && !current.stale && current.left > 0 ? String(Math.round(current.left * 10) / 10) : 'Amount'}
			aria-label="Amount to log; empty logs what is left"
		/>
	</div>

	<ul id="quick-items" role="listbox" aria-label="Today's activities">
		{#each shown as item, i (item.goalId + item.activityId)}
			<li
				role="option"
				aria-selected={i === Math.min(selected, shown.length - 1)}
				onpointerdown={(e) => {
					e.preventDefault();
					selected = i;
				}}
				ondblclick={submit}
			>
				<span class="name">{item.name}<span class="goal">{item.goalTitle}</span></span>
				<span class="left num">{item.stale ? 'After the next sync' : item.left <= 0 ? 'Floor met' : item.unit === 'done' ? 'Not done' : `${words(item.left, item.unit)} left`}</span>
			</li>
		{:else}
			<li class="none">{items.length ? 'No activity matches' : 'Nothing asked of today'}</li>
		{/each}
	</ul>

	<footer>
		<span class:issue={failed} class:muted={!failed} aria-live="polite">{message}</span>
		{#if current}
			<button class="stuck" onclick={stuck}>I'm stuck</button>
		{/if}
		<span class="keys muted"><kbd>Enter</kbd> log <kbd>Esc</kbd> close</span>
	</footer>
</main>

<style>
	.stuck {
		border: 0;
		background: none;
		padding: 0;
		font: inherit;
		font-size: var(--fs-1);
		color: var(--text-2);
		text-decoration: underline;
		text-decoration-color: var(--line-strong);
		text-underline-offset: 3px;
		cursor: pointer;
	}
	.stuck:hover {
		color: var(--text);
	}
	.stuck:focus-visible {
		outline: 2px solid var(--focus);
		outline-offset: 2px;
		border-radius: 2px;
	}
	:global(html),
	:global(body) {
		height: 100%;
		overflow: hidden;
	}
	main {
		height: 100vh;
		display: grid;
		grid-template-rows: auto minmax(0, 1fr) auto;
		gap: var(--sp-3);
		padding: var(--sp-4);
		background: var(--raised);
		border: 1px solid var(--line-strong);
		border-radius: var(--r-panel);
		box-sizing: border-box;
		animation: open var(--dur-enter) var(--ease) both;
	}
	@keyframes open {
		from {
			opacity: 0;
			transform: translateY(4px);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		main {
			animation: none;
		}
	}
	.inputs {
		display: flex;
		gap: var(--sp-2);
	}
	.inputs .field:first-child {
		flex: 1;
	}
	.amount {
		width: 96px;
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
		overflow-y: auto;
	}
	li {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: var(--sp-3);
		padding: var(--sp-2) var(--sp-3);
		border-radius: var(--r-ctl);
		cursor: default;
	}
	li[aria-selected='true'] {
		background: color-mix(in oklab, var(--text) 7%, transparent);
	}
	.name {
		display: grid;
		min-width: 0;
	}
	.goal {
		font-size: var(--fs-1);
		color: var(--text-3);
	}
	.left {
		font-size: var(--fs-1);
		color: var(--text-2);
		white-space: nowrap;
	}
	.none {
		color: var(--text-3);
	}
	footer {
		display: flex;
		justify-content: space-between;
		font-size: var(--fs-1);
	}
	kbd {
		font-family: var(--font-num);
		font-size: 11px;
		padding: 1px var(--sp-1);
		border: 1px solid var(--line-strong);
		border-radius: 4px;
		margin-left: var(--sp-2);
	}
</style>
