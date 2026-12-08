<script lang="ts">
	import { commands, type GoalPage } from '../lib/bindings.ts';
	import { app } from '../lib/app.svelte.ts';
	import { asCurriculum } from '../lib/curriculum.ts';
	import { onDestroy } from 'svelte';
	import { describe } from '../lib/errors.ts';
	import { shortDate } from '../lib/format.ts';
	import { withRequest } from '../lib/request.ts';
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
	let renameDialog = $state<HTMLDialogElement>();
	let newTitle = $state('');
	let renameError = $state('');
	let renaming = $state(false);
	const controller = new AbortController();
	onDestroy(() => controller.abort());

	function openRename() {
		newTitle = page?.goal.title ?? '';
		renameError = '';
		renameDialog?.showModal();
	}

	async function rename(event: SubmitEvent) {
		event.preventDefault();
		renaming = true;
		const answer = await withRequest(
			(rid) => commands.renameGoal(rid, id, newTitle),
			controller.signal,
		);
		renaming = false;
		if (answer.status === 'error') {
			renameError = describe(answer.error);
			return;
		}
		// The sync it started brings the same title; show it now.
		if (page) page.goal.title = newTitle.trim();
		renameDialog?.close();
	}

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
					<button class="btn quiet" onclick={openRename}>Rename</button>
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

<dialog bind:this={renameDialog} aria-labelledby="rename-title" class="panel">
	<form onsubmit={rename}>
		<h2 id="rename-title">Rename the goal</h2>
		<input class="field" bind:value={newTitle} maxlength="200" required aria-label="Title" />
		{#if renameError}<p class="issue" role="alert">{renameError}</p>{/if}
		<div class="actions">
			<button class="btn primary" type="submit" disabled={renaming || !newTitle.trim()}>Rename</button>
			<button class="btn quiet" type="button" onclick={() => renameDialog?.close()}>Cancel</button>
		</div>
	</form>
</dialog>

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
	.actions {
		display: flex;
		gap: var(--sp-2);
	}
	dialog {
		padding: var(--sp-6);
		color: var(--text);
		width: min(420px, 90vw);
	}
	dialog::backdrop {
		background: color-mix(in oklab, var(--bg) 70%, transparent);
	}
	form {
		display: grid;
		gap: var(--sp-4);
	}
	h2,
	.issue {
		margin: 0;
	}
</style>
