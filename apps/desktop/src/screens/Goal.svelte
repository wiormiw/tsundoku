<script lang="ts">
	import { commands, type GoalPage } from '../lib/bindings.ts';
	import { app } from '../lib/app.svelte.ts';
	import { asCurriculum } from '../lib/curriculum.ts';
	import { describe } from '../lib/errors.ts';
	import { shortDate } from '../lib/format.ts';
	import { router } from '../lib/router.svelte.ts';
	import Calendar from '../components/Calendar.svelte';
	import PlanView from '../components/PlanView.svelte';
	import States from '../components/States.svelte';
	import Stats from '../components/Stats.svelte';
	import Trials from '../components/Trials.svelte';

	const id = $derived(router.route.params.id ?? '');
	const tab = $derived(router.route.name.replace('goal.', ''));

	let page = $state<GoalPage | null | undefined>(undefined);
	let error = $state('');

	async function load(goalId: string) {
		const answer = await commands.goalDetail(goalId);
		if (answer.status === 'error') error = describe(answer.error);
		else {
			page = answer.data;
			error = '';
		}
	}

	$effect(() => {
		void app.revision;
		void load(id);
	});

	const plan = $derived(asCurriculum(page?.plan));
	const view = $derived(
		error ? 'error' : page === undefined ? 'loading' : page === null ? 'empty' : 'full',
	);
	const TABS = [
		['plan', 'Plan'],
		['calendar', 'Calendar'],
		['stats', 'Stats'],
		['trials', 'Trials'],
	] as const;
</script>

<div class="goal enter">
	<States state={view}>
		{#snippet loading()}
			<div class="skeleton" style:height="200px"></div>
		{/snippet}
		{#snippet empty()}
			<div class="panel note">
				<p>This goal is not on this device yet. It arrives with the next sync</p>
				<a class="btn" href="#/goals">All goals</a>
			</div>
		{/snippet}
		{#snippet error()}
			<div class="panel note">
				<p>The goal could not be read: {error}</p>
				<button class="btn" onclick={() => load(id)}>Try again</button>
			</div>
		{/snippet}

		{#if page}
			<header>
				<div>
					<h1>{page.goal.title}</h1>
					{#if page.state}
						<p class="muted">
							Day <span class="num">{Math.min(page.state.activeDaysUsed + 1, page.state.activeDaysTotal)}</span>
							of <span class="num">{page.state.activeDaysTotal}</span>, ends
							<span class="num">{shortDate(page.state.endDate)}</span>
						</p>
					{/if}
				</div>
				<div class="actions">
					{#if page.goal.status === 'retrospective'}
						<a class="btn primary" href="#/goals/{id}/retro">Write the retrospective</a>
					{:else if page.goal.status === 'running'}
						<a class="btn" href="#/goals/{id}/revise">Request a revision</a>
					{/if}
				</div>
			</header>

			<nav aria-label="Goal">
				{#each TABS as [key, label] (key)}
					<a href="#/goals/{id}/{key}" aria-current={tab === key ? 'page' : undefined}>{label}</a>
				{/each}
			</nav>

			{#if tab === 'calendar'}
				{#if page.state}
					<Calendar goalId={id} state={page.state} />
				{:else}
					<p class="muted">The calendar starts once the plan is approved and synced</p>
				{/if}
			{:else if tab === 'stats'}
				{#if page.state}
					<Stats goalId={id} state={page.state} {plan} />
				{:else}
					<p class="muted">Stats start after the first closed day</p>
				{/if}
			{:else if tab === 'trials'}
				<Trials goalId={id} />
			{:else if plan}
				<PlanView {plan} used={page.state?.activeDaysUsed ?? 0} />
			{:else}
				<p class="muted">No approved plan yet</p>
			{/if}
		{/if}
	</States>
</div>

<style>
	.goal {
		display: grid;
		gap: var(--sp-6);
	}
	header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--sp-5);
	}
	h1 {
		margin: 0 0 var(--sp-1);
	}
	header p {
		margin: 0;
	}
	.actions .btn {
		text-decoration: none;
	}
	nav {
		display: flex;
		gap: var(--sp-5);
		border-bottom: 1px solid var(--line);
	}
	nav a {
		padding: var(--sp-2) 0;
		color: var(--text-2);
		text-decoration: none;
		border-bottom: 2px solid transparent;
		margin-bottom: -1px;
		transition: color var(--dur-micro) var(--ease);
	}
	nav a:hover {
		color: var(--text);
	}
	nav a[aria-current='page'] {
		color: var(--text);
		border-bottom-color: var(--accent);
	}
	.note {
		display: grid;
		gap: var(--sp-3);
		justify-items: start;
		padding: var(--sp-6);
		max-width: 520px;
	}
	.note p {
		margin: 0;
	}
</style>
