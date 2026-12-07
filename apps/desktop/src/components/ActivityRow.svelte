<script lang="ts">
	import { Tween, prefersReducedMotion } from 'svelte/motion';
	import { cubicOut } from 'svelte/easing';
	import { commands, type TodayActivity } from '../lib/bindings.ts';
	import { describe } from '../lib/errors.ts';
	import { amount } from '../lib/format.ts';
	import { parseAmount } from '../lib/quicklog.ts';
	import FloorBar from './FloorBar.svelte';
	import StatusMark from './StatusMark.svelte';

	let {
		goalId,
		activity,
		stale = false,
		onstuck,
	}: { goalId: string; activity: TodayActivity; stale?: boolean; onstuck?: () => void } = $props();

	let custom = $state('');
	let error = $state('');
	let busy = $state(false);

	// The logged figure counts up to its new value; reduced motion jumps.
	const shown = new Tween(0, { duration: 200, easing: cubicOut });
	$effect(() => {
		void shown.set(activity.loggedToday, {
			duration: prefersReducedMotion.current ? 0 : 200,
		});
		// The new figure is in: the buttons may log again.
		busy = false;
	});

	// A yes/no activity has no figure to count: it is done or not.
	const binary = $derived(activity.unit === 'done');
	const remaining = $derived(Math.max(0, activity.total - activity.loggedToday));
	const figure = (n: number) => (Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toString());

	async function log(value: number) {
		if (!(value > 0)) return;
		busy = true;
		error = '';
		const answer = await commands.logActivity(goalId, activity.activityId, value, null);
		if (answer.status === 'error') {
			busy = false;
			error = describe(answer.error);
			return;
		}
		custom = '';
		// Stay disabled until the figures refresh, so a second click cannot log the same remainder
		// twice; the timeout covers a refresh that never comes.
		setTimeout(() => (busy = false), 3000);
	}

	function logCustom(event: SubmitEvent) {
		event.preventDefault();
		const value = parseAmount(custom);
		if (value === null) error = 'Type a positive number';
		else void log(value);
	}
</script>

<li class:done={activity.done}>
	<div class="name">
		{#if activity.done}
			<StatusMark status="met" />
		{:else}
			<span class="open" aria-hidden="true"></span>
		{/if}
		<span>{activity.name}</span>
	</div>
	<div class="progress">
		{#if binary}
			<span class="figure">{activity.done ? 'Done' : 'Not done'}</span>
		{:else}
			<span class="num figure">
				{figure(shown.current)}<span class="muted">&nbsp;/ {amount(activity.total, activity.unit)}</span>
			</span>
		{/if}
		<FloorBar logged={activity.loggedToday} total={activity.total} debt={activity.debtDue} />
		{#if activity.debtDue > 0}
			<span class="debt">includes {amount(activity.debtDue, activity.unit)} of debt</span>
		{/if}
	</div>
	<div class="actions">
		{#if remaining > 0 && !stale}
			<button class="btn small" disabled={busy} onclick={() => log(remaining)}
				>{binary ? 'Mark done' : `Log ${amount(remaining, activity.unit)}`}</button
			>
		{/if}
		{#if onstuck}<button class="btn small quiet" onclick={onstuck}>I'm stuck</button>{/if}
		{#if !binary}<form onsubmit={logCustom}>
			<input
				class="field num"
				inputmode="decimal"
				placeholder="Amount"
				aria-label="Log another amount of {activity.name}"
				bind:value={custom}
			/>
		</form>{/if}
	</div>
	{#if error}<p class="issue">{error}</p>{/if}
</li>

<style>
	li {
		display: grid;
		grid-template-columns: subgrid;
		grid-column: 1 / -1;
		align-items: center;
		gap: var(--sp-2) var(--sp-5);
		padding: var(--sp-4) 0;
		border-top: 1px solid var(--line);
	}
	li:first-child {
		border-top: 0;
	}
	.name {
		display: flex;
		align-items: center;
		gap: var(--sp-3);
		font-weight: 500;
		min-width: 0;
		/* Only a word too long for the line breaks ("savings/investments"); others wrap whole. */
		overflow-wrap: break-word;
	}
	.open {
		width: 12px;
		height: 12px;
		border-radius: 50%;
		border: 1.2px solid var(--text-3);
		flex: none;
	}
	.done .name > span:last-child {
		color: var(--text-2);
	}
	/* The figure and bar sit under the name, indented past its mark; the buttons span both. */
	.progress {
		grid-column: 1;
		grid-row: 2;
		display: grid;
		gap: var(--sp-1);
		max-width: 360px;
		padding-left: calc(12px + var(--sp-3));
	}
	.figure {
		font-size: var(--fs-1);
	}
	.debt {
		font-size: var(--fs-1);
		color: var(--short);
	}
	.actions {
		grid-column: 2;
		grid-row: 1 / span 2;
		display: flex;
		gap: var(--sp-2);
		justify-content: flex-end;
	}
	.actions input {
		width: 84px;
		min-height: 28px;
		font-size: var(--fs-1);
	}
	.issue {
		grid-column: 1 / -1;
		grid-row: 3;
	}
	@media (max-width: 52rem) {
		li {
			grid-template-columns: minmax(0, 1fr);
			grid-column: auto;
		}
		.progress,
		.actions {
			grid-column: 1;
			grid-row: auto;
		}
		.actions {
			justify-content: flex-start;
			padding-left: calc(12px + var(--sp-3));
		}
	}
</style>
