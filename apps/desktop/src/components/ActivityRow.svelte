<script lang="ts">
	import { Tween, prefersReducedMotion } from 'svelte/motion';
	import { cubicOut } from 'svelte/easing';
	import { commands, type TodayActivity } from '../lib/bindings.ts';
	import { describe } from '../lib/errors.ts';
	import { amount } from '../lib/format.ts';
	import FloorBar from './FloorBar.svelte';
	import StatusMark from './StatusMark.svelte';

	let { goalId, activity }: { goalId: string; activity: TodayActivity } = $props();

	let custom = $state('');
	let error = $state('');
	let busy = $state(false);

	// The logged figure counts up to its new value; reduced motion jumps.
	const shown = new Tween(0, { duration: 200, easing: cubicOut });
	$effect(() => {
		void shown.set(activity.loggedToday, {
			duration: prefersReducedMotion.current ? 0 : 200,
		});
	});

	const remaining = $derived(Math.max(0, activity.total - activity.loggedToday));
	const figure = (n: number) => (Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toString());

	async function log(value: number) {
		if (!(value > 0)) return;
		busy = true;
		error = '';
		const answer = await commands.logActivity(goalId, activity.activityId, value, null);
		busy = false;
		if (answer.status === 'error') error = describe(answer.error);
		else custom = '';
	}

	function logCustom(event: SubmitEvent) {
		event.preventDefault();
		void log(Number(custom.replace(',', '.')));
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
		<span class="num figure">
			{figure(shown.current)}<span class="muted">&nbsp;/ {amount(activity.total, activity.unit)}</span>
		</span>
		<FloorBar logged={activity.loggedToday} total={activity.total} debt={activity.debtDue} />
		{#if activity.debtDue > 0}
			<span class="debt">includes {amount(activity.debtDue, activity.unit)} of debt</span>
		{/if}
	</div>
	<div class="actions">
		{#if remaining > 0}
			<button class="btn small" disabled={busy} onclick={() => log(remaining)}
				>Log {amount(remaining, activity.unit)}</button
			>
		{/if}
		<form onsubmit={logCustom}>
			<input
				class="field num"
				inputmode="decimal"
				placeholder="Amount"
				aria-label="Log another amount of {activity.name}"
				bind:value={custom}
			/>
		</form>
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
	.progress {
		display: grid;
		gap: var(--sp-1);
	}
	.figure {
		font-size: var(--fs-1);
	}
	.debt {
		font-size: var(--fs-1);
		color: var(--short);
	}
	.actions {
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
	}
	@media (max-width: 52rem) {
		li {
			grid-template-columns: minmax(0, 1fr);
			grid-column: auto;
		}
		.actions {
			justify-content: flex-start;
		}
	}
</style>
