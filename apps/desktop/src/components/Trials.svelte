<script lang="ts">
	// The goal's trials: every milestone in order with its standing and attempts. A passed
	// attempt opens as a lesson, the explanation kept to read again and copy.
	import { onMount } from 'svelte';
	import { commands, events, type TrialRecordPage_Serialize } from '../lib/bindings.ts';
	import { describe } from '../lib/errors.ts';
	import { shortDate } from '../lib/format.ts';
	import { withRequest } from '../lib/request.ts';
	import { EVIDENCE_LABEL, trialStatus, type Attempt, type TrialStatus } from '../lib/trial.ts';
	import States from './States.svelte';

	let { goalId }: { goalId: string } = $props();

	let page = $state<TrialRecordPage_Serialize | undefined>(undefined);
	let problem = $state('');
	let lesson = $state<string | null>(null);
	let copied = $state(false);

	onMount(() => {
		const controller = new AbortController();
		const load = async () => {
			const answer = await withRequest((id) => commands.trialRecord(id, goalId), controller.signal);
			if (answer.status === 'ok') {
				page = answer.data;
				problem = '';
			} else if (answer.error.kind !== 'cancelled') problem = describe(answer.error);
		};
		const unlisten = events.trialUpdated.listen((e) => {
			if (e.payload.goalId === goalId) void load();
		});
		void load();
		return () => {
			controller.abort();
			void unlisten.then((stop) => stop());
		};
	});

	const STATUS: Record<TrialStatus, string> = {
		not_started: 'Not started',
		ready: 'Open',
		open: 'In progress',
		passed: 'Passed',
		not_yet: 'Not yet',
		self_scored: 'Self-scored',
	};

	function attemptLine(a: Attempt): string {
		const when = shortDate((a.submittedAt ?? a.startedAt).slice(0, 10));
		if (a.state === 'passed' || a.state === 'not_yet') {
			const verdict = a.state === 'passed' ? 'Passed' : a.result?.overTime ? 'Not yet, over time' : 'Not yet';
			return `${when}: ${verdict}, ${a.result?.score ?? 0}${a.selfScored ? ', self-scored' : ''}`;
		}
		return `${when}: ${a.state === 'drafting' ? 'draft' : 'with the grader'}`;
	}

	async function copy(text: string) {
		await navigator.clipboard.writeText(text);
		copied = true;
		setTimeout(() => (copied = false), 1500);
	}

	const view = $derived(problem && !page ? 'error' : page === undefined ? 'loading' : 'full');
</script>

<States state={view}>
	{#snippet loading()}
		<div class="skeleton" style:height="160px"></div>
	{/snippet}
	{#snippet error()}
		<div class="panel note">
			<p>The trials could not be read: {problem}</p>
		</div>
	{/snippet}

	{#if page}
		{#if page.cached}
			<p class="muted cached">Offline: this is the record as last seen</p>
		{/if}
		<ol class="trials">
			{#each page.record.milestones as m (m.milestoneId)}
				{@const status = trialStatus(m)}
				<li>
					<div class="head">
						<h3>{m.title}</h3>
						{#if m.trial}
							<span class="status" data-status={status}>{STATUS[status]}</span>
						{:else}
							<span class="muted">No trial</span>
						{/if}
					</div>
					{#if m.trial}
						<p class="secondary task">{m.trial.task}</p>
						<p class="muted meta">
							<span>{EVIDENCE_LABEL[m.trial.evidence]}{#if m.trial.timeLimitMin}, <span class="num">{m.trial.timeLimitMin}</span> min{/if}</span>
							{#if m.helpCount > 0}<span>Needed help <span class="num">{m.helpCount}</span> {m.helpCount === 1 ? 'time' : 'times'}</span>{/if}
						</p>
						{#if m.attempts.length > 0}
							<ul class="attempts">
								{#each m.attempts as a (a.id)}
									<li>
										{#if a.state === 'passed'}
											<button class="link" aria-expanded={lesson === a.id} onclick={() => (lesson = lesson === a.id ? null : a.id)}>{attemptLine(a)}</button>
										{:else}
											<span class="secondary">{attemptLine(a)}</span>
										{/if}
										{#if lesson === a.id}
											<div class="lesson panel">
												<p>{a.explanation}</p>
												<button class="btn small" onclick={() => copy(a.explanation)}>{copied ? 'Copied' : 'Copy'}</button>
											</div>
										{/if}
									</li>
								{/each}
							</ul>
						{/if}
						{#if m.started && !page.cached && status !== 'passed' && status !== 'self_scored'}
							<a class="btn small" href="#/goals/{goalId}/trials/{m.milestoneId}">{status === 'open' ? 'Continue the trial' : 'Take the trial'}</a>
						{:else if m.started && !page.cached}
							<a class="btn small quiet" href="#/goals/{goalId}/trials/{m.milestoneId}">Take it again</a>
						{/if}
					{/if}
				</li>
			{/each}
		</ol>
	{/if}
</States>

<style>
	.cached {
		margin: 0 0 var(--sp-3);
		font-size: var(--fs-1);
		color: var(--short);
	}
	.trials,
	.attempts {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.trials {
		display: grid;
		gap: var(--sp-5);
	}
	.trials > li {
		display: grid;
		gap: var(--sp-2);
		justify-items: start;
		padding-top: var(--sp-4);
		border-top: 1px solid var(--line);
	}
	.trials > li:first-child {
		border-top: 0;
		padding-top: 0;
	}
	.head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--sp-4);
		width: 100%;
	}
	h3 {
		margin: 0;
		font-size: var(--fs-3);
		font-weight: 500;
	}
	p {
		margin: 0;
	}
	.task {
		max-width: 64ch;
	}
	.meta {
		display: flex;
		gap: var(--sp-4);
		font-size: var(--fs-1);
	}
	.status {
		font-size: var(--fs-1);
		color: var(--text-2);
	}
	.status[data-status='passed'],
	.status[data-status='self_scored'] {
		color: var(--met);
	}
	.status[data-status='not_yet'] {
		color: var(--short);
	}
	.status[data-status='ready'],
	.status[data-status='open'] {
		color: var(--accent-ink);
	}
	.attempts {
		display: grid;
		gap: var(--sp-1);
		font-size: var(--fs-2);
		width: 100%;
	}
	.link {
		border: 0;
		padding: 0;
		background: none;
		font: inherit;
		color: var(--text);
		text-decoration: underline;
		text-decoration-color: var(--line-strong);
		text-underline-offset: 3px;
		cursor: pointer;
	}
	.link:focus-visible {
		outline: 2px solid var(--focus);
		outline-offset: 2px;
		border-radius: 2px;
	}
	.lesson {
		display: grid;
		gap: var(--sp-3);
		justify-items: start;
		margin-top: var(--sp-2);
		padding: var(--sp-4);
		max-width: 72ch;
	}
	.lesson p {
		white-space: pre-wrap;
	}
	.note {
		padding: var(--sp-6);
		max-width: 520px;
	}
	.btn {
		text-decoration: none;
	}
</style>
