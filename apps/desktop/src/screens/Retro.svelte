<script lang="ts">
	// The goal's end: what happened, then prolong it (with a longer plan when the current one stops
	// short) or end it for good.
	import { onMount } from 'svelte';
	import { commands, type DraftView, type GoalPage, type RetrospectiveView } from '../lib/bindings.ts';
	import { asCurriculum, localIssues, type Curriculum, type Issue } from '../lib/curriculum.ts';
	import { describe } from '../lib/errors.ts';
	import { amount, shortDate } from '../lib/format.ts';
	import { withRequest } from '../lib/request.ts';
	import { go, router } from '../lib/router.svelte.ts';
	import CurriculumEditor from '../components/CurriculumEditor.svelte';
	import DraftWait from '../components/DraftWait.svelte';
	import StatusMark from '../components/StatusMark.svelte';

	const id = router.route.params.id ?? '';
	type Step = 'look' | 'wait' | 'edit';

	let page = $state<GoalPage | null>(null);
	let retro = $state<RetrospectiveView | null>(null);
	let step = $state<Step>('look');
	let extra = $state(30);
	let plan = $state<Curriculum>({ areas: [] });
	let llmEnabled = $state(false);
	let serverIssues = $state<Issue[]>([]);
	let checked = $state(false);
	let error = $state('');
	let busy = $state(false);
	let confirm = $state<HTMLDialogElement>();

	const controller = new AbortController();
	const call = <T,>(run: (rid: string) => Promise<T>) => withRequest(run, controller.signal);

	onMount(() => {
		void commands.goalDetail(id).then((a) => {
			if (a.status === 'ok') page = a.data;
		});
		void call((rid) => commands.retrospective(rid, id)).then((a) => {
			if (a.status === 'ok') retro = a.data;
			else if (a.error.kind !== 'cancelled') error = describe(a.error);
		});
		void call((rid) => commands.accountSettings(rid)).then((a) => {
			llmEnabled = a.status === 'ok' && a.data.llmEnabled;
		});
		return () => controller.abort();
	});

	const current = $derived(asCurriculum(page?.plan));
	const newRange = $derived((page?.goal.rangeActiveDays ?? 0) + (extra || 0));
	// The plan already reaches the longer range when every area's milestones cover it.
	const reaches = $derived(
		current?.areas.every((a) => a.milestones.reduce((s, m) => s + m.days, 0) >= newRange) ?? false,
	);
	const extraOk = $derived(Number.isInteger(extra) && extra >= 1);
	const local = $derived(localIssues(plan));
	const issues = $derived([...(checked ? local : []), ...serverIssues]);
	const STATUSES = ['met', 'short', 'missed', 'offline', 'skipped'];

	async function prolong(curriculum: Curriculum | null) {
		busy = true;
		error = '';
		const answer = await call((rid) =>
			commands.prolongGoal(rid, id, { extraActiveDays: extra, curriculum }),
		);
		busy = false;
		if (answer.status === 'ok') return go(`#/goals/${id}/plan`);
		if (answer.error.kind === 'api' && answer.error.issues.length > 0) {
			serverIssues = answer.error.issues;
			if (step !== 'edit') editByHand();
		} else error = describe(answer.error);
	}

	function editByHand() {
		if (current) plan = $state.snapshot(current);
		step = 'edit';
	}

	async function askPlanner() {
		busy = true;
		error = '';
		const answer = await call((rid) => commands.requestDraft(rid, id, { extraActiveDays: extra }));
		busy = false;
		if (answer.status === 'error') error = describe(answer.error);
		else step = 'wait';
	}

	function drafted(draft: DraftView) {
		const proposal = asCurriculum(draft.proposal);
		if (draft.state === 'proposed' && proposal) {
			plan = proposal;
			step = 'edit';
		} else {
			error = 'The planner could not lengthen the plan. Edit it by hand, or try again';
			step = 'look';
		}
	}

	function submitEdited() {
		checked = true;
		if (local.length === 0) void prolong(plan);
	}

	async function end() {
		confirm?.close();
		busy = true;
		const answer = await call((rid) => commands.endGoal(rid, id));
		busy = false;
		if (answer.status === 'ok') go('#/goals');
		else error = describe(answer.error);
	}
</script>

<div class="retro enter">
	<header>
		<p class="muted"><a href="#/goals/{id}/stats">{page?.goal.title ?? 'Goal'}</a></p>
		<h1>Retrospective</h1>
	</header>

	{#if step === 'look'}
		{#if retro}
			<div class="figures">
				<p class="big">
					<span class="num">{retro.activeDaysUsed}</span> <span class="muted">of <span class="num">{retro.activeDaysTotal}</span> active days</span>
				</p>
				<ul class="counts">
					{#each STATUSES.filter((s) => retro?.days[s]) as status (status)}
						<li><StatusMark {status} /> <span class="num">{retro.days[status]}</span></li>
					{/each}
				</ul>
				<p class="muted">Planned end <span class="num">{shortDate(retro.endDate)}</span></p>
			</div>

			<table>
				<thead><tr><th scope="col">Activity</th><th scope="col" class="right">Done</th><th scope="col" class="right">Days logged</th></tr></thead>
				<tbody>
					{#each retro.activities as a (a.activityId)}
						<tr><td>{a.name}</td><td class="num right">{amount(a.amount, a.unit)}</td><td class="num right">{a.days}</td></tr>
					{/each}
				</tbody>
			</table>
			{#if retro.debt.length > 0 || retro.bankruptcies.length > 0}
				<p class="secondary">
					{retro.debt.length} {retro.debt.length === 1 ? 'activity ends' : 'activities end'} with debt;
					{retro.bankruptcies.length} {retro.bankruptcies.length === 1 ? 'bankruptcy' : 'bankruptcies'} along the way
				</p>
			{/if}
		{:else if !error}
			<div class="skeleton" style:height="200px"></div>
		{/if}

		<div class="choices">
			<section class="panel choice">
				<h2>Prolong</h2>
				<label class="stack">
					<span class="label">More active days</span>
					<input class="field num" type="number" min="1" step="1" bind:value={extra} />
				</label>
				{#if !extraOk}
					<p class="muted">A whole number of days, at least 1</p>
				{:else if reaches}
					<p class="secondary">The plan already reaches day <span class="num">{newRange}</span></p>
					<button class="btn primary" disabled={busy} onclick={() => prolong(null)}>Prolong by {extra} days</button>
				{:else}
					<p class="secondary">The plan stops short of day <span class="num">{newRange}</span>; lengthen it</p>
					<div class="actions">
						{#if llmEnabled}<button class="btn primary" disabled={busy} onclick={askPlanner}>Lengthen with AI</button>{/if}
						<button class="btn" class:primary={!llmEnabled} onclick={editByHand}>Lengthen by hand</button>
					</div>
				{/if}
			</section>
			<section class="panel choice">
				<h2>End the goal</h2>
				<p class="secondary">It stays in your goals with its record. Nothing more is asked of it</p>
				<button class="btn" disabled={busy} onclick={() => confirm?.showModal()}>End the goal</button>
			</section>
		</div>
		{#if error}<p class="issue" role="alert">{error}</p>{/if}
	{:else if step === 'wait'}
		<DraftWait goalId={id} ondone={drafted} oncancel={() => (step = 'look')} />
	{:else}
		<CurriculumEditor bind:plan {issues} range={newRange} />
		{#if error}<p class="issue" role="alert">{error}</p>{/if}
		<div class="actions">
			<button class="btn primary" disabled={busy} onclick={submitEdited}>Prolong by {extra} days</button>
			<button class="btn quiet" onclick={() => ((step = 'look'), (serverIssues = []))}>Back</button>
			{#if checked && local.length > 0}<p class="issue" role="alert">{local.length} to fix above</p>{/if}
		</div>
	{/if}
</div>

<dialog bind:this={confirm} aria-labelledby="end-title" class="panel">
	<h2 id="end-title">End {page?.goal.title ?? 'this goal'}?</h2>
	<p class="secondary">An ended goal cannot be prolonged</p>
	<div class="actions">
		<button class="btn primary" onclick={end}>End the goal</button>
		<button class="btn quiet" onclick={() => confirm?.close()}>Keep it</button>
	</div>
</dialog>

<style>
	.retro {
		display: grid;
		gap: var(--sp-6);
		max-width: 880px;
	}
	header p,
	h1,
	h2,
	p {
		margin: 0;
	}
	header a {
		color: inherit;
	}
	.figures {
		display: grid;
		gap: var(--sp-3);
	}
	.big {
		font-size: var(--fs-6);
	}
	.big .muted {
		font-size: var(--fs-3);
	}
	.counts {
		list-style: none;
		display: flex;
		gap: var(--sp-5);
		margin: 0;
		padding: 0;
	}
	.counts li {
		display: flex;
		align-items: center;
		gap: var(--sp-2);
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
		padding-bottom: var(--sp-2);
		border-bottom: 1px solid var(--line);
	}
	td {
		padding: var(--sp-2) 0;
		border-bottom: 1px solid var(--line);
	}
	.right {
		text-align: right;
	}
	.choices {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
		gap: var(--sp-4);
		align-items: start;
	}
	.choice {
		display: grid;
		gap: var(--sp-4);
		justify-items: start;
		padding: var(--sp-6);
	}
	.stack {
		display: grid;
		gap: var(--sp-2);
	}
	.stack input {
		width: 120px;
	}
	.actions {
		display: flex;
		align-items: center;
		gap: var(--sp-2);
	}
	dialog {
		padding: var(--sp-6);
		color: var(--text);
		display: none;
		gap: var(--sp-4);
		max-width: 420px;
	}
	dialog[open] {
		display: grid;
	}
	dialog::backdrop {
		background: color-mix(in oklab, var(--bg) 70%, transparent);
	}
</style>
