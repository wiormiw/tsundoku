<script lang="ts">
	// A month of the goal: closed days by mark, today by the bookmark, and future days that can be
	// marked OFFLINE ahead of time.
	import { untrack } from 'svelte';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import { commands, type StateView } from '../lib/bindings.ts';
	import { monthGrid, shiftMonth, type CalendarCell } from '../lib/calendar.ts';
	import { describe } from '../lib/errors.ts';
	import StatusMark from './StatusMark.svelte';

	let { goalId, state: view }: { goalId: string; state: StateView } = $props();

	const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
		'September', 'October', 'November', 'December'];
	const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

	// Opens on today's month; after that the switcher owns it.
	let month = $state(untrack(() => view.today.slice(0, 7)));
	let error = $state('');
	let busy = $state('');

	const cells = $derived(monthGrid(month, view));
	const title = $derived(`${MONTHS[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`);
	const allowance = $derived(view.allowance.find((a) => a.month === month));

	async function toggle(cell: CalendarCell) {
		busy = cell.date;
		error = '';
		const answer = await commands.markOffline(goalId, cell.date, cell.status !== 'markedOffline');
		busy = '';
		if (answer.status === 'error') error = describe(answer.error);
	}

	const label = (cell: CalendarCell) =>
		cell.status === 'markedOffline'
			? `${cell.date}, marked offline; press to unmark`
			: `${cell.date}; press to mark offline`;
</script>

<div class="calendar">
	<header>
		<h2 aria-live="polite">{title}</h2>
		{#if allowance}
			<span class="muted">Offline days this month <span class="num">{allowance.used} / {allowance.cap}</span></span>
		{/if}
		<div class="switch">
			<button class="btn quiet small" aria-label="Previous month" onclick={() => (month = shiftMonth(month, -1))}>
				<ChevronLeft size={16} strokeWidth={1.5} />
			</button>
			<button class="btn quiet small" aria-label="Next month" onclick={() => (month = shiftMonth(month, 1))}>
				<ChevronRight size={16} strokeWidth={1.5} />
			</button>
		</div>
	</header>

	<div class="grid">
		{#each WEEKDAYS as day (day)}<span class="weekday">{day}</span>{/each}
		{#each cells as cell (cell.date)}
			{@const n = Number(cell.date.slice(8))}
			{#if cell.markable}
				<button
					class="cell markable {cell.status}"
					class:out={!cell.inMonth}
					disabled={busy === cell.date}
					aria-pressed={cell.status === 'markedOffline'}
					aria-label={label(cell)}
					onclick={() => toggle(cell)}
				>
					<span class="num">{n}</span>
					{#if cell.status === 'markedOffline'}<StatusMark status="offline" />{/if}
				</button>
			{:else}
				<span class="cell {cell.status ?? 'blank'}" class:out={!cell.inMonth}>
					<span class="num">{n}</span>
					{#if cell.status === 'today'}
						<svg class="bookmark" width="8" height="14" viewBox="-4 0 8 14" aria-label="Today">
							<path d="M-4 0 H4 V14 L0 10.5 L-4 14 Z" />
						</svg>
					{:else if cell.status && cell.status !== 'future'}
						<StatusMark status={cell.status} />
					{/if}
				</span>
			{/if}
		{/each}
	</div>
	{#if error}<p class="issue" role="alert">{error}</p>{/if}
	<p class="muted hint">Mark a coming day offline to keep its floor off your record</p>
</div>

<style>
	.calendar {
		display: grid;
		gap: var(--sp-4);
		max-width: 640px;
	}
	header {
		display: flex;
		align-items: baseline;
		gap: var(--sp-4);
	}
	h2 {
		margin: 0;
	}
	.switch {
		margin-left: auto;
		display: flex;
		gap: var(--sp-1);
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(7, minmax(0, 1fr));
		gap: var(--sp-1);
	}
	.weekday {
		font-size: var(--fs-1);
		color: var(--text-3);
		padding-bottom: var(--sp-1);
	}
	.cell {
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		align-items: flex-start;
		min-height: 64px;
		padding: var(--sp-2);
		border-radius: var(--r-ctl);
		background: var(--sunken);
		color: var(--text-2);
		font: inherit;
		font-size: var(--fs-1);
		border: 1px solid transparent;
		text-align: left;
	}
	.out {
		opacity: 0.45;
	}
	.cell.blank {
		background: transparent;
	}
	.today {
		border-color: color-mix(in oklab, var(--accent) 55%, transparent);
		color: var(--text);
	}
	.bookmark path {
		fill: var(--accent);
	}
	.markable {
		cursor: pointer;
		background: transparent;
		border-color: var(--line);
		transition:
			background-color var(--dur-micro) var(--ease),
			border-color var(--dur-micro) var(--ease);
	}
	.markable:hover {
		border-color: var(--line-strong);
		background: var(--raised);
	}
	.markable:active {
		transform: scale(0.97);
	}
	.markedOffline {
		border-style: dashed;
		border-color: var(--offline);
	}
	.issue {
		margin: 0;
	}
	.hint {
		margin: 0;
		font-size: var(--fs-1);
	}
</style>
