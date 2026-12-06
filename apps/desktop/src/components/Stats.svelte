<script lang="ts">
	// Show-up by week from the synced days, then what the server totals: activities, debt and
	// bankruptcies per area. Offline, only the first part.
	import { commands, type RetrospectiveView, type StateView } from '../lib/bindings.ts';
	import type { Curriculum } from '../lib/curriculum.ts';
	import { describe } from '../lib/errors.ts';
	import { amount, shortDate } from '../lib/format.ts';
	import { withRequest } from '../lib/request.ts';
	import { weeklyShowUp } from '../lib/stats.ts';
	import StatusMark from './StatusMark.svelte';

	let { goalId, state: view, plan }: { goalId: string; state: StateView; plan: Curriculum | null } =
		$props();

	let totals = $state<RetrospectiveView | null>(null);
	let error = $state('');
	let offline = $state(false);

	$effect(() => {
		const controller = new AbortController();
		void withRequest((id) => commands.retrospective(id, goalId), controller.signal).then(
			(answer) => {
				if (answer.status === 'ok') totals = answer.data;
				else if (answer.error.kind === 'offline') offline = true;
				else if (answer.error.kind !== 'cancelled') error = describe(answer.error);
			},
		);
		return () => controller.abort();
	});

	const weeks = $derived(weeklyShowUp(view.days));
	const W = 560;
	const H = 120;
	const PAD = 12;
	const x = (i: number) => PAD + (weeks.length < 2 ? 0 : (i / (weeks.length - 1)) * (W - 2 * PAD));
	const y = (rate: number) => H - PAD - rate * (H - 2 * PAD);
	const line = $derived(weeks.map((w, i) => `${x(i)},${y(w.rate)}`).join(' '));
	const latest = $derived(weeks.at(-1));

	const counts = $derived.by(() => {
		const byStatus = new Map<string, number>();
		for (const day of view.days) byStatus.set(day.status, (byStatus.get(day.status) ?? 0) + 1);
		return [...byStatus];
	});

	// Debt is kept per activity; the plan says which area each belongs to.
	const areaOf = $derived(
		new Map(
			(plan?.areas ?? []).flatMap((area) =>
				area.milestones.flatMap((m) => m.activities.map((a) => [a.id, area] as const)),
			),
		),
	);
	const areaName = (id: string) => plan?.areas.find((a) => a.id === id)?.name ?? id;
	const unitOf = (activityId: string) =>
		totals?.activities.find((a) => a.activityId === activityId)?.unit ?? 'count';
	const nameOf = (activityId: string) =>
		totals?.activities.find((a) => a.activityId === activityId)?.name ?? activityId;
	const debt = $derived(totals?.debt ?? view.debt);
	const bankruptcies = $derived(totals?.bankruptcies ?? view.bankruptcies);
</script>

<div class="stats">
	<section aria-labelledby="show-up">
		<header>
			<h2 id="show-up">Show-up by week</h2>
			{#if latest}
				<span class="muted">This week <span class="num">{Math.round(latest.rate * 100)}%</span></span>
			{/if}
		</header>
		{#if weeks.length > 1}
			<svg viewBox="0 0 {W} {H}" role="img" aria-label="Share of counted days met, per week, over {weeks.length} weeks">
				<line class="grid" x1={PAD} x2={W - PAD} y1={y(1)} y2={y(1)} />
				<line class="grid" x1={PAD} x2={W - PAD} y1={y(0.5)} y2={y(0.5)} />
				<line class="base" x1={PAD} x2={W - PAD} y1={y(0)} y2={y(0)} />
				<polyline points={line} />
			</svg>
		{:else}
			<p class="muted">The line starts after two weeks of closed days</p>
		{/if}
		<ul class="counts">
			{#each counts as [status, n] (status)}
				<li><StatusMark {status} /> <span class="num">{n}</span></li>
			{/each}
		</ul>
	</section>

	{#if offline}
		<p class="panel note">Totals need a connection. The days above are from the last sync</p>
	{:else if error}
		<p class="issue">Totals could not be read: {error}</p>
	{:else if totals}
		<section aria-labelledby="totals">
			<h2 id="totals">Totals</h2>
			<table>
				<thead>
					<tr><th scope="col">Activity</th><th scope="col" class="right">Done</th><th scope="col" class="right">Days logged</th></tr>
				</thead>
				<tbody>
					{#each totals.activities as activity (activity.activityId)}
						<tr>
							<td>{activity.name}</td>
							<td class="num right">{amount(activity.amount, activity.unit)}</td>
							<td class="num right">{activity.days}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</section>
	{:else}
		<div class="skeleton" style:height="120px"></div>
	{/if}

	<section aria-labelledby="debt">
		<h2 id="debt">Debt and bankruptcies</h2>
		{#if debt.length === 0 && bankruptcies.length === 0}
			<p class="muted">No debt carried, no bankruptcies</p>
		{:else}
			<table>
				<tbody>
					{#each debt as item (item.activityId)}
						<tr>
							<td>{areaOf.get(item.activityId)?.name ?? ''}</td>
							<td>{nameOf(item.activityId)}</td>
							<td class="num right" class:late={item.overdue}>
								{amount(item.amount, unitOf(item.activityId))}{item.overdue ? ', overdue' : ''}
							</td>
						</tr>
					{/each}
					{#each bankruptcies as b (b.areaId + b.date)}
						<tr>
							<td>{areaName(b.areaId)}</td>
							<td>Declared bankruptcy</td>
							<td class="num right">{shortDate(b.date)}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	</section>
</div>

<style>
	.stats {
		display: grid;
		gap: var(--sp-7);
		max-width: 760px;
	}
	header {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
	}
	svg {
		width: 100%;
		height: auto;
		margin-top: var(--sp-3);
	}
	svg line,
	polyline {
		fill: none;
		vector-effect: non-scaling-stroke;
	}
	.grid {
		stroke: var(--line);
		stroke-dasharray: 2 4;
	}
	.base {
		stroke: var(--line-strong);
	}
	polyline {
		stroke: var(--accent);
		stroke-width: 2;
		stroke-linejoin: round;
		stroke-linecap: round;
	}
	.counts {
		list-style: none;
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-5);
		margin: var(--sp-3) 0 0;
		padding: 0;
		font-size: var(--fs-1);
	}
	.counts li {
		display: flex;
		align-items: center;
		gap: var(--sp-2);
	}
	table {
		width: 100%;
		border-collapse: collapse;
		margin-top: var(--sp-3);
	}
	th {
		text-align: left;
		font-weight: 400;
		font-size: var(--fs-1);
		color: var(--text-3);
		padding-bottom: var(--sp-2);
		border-bottom: 1px solid var(--line);
	}
	td {
		padding: var(--sp-2) 0;
		border-bottom: 1px solid var(--line);
	}
	td + td,
	th + th {
		padding-left: var(--sp-4);
	}
	.right {
		text-align: right;
	}
	.late {
		color: var(--short);
	}
	.note {
		margin: 0;
		padding: var(--sp-4);
		color: var(--text-2);
	}
</style>
