<script lang="ts">
	import {
		commands,
		type CoachVoice,
		type GoalPage,
		type PendingRating,
		type TodayGoal,
	} from '../lib/bindings.ts';
	import { say } from '../lib/copy.ts';
	import { describe } from '../lib/errors.ts';
	import { amount, shortDate } from '../lib/format.ts';
	import { addDays, pace as forecast } from '../lib/pace.ts';
	import ActivityRow from './ActivityRow.svelte';
	import HelpSheet from './HelpSheet.svelte';
	import PaceLine from './PaceLine.svelte';
	import RatingPrompt from './RatingPrompt.svelte';

	type Props = {
		today: TodayGoal;
		page: GoalPage | null;
		ratings: PendingRating[];
		voice: CoachVoice;
	};
	let { today, page, ratings, voice }: Props = $props();

	let markError = $state('');
	let stuck = $state<{ id: string; name: string } | null>(null);
	const view = $derived(page?.state ?? null);
	const pace = $derived(view && page ? forecast(page.goal, view) : null);
	const tomorrow = $derived(addDays(today.date, 1));
	const tomorrowOffline = $derived(view?.markedOffline.includes(tomorrow) ?? false);
	const month = $derived(view?.allowance.find((a) => a.month === today.date.slice(0, 7)));
	const names = $derived(new Map(today.activities.map((a) => [a.activityId, a])));
	const allMet = $derived(today.activities.length > 0 && today.activities.every((a) => a.done));

	const verdict = $derived.by(() => {
		if (!pace) return '';
		if (pace.kind === 'young') return say('pace.young', voice, { days: pace.daysUntilForecast });
		const vars = {
			days: Math.abs(pace.daysVsPlan),
			date: shortDate(pace.projectedEnd),
			planned: shortDate(pace.plannedEnd),
		};
		if (pace.daysVsPlan > 0) return say('pace.behind', voice, vars);
		if (pace.daysVsPlan < 0) return say('pace.ahead', voice, vars);
		return say('pace.onTrack', voice, vars);
	});

	async function markTomorrow(on: boolean) {
		markError = '';
		const answer = await commands.markOffline(today.goalId, tomorrow, on);
		if (answer.status === 'error') markError = describe(answer.error);
	}
</script>

<section class="goal" aria-labelledby="goal-{today.goalId}">
	<header>
		<h2 id="goal-{today.goalId}"><a href="#/goals/{today.goalId}/plan">{today.title}</a></h2>
		{#if view}
			<span class="muted"
				>Day <span class="num">{Math.min(view.activeDaysUsed + 1, view.activeDaysTotal)}</span> of
				<span class="num">{view.activeDaysTotal}</span></span
			>
		{/if}
	</header>

	{#if today.phase === 'retrospective'}
		<div class="retro panel">
			<p>{say('retro.due', voice)}</p>
			<a class="btn primary" href="#/goals/{today.goalId}/retro">Open the retrospective</a>
		</div>
	{:else}
		{#each ratings as rating (rating.areaId + rating.date)}
			<RatingPrompt {rating} {voice} />
		{/each}

		<div class="grid">
			<div class="work">
				{#if today.stale}
					<p class="secondary">Today's figures arrive with the next sync</p>
				{/if}
				{#if today.offlineToday}
					<p class="secondary">Today is offline. Nothing is asked of it</p>
				{:else}
					<ul class="activities">
						{#each today.activities as activity (activity.activityId)}
							<ActivityRow
								goalId={today.goalId}
								{activity}
								stale={today.stale}
								onstuck={() => (stuck = { id: activity.activityId, name: activity.name })}
							/>
						{/each}
					</ul>
					{#if allMet}<p class="met">{say('today.allMet', voice)}</p>{/if}
				{/if}

				{#if today.trials.length > 0}
					<ul class="trials">
						{#each today.trials as line (line.milestoneId)}
							<li class:due={line.kind === 'ready'}>
								<a href="#/goals/{today.goalId}/trials/{line.milestoneId}"
									>{say(line.kind === 'ready' ? 'trial.ready' : 'trial.notYet', voice, {
										milestone: line.title,
									})}</a
								>
							</li>
						{/each}
					</ul>
				{/if}

				{#if view && view.debt.length > 0}
					<ul class="debt">
						{#each view.debt as item (item.activityId)}
							{@const activity = names.get(item.activityId)}
							<li class:overdue={item.overdue}>
								{say(item.overdue ? 'debt.overdue' : 'debt.due', voice, {
									amount: amount(item.amount, activity?.unit ?? 'count'),
									activity: activity?.name ?? 'an activity',
								})}
							</li>
						{/each}
					</ul>
				{/if}

				<div class="tomorrow">
					{#if today.stale}
						<!-- "Tomorrow" is relative to stale figures: wait for today's -->
					{:else if tomorrowOffline}
						<span class="secondary">Tomorrow is marked offline</span>
						<button class="btn small quiet" onclick={() => markTomorrow(false)}>Undo</button>
					{:else}
						<button class="btn small" onclick={() => markTomorrow(true)}>Mark tomorrow offline</button>
					{/if}
					{#if month}
						<span class="muted count"
							><span class="num">{month.used}</span> of <span class="num">{month.cap}</span> offline days
							used this month</span
						>
					{/if}
				</div>
				{#if markError}<p class="issue">{markError}</p>{/if}
			</div>

			{#if view && pace && page}
				<aside class="pace panel" aria-label="Pace">
					<p class="verdict" class:behind={pace.kind === 'forecast' && pace.daysVsPlan > 0}>
						{verdict}
					</p>
					<PaceLine startDate={page.goal.startDate} state={view} {pace} />
				</aside>
			{/if}
		</div>
	{/if}
	{#if stuck}
		<HelpSheet goalId={today.goalId} activityId={stuck.id} name={stuck.name} onclose={() => (stuck = null)} />
	{/if}
</section>

<style>
	.goal {
		display: grid;
		gap: var(--sp-4);
	}
	header {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--sp-4);
	}
	h2 a {
		color: inherit;
		text-decoration: none;
	}
	h2 a:hover {
		text-decoration: underline;
		text-underline-offset: 0.2em;
		text-decoration-thickness: 1px;
	}
	.grid {
		display: grid;
		grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
		gap: var(--sp-6);
		align-items: start;
	}
	.activities {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		column-gap: var(--sp-5);
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.met {
		color: var(--met);
		padding-top: var(--sp-2);
	}
	.debt {
		list-style: none;
		margin: var(--sp-4) 0 0;
		padding: var(--sp-3) 0 0;
		border-top: 1px solid var(--line);
		display: grid;
		gap: var(--sp-1);
		font-size: var(--fs-1);
		color: var(--text-2);
	}
	.debt .overdue {
		color: var(--short);
	}
	.trials {
		list-style: none;
		margin: var(--sp-4) 0 0;
		padding: var(--sp-3) 0 0;
		border-top: 1px solid var(--line);
		display: grid;
		gap: var(--sp-1);
		font-size: var(--fs-2);
	}
	.trials a {
		color: var(--text-2);
		text-underline-offset: 3px;
		text-decoration-color: var(--line-strong);
	}
	.trials .due a {
		color: var(--accent-ink);
	}
	.trials a:hover {
		color: var(--text);
	}
	.tomorrow {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-3);
		margin-top: var(--sp-5);
		font-size: var(--fs-1);
	}
	.tomorrow .count {
		margin-left: auto;
	}
	.pace {
		padding: var(--sp-5);
		display: grid;
		gap: var(--sp-4);
	}
	.verdict {
		font-size: var(--fs-2);
		line-height: 1.45;
	}
	.verdict.behind {
		color: var(--text);
	}
	.retro {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--sp-4);
		padding: var(--sp-4) var(--sp-5);
	}
	.btn.primary {
		text-decoration: none;
	}
	@media (max-width: 52rem) {
		.activities {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	@media (max-width: 60rem) {
		.grid {
			grid-template-columns: minmax(0, 1fr);
		}
	}
</style>
