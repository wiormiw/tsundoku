<script lang="ts">
	import { amount } from '../lib/format.ts';
	import { cadenceText, type Curriculum } from '../lib/curriculum.ts';
	import { EVIDENCE_LABEL } from '../lib/trial.ts';
	import MilestoneTrack from './MilestoneTrack.svelte';

	let { plan, used }: { plan: Curriculum; used: number } = $props();

	// Each milestone's active-day span, 1-based and inclusive.
	function spans(days: number[]): [number, number][] {
		let start = 1;
		return days.map((d) => {
			const span: [number, number] = [start, start + d - 1];
			start += d;
			return span;
		});
	}
</script>

<div class="plan">
	{#each plan.areas as area (area.id)}
		{@const ranges = spans(area.milestones.map((m) => m.days))}
		<section aria-labelledby="area-{area.id}">
			<h2 id="area-{area.id}">{area.name}</h2>
			<MilestoneTrack milestones={area.milestones} {used} />
			<ol>
				{#each area.milestones as milestone, i (milestone.id)}
					{@const [from, to] = ranges[i] ?? [0, 0]}
					<li class:current={used + 1 >= from && used + 1 <= to}>
						<div class="milestone">
							<h3>{milestone.title}</h3>
							<span class="muted num">days {from} to {to}</span>
						</div>
						<table>
							<tbody>
								{#each milestone.activities as activity (activity.id)}
									<tr>
										<td>{activity.name}</td>
										<td class="num right">{amount(activity.floor, activity.unit)}</td>
										<td class="num right muted">up to {amount(activity.stretch, activity.unit)}</td>
										<td class="right secondary">{cadenceText(activity.cadence)}</td>
									</tr>
								{/each}
							</tbody>
						</table>
						{#if milestone.trial}
							<div class="trial">
								<p>
									<span class="label">Trial</span>
									{milestone.trial.task}
								</p>
								<p class="muted">
									{EVIDENCE_LABEL[milestone.trial.evidence]}{#if milestone.trial.timeLimitMin}, <span class="num">{milestone.trial.timeLimitMin}</span> min{/if}.
									Shows: {milestone.trial.criteria.join('; ')}
								</p>
							</div>
						{/if}
					</li>
				{/each}
			</ol>
		</section>
	{/each}
</div>

<style>
	.plan {
		display: grid;
		gap: var(--sp-7);
	}
	ol {
		list-style: none;
		margin: var(--sp-4) 0 0;
		padding: 0;
		display: grid;
		gap: var(--sp-5);
	}
	.milestone {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--sp-4);
		margin-bottom: var(--sp-2);
	}
	h3 {
		font-size: var(--fs-3);
		font-weight: 500;
		margin: 0;
	}
	.current h3 {
		color: var(--accent-ink);
	}
	table {
		width: 100%;
		border-collapse: collapse;
		table-layout: fixed;
		font-size: var(--fs-2);
	}
	/* Fixed columns, so every milestone's figures line up under the one above. */
	td:nth-child(2),
	td:nth-child(3) {
		width: 9.5rem;
	}
	td:nth-child(4) {
		width: 8.5rem;
	}
	td {
		padding: var(--sp-2) 0;
		border-top: 1px solid var(--line);
	}
	td + td {
		padding-left: var(--sp-4);
	}
	.right {
		text-align: right;
		white-space: nowrap;
	}
	.trial {
		display: grid;
		gap: var(--sp-1);
		margin-top: var(--sp-3);
		font-size: var(--fs-2);
	}
	.trial p {
		margin: 0;
	}
	.trial .label {
		margin-right: var(--sp-2);
	}
</style>
