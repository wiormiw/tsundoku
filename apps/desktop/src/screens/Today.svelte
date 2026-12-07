<script lang="ts">
	import { onMount } from 'svelte';
	import {
		commands,
		events,
		type GoalPage,
		type PendingRating,
		type TodayGoal,
	} from '../lib/bindings.ts';
	import { app } from '../lib/app.svelte.ts';
	import { describe } from '../lib/errors.ts';
	import { go, router } from '../lib/router.svelte.ts';
	import GoalToday from '../components/GoalToday.svelte';
	import HelpSheet from '../components/HelpSheet.svelte';
	import States from '../components/States.svelte';

	let goals = $state<TodayGoal[] | null>(null);
	let pages = $state<Record<string, GoalPage | null>>({});
	let ratings = $state<PendingRating[]>([]);
	let error = $state('');

	async function load() {
		const [today, pending] = await Promise.all([commands.today(), commands.pendingRatings()]);
		if (today.status === 'error') {
			error = describe(today.error);
			return;
		}
		const details = await Promise.all(today.data.map((g) => commands.goalDetail(g.goalId)));
		pages = Object.fromEntries(
			today.data.map((g, i) => {
				const d = details[i];
				return [g.goalId, d?.status === 'ok' ? d.data : null];
			}),
		);
		ratings = pending.status === 'ok' ? pending.data : [];
		// Goals waiting for their verdict come first.
		goals = [...today.data].sort(
			(a, b) => Number(b.phase === 'retrospective') - Number(a.phase === 'retrospective'),
		);
		error = '';
	}

	$effect(() => {
		void app.revision;
		void load();
	});

	// The trial lines read the last trial record fetched for each goal: fetch fresh ones when Today
	// opens and when an attempt moves, then read Today again. Offline, the cached lines stay.
	async function refreshTrials() {
		const ids = goals?.map((g) => g.goalId) ?? [];
		const fetched = await Promise.all(ids.map((id) => commands.trialRecord(crypto.randomUUID(), id)));
		if (!fetched.some((f) => f.status === 'ok' && !f.data.cached)) return;
		await load();
	}
	let refreshed = false;
	$effect(() => {
		if (goals && !refreshed) {
			refreshed = true;
			void refreshTrials();
		}
	});
	onMount(() => {
		const stop = events.trialUpdated.listen(() => void refreshTrials());
		return () => void stop.then((unlisten) => unlisten());
	});

	// The quick-log window opens "I'm stuck" here: `#/today?goal=…&activity=…`.
	const helpFor = $derived.by(() => {
		const { goal, activity } = router.route.params;
		const found = goals?.find((g) => g.goalId === goal)?.activities.find((a) => a.activityId === activity);
		return goal && found ? { goal, activity: found.activityId, name: found.name } : null;
	});

	const view = $derived(error ? 'error' : goals === null ? 'loading' : goals.length === 0 ? 'empty' : 'full');
	const dateLine = new Intl.DateTimeFormat('en-GB', {
		weekday: 'long',
		day: 'numeric',
		month: 'long',
	}).format(new Date());
</script>

<div class="today enter">
	<header>
		<h1>Today</h1>
		<p class="secondary">{dateLine}</p>
	</header>

	<States state={view}>
		{#snippet loading()}
			<div class="skeletons">
				{#each [0, 1] as i (i)}
					<div class="skeleton block"></div>
				{/each}
			</div>
		{/snippet}
		{#snippet empty()}
			<div class="empty panel">
				<h2>No goal running</h2>
				<p class="secondary">A goal turns into a little to do every day. Start one and it shows up here</p>
				<a class="btn primary" href="#/goals/new">Create a goal</a>
			</div>
		{/snippet}
		{#snippet error()}
			<div class="empty panel">
				<p>Today could not be read: {error}</p>
				<button class="btn" onclick={load}>Try again</button>
			</div>
		{/snippet}

		<div class="goals">
			{#each goals ?? [] as goal (goal.goalId)}
				<GoalToday
					today={goal}
					page={pages[goal.goalId] ?? null}
					ratings={ratings.filter((r) => r.goalId === goal.goalId)}
					voice={app.settings.coachVoice}
				/>
			{/each}
		</div>
	</States>
	{#if helpFor}
		<HelpSheet goalId={helpFor.goal} activityId={helpFor.activity} name={helpFor.name} onclose={() => go('/today')} />
	{/if}
</div>

<style>
	.today {
		display: grid;
		gap: var(--sp-7);
	}
	header {
		display: grid;
		gap: var(--sp-1);
	}
	.goals {
		display: grid;
		gap: var(--sp-8);
	}
	.skeletons {
		display: grid;
		gap: var(--sp-6);
	}
	.block {
		height: 180px;
	}
	.empty {
		display: grid;
		justify-items: start;
		gap: var(--sp-3);
		padding: var(--sp-6);
		max-width: 520px;
	}
	.btn.primary {
		text-decoration: none;
	}
</style>
