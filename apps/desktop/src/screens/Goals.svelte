<script lang="ts">
	import { commands, type GoalPage } from '../lib/bindings.ts';
	import { app } from '../lib/app.svelte.ts';
	import { describe } from '../lib/errors.ts';
	import { areasLeft, MAX_GOAL_AREAS } from '../lib/curriculum.ts';
	import { shortDate } from '../lib/format.ts';
	import States from '../components/States.svelte';

	let pages = $state<GoalPage[] | null>(null);
	let error = $state('');

	async function load() {
		const answer = await commands.goalPages();
		if (answer.status === 'error') error = describe(answer.error);
		else {
			pages = answer.data;
			error = '';
		}
	}

	$effect(() => {
		void app.revision;
		void load();
	});

	const STATUS: Record<string, string> = {
		running: 'Running',
		retrospective: 'Retrospective due',
		ended: 'Ended',
	};

	function href(page: GoalPage): string {
		if (page.goal.status === 'drafting') return `#/goals/new?goal=${page.goal.id}`;
		if (page.goal.status === 'retrospective') return `#/goals/${page.goal.id}/retro`;
		return `#/goals/${page.goal.id}/plan`;
	}

	// The API refuses a goal past three open areas; say so here, not after the wizard.
	const full = $derived(pages !== null && areasLeft(pages.map((p) => p.goal)) === 0);

	const view = $derived(
		error ? 'error' : pages === null ? 'loading' : pages.length === 0 ? 'empty' : 'full',
	);
</script>

<div class="goals enter">
	<header>
		<h1>Goals</h1>
		{#if full}
			<button class="btn primary" disabled aria-describedby="goals-full">Create a goal</button>
		{:else}
			<a class="btn primary" href="#/goals/new">Create a goal</a>
		{/if}
	</header>
	{#if full}
		<p id="goals-full" class="secondary full-note">
			Your goals hold all {MAX_GOAL_AREAS} areas. A goal frees its areas when it ends
		</p>
	{/if}

	<States state={view}>
		{#snippet loading()}
			<div class="skeleton" style:height="160px"></div>
		{/snippet}
		{#snippet empty()}
			<div class="panel empty">
				<h2>No goals yet</h2>
				<p class="secondary">Name what you want, pick 1 to 3 areas, and let the plan turn it into days</p>
			</div>
		{/snippet}
		{#snippet error()}
			<div class="panel empty">
				<p>Goals could not be read: {error}</p>
				<button class="btn" onclick={load}>Try again</button>
			</div>
		{/snippet}

		<table>
			<thead>
				<tr>
					<th scope="col">Goal</th>
					<th scope="col">Status</th>
					<th scope="col" class="right">Progress</th>
					<th scope="col" class="right">Ends</th>
				</tr>
			</thead>
			<tbody>
				{#each pages ?? [] as page (page.goal.id)}
					<tr>
						<td>
							<a href={href(page)}>{page.goal.title}</a>
							<span class="areas">{page.goal.areas.map((a) => a.name).join(', ')}</span>
						</td>
						<td class:due={page.goal.status === 'retrospective'}>
							{#if page.goal.status === 'drafting'}
								<a class="continue" href={href(page)}>Continue setup</a>
							{:else}
								{STATUS[page.goal.status] ?? page.goal.status}
							{/if}
						</td>
						<td class="right num">
							{#if page.state}
								{page.state.activeDaysUsed} / {page.state.activeDaysTotal}
							{:else}
								<span class="muted">0 / {page.goal.rangeActiveDays}</span>
							{/if}
						</td>
						<td class="right num">{page.state ? shortDate(page.state.endDate) : ''}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</States>
</div>

<style>
	.goals {
		display: grid;
		gap: var(--sp-6);
	}
	.full-note {
		margin: calc(-1 * var(--sp-4)) 0 0;
		text-align: right;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.btn.primary {
		text-decoration: none;
	}
	table {
		width: 100%;
		border-collapse: collapse;
	}
	th {
		text-align: left;
		font-weight: 400;
		font-size: var(--fs-1);
		color: var(--text-3);
		padding: 0 var(--sp-3) var(--sp-2);
		border-bottom: 1px solid var(--line);
	}
	td {
		padding: var(--sp-3);
		border-bottom: 1px solid var(--line);
		vertical-align: baseline;
	}
	th:first-child,
	td:first-child {
		padding-left: 0;
	}
	th:last-child,
	td:last-child {
		padding-right: 0;
	}
	tbody tr {
		transition: background-color var(--dur-micro) var(--ease);
	}
	tbody tr:hover {
		background: color-mix(in oklab, transparent, var(--text) 3%);
	}
	td a {
		color: var(--text);
		font-weight: 500;
		text-decoration: none;
	}
	td a:hover {
		text-decoration: underline;
		text-underline-offset: 0.2em;
		text-decoration-thickness: 1px;
	}
	td a.continue {
		color: var(--accent-ink);
		font-weight: 400;
	}
	.areas {
		display: block;
		font-size: var(--fs-1);
		color: var(--text-3);
	}
	.right {
		text-align: right;
	}
	.due {
		color: var(--accent-ink);
	}
	.empty {
		display: grid;
		gap: var(--sp-3);
		justify-items: start;
		padding: var(--sp-6);
		max-width: 520px;
	}
</style>
