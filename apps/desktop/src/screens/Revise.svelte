<script lang="ts">
	// A revision: a proposal (from the planner or by hand), then its diff against the plan in force
	// with the change budget the engine enforces, then approve or discard.
	import { onMount } from 'svelte';
	import Minus from '@lucide/svelte/icons/minus';
	import PenLine from '@lucide/svelte/icons/pen-line';
	import Plus from '@lucide/svelte/icons/plus';
	import { commands, type DraftView, type GoalPage } from '../lib/bindings.ts';
	import { amount } from '../lib/format.ts';
	import {
		asCurriculum,
		cadenceText,
		localIssues,
		type Activity,
		type Curriculum,
		type Issue,
	} from '../lib/curriculum.ts';
	import { allowedChanges, revisionDiff, type ActivityChange } from '../lib/diff.ts';
	import { describe } from '../lib/errors.ts';
	import { withRequest } from '../lib/request.ts';
	import { go, router } from '../lib/router.svelte.ts';
	import CurriculumEditor from '../components/CurriculumEditor.svelte';
	import DraftWait from '../components/DraftWait.svelte';

	const id = router.route.params.id ?? '';
	type Step = 'choose' | 'wait' | 'edit' | 'diff';

	let page = $state<GoalPage | null>(null);
	let current = $state<Curriculum | null>(null);
	let proposal = $state<Curriculum>({ areas: [] });
	let step = $state<Step>('choose');
	let instructions = $state('');
	let llmEnabled = $state(false);
	let serverIssues = $state<Issue[]>([]);
	let checked = $state(false);
	let error = $state('');
	let busy = $state(false);

	const controller = new AbortController();
	const call = <T,>(run: (rid: string) => Promise<T>) => withRequest(run, controller.signal);

	onMount(() => {
		void (async () => {
			const answer = await commands.goalDetail(id);
			if (answer.status === 'error') return void (error = describe(answer.error));
			page = answer.data;
			current = asCurriculum(page?.plan);
			if (!current) error = 'This goal has no approved plan to revise';
		})();
		void call((rid) => commands.accountSettings(rid)).then((a) => {
			llmEnabled = a.status === 'ok' && a.data.llmEnabled;
		});
		return () => controller.abort();
	});

	const used = $derived(page?.state?.activeDaysUsed ?? 0);
	const local = $derived(localIssues(proposal));
	const issues = $derived([...(checked ? local : []), ...serverIssues]);
	const diff = $derived(current ? revisionDiff(current, proposal, used) : null);
	const allowed = $derived(diff ? allowedChanges(diff.remaining) : 0);
	const over = $derived(diff ? diff.changed > allowed : false);
	const byMilestone = $derived.by(() => {
		const groups = new Map<string, ActivityChange[]>();
		for (const change of diff?.changes ?? [])
			groups.set(change.milestone, [...(groups.get(change.milestone) ?? []), change]);
		return [...groups];
	});

	function editByHand() {
		if (!current) return;
		proposal = $state.snapshot(current);
		step = 'edit';
	}

	async function askPlanner(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		error = '';
		const answer = await call((rid) =>
			commands.requestDraft(rid, id, { instructions: instructions.trim() || null }),
		);
		busy = false;
		if (answer.status === 'error') error = describe(answer.error);
		else step = 'wait';
	}

	function drafted(draft: DraftView) {
		const plan = asCurriculum(draft.proposal);
		if (draft.state === 'proposed' && plan) {
			proposal = plan;
			step = 'diff';
		} else {
			error = 'The planner could not draft a revision. Edit by hand, or try again';
			step = 'choose';
		}
	}

	function review() {
		checked = true;
		if (local.length > 0) return;
		serverIssues = [];
		step = 'diff';
	}

	async function approve() {
		busy = true;
		error = '';
		const answer = await call((rid) => commands.revisePlan(rid, id, { curriculum: proposal }));
		busy = false;
		if (answer.status === 'ok') return go(`#/goals/${id}/plan`);
		if (answer.error.kind === 'api' && answer.error.issues.length > 0) {
			serverIssues = answer.error.issues;
			step = 'edit';
		} else error = describe(answer.error);
	}

	// What moved for a changed activity, as "floor 20 → 25".
	function fields(before: Activity, after: Activity): string[] {
		const out: string[] = [];
		if (before.name !== after.name) out.push(`name ${before.name} → ${after.name}`);
		if (before.floor !== after.floor)
			out.push(`floor ${amount(before.floor, before.unit)} → ${amount(after.floor, after.unit)}`);
		if (before.stretch !== after.stretch)
			out.push(`stretch ${amount(before.stretch, before.unit)} → ${amount(after.stretch, after.unit)}`);
		if (cadenceText(before.cadence) !== cadenceText(after.cadence))
			out.push(`${cadenceText(before.cadence)} → ${cadenceText(after.cadence)}`);
		if ((before.deliverable ?? '') !== (after.deliverable ?? '')) out.push('deliverable changed');
		return out.length ? out : ['its milestone moved or was resized'];
	}

	const KIND = { added: 'Added', removed: 'Removed', changed: 'Changed' } as const;
</script>

<div class="revise enter">
	<header>
		<p class="muted"><a href="#/goals/{id}/plan">{page?.goal.title ?? 'Goal'}</a></p>
		<h1>Request a revision</h1>
	</header>

	{#if !current}
		{#if error}<p class="issue" role="alert">{error}</p>{:else}<div class="skeleton" style:height="160px"></div>{/if}
	{:else if step === 'choose'}
		<p class="secondary">
			Milestones already behind you stay as they are. Up to 30% of what remains may change in one revision
		</p>
		<div class="choices">
			{#if llmEnabled}
				<form class="panel choice" onsubmit={askPlanner}>
					<h2>Ask AI for a revision</h2>
					<label class="stack">
						<span class="label">What should change</span>
						<textarea class="field" maxlength="2000" rows="4" bind:value={instructions} placeholder="Weekends are full now; move the coding to weekdays"></textarea>
					</label>
					<button class="btn primary" disabled={busy}>Draft a revision</button>
				</form>
			{/if}
			<div class="panel choice">
				<h2>Edit by hand</h2>
				<p class="secondary">Start from the plan in force and change what you need</p>
				<button class="btn" class:primary={!llmEnabled} onclick={editByHand}>Edit the plan</button>
			</div>
		</div>
		{#if error}<p class="issue" role="alert">{error}</p>{/if}
	{:else if step === 'wait'}
		<DraftWait goalId={id} ondone={drafted} oncancel={() => (step = 'choose')} />
	{:else if step === 'edit' && page}
		<CurriculumEditor bind:plan={proposal} {issues} range={page.goal.rangeActiveDays} />
		<div class="actions">
			<button class="btn primary" onclick={review}>See the changes</button>
			<button class="btn quiet" onclick={() => (step = 'choose')}>Discard</button>
			{#if checked && local.length > 0}<p class="issue" role="alert">{local.length} to fix above</p>{/if}
		</div>
	{:else if step === 'diff' && diff}
		<p class="budget" class:over>
			<span class="num">{diff.changed}</span> of <span class="num">{diff.remaining}</span> remaining
			activities change; at most <span class="num">{allowed}</span> may
		</p>
		{#if diff.changes.length === 0}
			<p class="muted">Nothing changes yet</p>
		{/if}
		{#each byMilestone as [milestone, changes] (milestone)}
			<section>
				<h2>{milestone}</h2>
				<ul>
					{#each changes as change (change.id)}
						{@const a = change.after ?? change.before}
						<li class={change.kind}>
							<span class="kind">
								{#if change.kind === 'added'}<Plus size={16} strokeWidth={1.5} />{:else if change.kind === 'removed'}<Minus size={16} strokeWidth={1.5} />{:else}<PenLine size={16} strokeWidth={1.5} />{/if}
								{KIND[change.kind]}
							</span>
							<span class="name">{a?.name}</span>
							<span class="detail">
								{#if change.kind === 'changed' && change.before && change.after}
									{fields(change.before, change.after).join(', ')}
								{:else if a}
									{amount(a.floor, a.unit)}, {cadenceText(a.cadence)}
								{/if}
							</span>
						</li>
					{/each}
				</ul>
			</section>
		{/each}
		{#if error}<p class="issue" role="alert">{error}</p>{/if}
		<div class="actions">
			<button class="btn primary" disabled={busy || over || diff.changed === 0} onclick={approve}>Approve the revision</button>
			<button class="btn" onclick={() => (step = 'edit')}>Edit</button>
			<button class="btn quiet" onclick={() => ((step = 'choose'), (serverIssues = []))}>Discard</button>
		</div>
		{#if over}<p class="issue">Too many changes at once. Keep the rest for a later revision</p>{/if}
	{/if}
</div>

<style>
	.revise {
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
		width: 100%;
	}
	.actions {
		display: flex;
		align-items: center;
		gap: var(--sp-2);
	}
	.budget {
		font-size: var(--fs-3);
	}
	.budget.over .num:first-child {
		color: var(--short);
	}
	section h2 {
		font-size: var(--fs-3);
		margin-bottom: var(--sp-2);
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	li {
		display: grid;
		grid-template-columns: 7.5rem minmax(0, 1fr) minmax(0, 1.4fr);
		gap: var(--sp-4);
		padding: var(--sp-2) 0;
		border-top: 1px solid var(--line);
		align-items: baseline;
	}
	.kind {
		display: inline-flex;
		align-items: center;
		gap: var(--sp-2);
		font-size: var(--fs-1);
		color: var(--text-2);
	}
	.added .kind {
		color: var(--met);
	}
	.removed .kind {
		color: var(--short);
	}
	.removed .name {
		text-decoration: line-through;
		color: var(--text-3);
	}
	.detail {
		color: var(--text-2);
		font-size: var(--fs-1);
	}
</style>
