<script lang="ts">
	// Four steps: the goal, how to plan it, the plan, the review. The goal exists from step 1 on
	// (drafting), so leaving keeps it and the goals list reopens it here.
	import { onMount } from 'svelte';
	import Plus from '@lucide/svelte/icons/plus';
	import X from '@lucide/svelte/icons/x';
	import { commands, type DraftView, type GoalInfo } from '../lib/bindings.ts';
	import {
		areasLeft,
		asCurriculum,
		blankMilestone,
		localIssues,
		type Curriculum,
		type Issue,
	} from '../lib/curriculum.ts';
	import { describe } from '../lib/errors.ts';
	import { withRequest } from '../lib/request.ts';
	import { go, router } from '../lib/router.svelte.ts';
	import CurriculumEditor from '../components/CurriculumEditor.svelte';
	import DraftWait from '../components/DraftWait.svelte';

	type Step = 1 | 2 | 'wait' | 3 | 4;
	const DRAFT_ERRORS: Record<string, string> = {
		ai_unavailable: 'The planner is not available right now',
		no_transcript: 'The video has no speech the planner could read',
		invalid_plan: 'The planner wrote a plan that did not pass the checks',
	};

	let step = $state<Step>(1);
	let goal = $state<GoalInfo | null>(null);
	let plan = $state<Curriculum>({ areas: [] });
	let serverIssues = $state<Issue[]>([]);
	let error = $state('');
	let busy = $state(false);
	let llmEnabled = $state(false);
	let resuming = $state(false);
	// Areas a new goal may still take (the API allows three open across goals).
	let left = $state(3);

	// Step 1
	let title = $state('');
	let areaNames = $state(['']);
	let range = $state(90);
	let startDate = $state(new Date().toLocaleDateString('sv'));
	let offlineCap = $state<number | null>(null);
	// Step 2
	let instructions = $state('');
	let videoUrl = $state('');

	const controller = new AbortController();
	const call = <T,>(run: (id: string) => Promise<T>) => withRequest(run, controller.signal);

	onMount(() => {
		void call((id) => commands.accountSettings(id)).then((answer) => {
			llmEnabled = answer.status === 'ok' && answer.data.llmEnabled;
		});
		void commands.goalPages().then((answer) => {
			if (answer.status === 'ok') left = areasLeft(answer.data.map((p) => p.goal));
		});
		const resume = router.route.params.goal;
		if (resume) void reopen(resume);
		return () => controller.abort();
	});

	function blankPlan(info: GoalInfo): Curriculum {
		return {
			areas: info.areas.map((a) => ({
				id: a.id,
				name: a.name,
				milestones: [{ ...blankMilestone(), days: info.rangeActiveDays }],
			})),
		};
	}

	async function reopen(goalId: string) {
		resuming = true;
		const page = await commands.goalDetail(goalId);
		if (page.status === 'error' || !page.data) {
			resuming = false;
			error = page.status === 'error' ? describe(page.error) : 'This goal is not on this device yet';
			return;
		}
		if (page.data.goal.status !== 'drafting') return go(`#/goals/${goalId}/plan`);
		goal = page.data.goal;
		plan = blankPlan(goal);
		const draft = await call((id) => commands.draft(id, goalId));
		resuming = false;
		if (draft.status === 'ok' && draft.data?.state === 'requested') step = 'wait';
		else if (draft.status === 'ok' && draft.data) drafted(draft.data);
		else step = 2;
	}

	async function create(event: SubmitEvent) {
		event.preventDefault();
		const names = areaNames.map((n) => n.trim()).filter(Boolean);
		if (!title.trim() || names.length === 0) {
			error = 'Name the goal and at least one area';
			return;
		}
		busy = true;
		error = '';
		const answer = await call((id) =>
			commands.createGoal(id, {
				title: title.trim(),
				areas: names.map((name) => ({ name })),
				rangeActiveDays: range,
				startDate,
				offlineCapPerMonth: offlineCap || null,
			}),
		);
		busy = false;
		if (answer.status === 'error') return void (error = describe(answer.error));
		goal = answer.data;
		plan = blankPlan(goal);
		history.replaceState(null, '', `#/goals/new?goal=${goal.id}`);
		step = 2;
	}

	async function askPlanner(event: SubmitEvent) {
		event.preventDefault();
		if (!goal) return;
		const goalId = goal.id;
		busy = true;
		error = '';
		const answer = await call((id) =>
			commands.requestDraft(id, goalId, {
				instructions: instructions.trim() || null,
				videoUrl: videoUrl.trim() || null,
			}),
		);
		busy = false;
		if (answer.status === 'error') error = describe(answer.error);
		else step = 'wait';
	}

	function drafted(draft: DraftView) {
		const proposal = asCurriculum(draft.proposal);
		if (draft.state === 'proposed' && proposal) {
			plan = proposal;
			serverIssues = [];
			step = 3;
		} else {
			error = DRAFT_ERRORS[draft.error ?? ''] ?? 'The planner could not draft a plan';
			step = 2;
		}
	}

	// Local issues show once Review is pressed, not on fields nobody has filled yet.
	let checked = $state(false);
	const local = $derived(localIssues(plan));
	const issues = $derived([...(checked ? local : []), ...serverIssues]);

	function review() {
		checked = true;
		if (local.length > 0) return;
		serverIssues = [];
		step = 4;
	}
	const covered = $derived(
		plan.areas.map((a) => ({ area: a, days: a.milestones.reduce((s, m) => s + (m.days || 0), 0) })),
	);

	async function approve() {
		if (!goal) return;
		const goalId = goal.id;
		busy = true;
		error = '';
		const answer = await call((id) => commands.approvePlan(id, goalId, { curriculum: plan }));
		busy = false;
		if (answer.status === 'ok') return go(`#/goals/${goalId}/plan`);
		if (answer.error.kind === 'api' && answer.error.issues.length > 0) {
			serverIssues = answer.error.issues;
			step = 3;
		} else error = describe(answer.error);
	}

	const stepNumber = $derived(step === 'wait' ? 2 : step);
</script>

<div class="wizard enter">
	<header>
		<p class="muted">Step <span class="num">{stepNumber}</span> of <span class="num">4</span></p>
		<h1>{goal ? goal.title : 'A new goal'}</h1>
	</header>

	{#if resuming}
		<div class="skeleton" style:height="160px"></div>
	{:else if step === 1 && left === 0}
		<p class="secondary">Your goals hold all three areas. A goal frees its areas when it ends</p>
		<a class="btn" href="#/goals">Back to goals</a>
	{:else if step === 1}
		<form class="form" onsubmit={create}>
			<label class="stack">
				<span class="label">What do you want to become or reach</span>
				<input class="field" bind:value={title} placeholder="A backend engineer who ships" required />
			</label>
			<fieldset class="stack">
				<legend class="label">Areas, {left === 1 ? 'one' : `one to ${left}`}</legend>
				{#each areaNames as _, i (i)}
					<div class="area">
						<input class="field" aria-label="Area {i + 1}" bind:value={areaNames[i]} placeholder="Databases" />
						{#if areaNames.length > 1}
							<button type="button" class="btn quiet small" aria-label="Remove area {i + 1}" onclick={() => areaNames.splice(i, 1)}><X size={16} strokeWidth={1.5} /></button>
						{/if}
					</div>
				{/each}
				{#if areaNames.length < left}
					<button type="button" class="btn quiet small add" onclick={() => areaNames.push('')}><Plus size={16} strokeWidth={1.5} /> Add an area</button>
				{/if}
			</fieldset>
			<div class="pair">
				<label class="stack">
					<span class="label">Active days</span>
					<input class="field num" type="number" min="7" max="365" step="1" bind:value={range} required />
				</label>
				<label class="stack">
					<span class="label">Starts</span>
					<input class="field num" type="date" bind:value={startDate} required />
				</label>
				<label class="stack">
					<span class="label">Offline days a month (optional)</span>
					<input class="field num" type="number" min="0" max="31" step="1" bind:value={offlineCap} />
				</label>
			</div>
			{#if error}<p class="issue" role="alert">{error}</p>{/if}
			<div class="actions">
				<button class="btn primary" disabled={busy}>Continue</button>
				<a class="btn quiet" href="#/goals">Cancel</a>
			</div>
		</form>
	{:else if step === 2}
		<div class="choices">
			{#if llmEnabled}
				<form class="panel choice" onsubmit={askPlanner}>
					<h2>Plan with AI</h2>
					<label class="stack">
						<span class="label">What the planner should know (optional)</span>
						<textarea class="field" maxlength="2000" rows="4" bind:value={instructions} placeholder="I have an hour on weekdays and know SQL basics"></textarea>
					</label>
					<label class="stack">
						<span class="label">A video to learn from (optional)</span>
						<input class="field" type="url" bind:value={videoUrl} placeholder="https://" />
					</label>
					<button class="btn primary" disabled={busy}>Draft a plan</button>
				</form>
			{/if}
			<div class="panel choice">
				<h2>Write it by hand</h2>
				<p class="secondary">Split each area into milestones, then give each a daily floor</p>
				<button class="btn" class:primary={!llmEnabled} onclick={() => (step = 3)}>Write the plan</button>
			</div>
		</div>
		{#if error}<p class="issue" role="alert">{error}</p>{/if}
	{:else if step === 'wait' && goal}
		<DraftWait goalId={goal.id} ondone={drafted} oncancel={() => (step = 2)} />
	{:else if step === 3 && goal}
		<CurriculumEditor bind:plan {issues} range={goal.rangeActiveDays} />
		<div class="actions">
			<button class="btn primary" onclick={review}>Review</button>
			{#if checked && local.length > 0}
				<p class="issue" role="alert">{local.length} {local.length === 1 ? 'thing needs' : 'things need'} fixing above</p>
			{/if}
			<button class="btn quiet" onclick={() => (step = 2)}>Back</button>
		</div>
	{:else if step === 4 && goal}
		<table class="review">
			<thead>
				<tr><th scope="col">Area</th><th scope="col" class="right">Milestones</th><th scope="col" class="right">Active days</th></tr>
			</thead>
			<tbody>
				{#each covered as { area, days } (area.id)}
					<tr>
						<td>{area.name}</td>
						<td class="num right">{area.milestones.length}</td>
						<td class="num right" class:short={days < goal.rangeActiveDays}>{days} of {goal.rangeActiveDays}</td>
					</tr>
				{/each}
			</tbody>
		</table>
		<p class="secondary">Once approved, the plan starts on its start date. Changing it later is a revision</p>
		{#if error}<p class="issue" role="alert">{error}</p>{/if}
		<div class="actions">
			<button class="btn primary" disabled={busy} onclick={approve}>Approve plan</button>
			<button class="btn quiet" onclick={() => (step = 3)}>Back to the plan</button>
		</div>
	{/if}
</div>

<style>
	.wizard {
		display: grid;
		gap: var(--sp-6);
		max-width: 880px;
	}
	header p,
	h1,
	h2 {
		margin: 0;
	}
	.form {
		display: grid;
		gap: var(--sp-5);
		max-width: 560px;
	}
	.stack {
		display: grid;
		gap: var(--sp-2);
		border: 0;
		margin: 0;
		padding: 0;
	}
	.area {
		display: flex;
		gap: var(--sp-2);
	}
	.area input {
		flex: 1;
	}
	.add {
		justify-self: start;
		gap: var(--sp-2);
	}
	legend {
		padding: 0;
	}
	.pair {
		display: grid;
		align-items: end;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: var(--sp-4);
	}
	.actions {
		display: flex;
		align-items: center;
		gap: var(--sp-2);
	}
	.actions a {
		text-decoration: none;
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
	.choice label,
	.choice textarea {
		width: 100%;
	}
	.choice p {
		margin: 0;
	}
	.review {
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
		padding: var(--sp-3) 0;
		border-bottom: 1px solid var(--line);
	}
	.right {
		text-align: right;
	}
	.short {
		color: var(--short);
	}
	.issue {
		margin: 0;
	}
</style>
