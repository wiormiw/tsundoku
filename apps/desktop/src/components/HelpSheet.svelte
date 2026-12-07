<script lang="ts">
	// "I'm stuck": say what blocks you, then climb the ladder one rung at a time (a nudge, the
	// approach, the whole explanation). Hints live in this sheet only; the server keeps none on
	// the record. With AI off it shows the activity's deliverable instead.
	import { onMount } from 'svelte';
	import { commands, events, type HelpView_Serialize } from '../lib/bindings.ts';
	import { app } from '../lib/app.svelte.ts';
	import { say } from '../lib/copy.ts';
	import { describe, type Answer } from '../lib/errors.ts';
	import { asCurriculum } from '../lib/curriculum.ts';
	import { withRequest } from '../lib/request.ts';

	type Props = { goalId: string; activityId: string; name: string; onclose: () => void };
	let { goalId, activityId, name, onclose }: Props = $props();

	const RUNGS = [
		['nudge', 'Nudge', 'A question that points the way'],
		['approach', 'More', 'The approach, still not the answer'],
		['explain', 'Explain', 'The whole explanation'],
	] as const;
	const POLL_MS = 5000; // only a fallback for a missed event, as in DraftWait

	let dialog = $state<HTMLDialogElement>();
	let blocker = $state('');
	let hints = $state<{ rung: string; text: string }[]>([]);
	let waiting = $state<string | null>(null);
	let problem = $state('');
	let aiOff = $state(false);
	let deliverable = $state<string | null>(null);
	const controller = new AbortController();
	const next = $derived(RUNGS[hints.length]);

	async function call<T>(run: (id: string) => Promise<Answer<T>>): Promise<T | undefined> {
		const answer = await withRequest(run, controller.signal);
		if (answer.status === 'ok') return answer.data;
		if (answer.error.kind === 'api' && answer.error.code === 'trials.ai_grading') aiOff = true;
		else if (answer.error.kind !== 'cancelled') problem = describe(answer.error);
		return undefined;
	}

	function settle(view: HelpView_Serialize, rung: string) {
		if (view.state === 'pending') return;
		waiting = null;
		if (view.state === 'ready' && view.hint) hints.push({ rung, text: view.hint });
		else problem = 'No hint came back this time. Ask again';
	}

	async function ask() {
		if (!next || !blocker.trim() || waiting) return;
		const rung = next[0];
		problem = '';
		const view = await call((id) => commands.requestHelp(id, goalId, activityId, { rung, blocker: blocker.trim() }));
		if (!view) return;
		waiting = view.requestId;
		settle(view, rung);
	}

	async function check() {
		const id = waiting;
		const rung = next?.[0];
		if (!id || !rung) return;
		const view = await call((rid) => commands.help(rid, id));
		if (view && waiting === id) settle(view, rung);
	}

	onMount(() => {
		dialog?.showModal();
		void (async () => {
			const [settings, page] = await Promise.all([commands.accountSettings(crypto.randomUUID()), commands.goalDetail(goalId)]);
			if (settings.status === 'ok' && !settings.data.llmEnabled) aiOff = true;
			const plan = page.status === 'ok' ? asCurriculum(page.data?.plan) : null;
			const activity = plan?.areas.flatMap((a) => a.milestones.flatMap((m) => m.activities)).find((a) => a.id === activityId);
			deliverable = activity?.deliverable ?? null;
		})();
		const unlisten = events.helpUpdated.listen((e) => {
			if (e.payload.requestId === waiting) void check();
		});
		const poll = setInterval(() => {
			if (waiting && document.visibilityState === 'visible') void check();
		}, POLL_MS);
		return () => {
			controller.abort();
			clearInterval(poll);
			void unlisten.then((stop) => stop());
		};
	});
</script>

<dialog bind:this={dialog} class="sheet panel" aria-labelledby="help-title" onclose={onclose}>
	<header>
		<h2 id="help-title">Stuck on: {name}</h2>
		<button class="btn quiet small" onclick={() => dialog?.close()}>Close</button>
	</header>

	{#if aiOff}
		<p>AI planning is off, so there are no hints. What this activity should produce:</p>
		<p class="deliverable">{deliverable ?? 'No deliverable is written for this activity'}</p>
		<a class="btn small" href="#/settings" onclick={() => dialog?.close()}>Settings</a>
	{:else}
		<label class="blocker">
			<span class="secondary">{say('help.prompt', app.settings.coachVoice)}</span>
			<textarea class="field" rows="3" bind:value={blocker} disabled={hints.length > 0}></textarea>
		</label>

		{#each hints as hint, i (i)}
			<div class="hint">
				<span class="label">{RUNGS[i]?.[1]}</span>
				<p>{hint.text}</p>
			</div>
		{/each}

		{#if waiting}
			<p class="muted" aria-live="polite">Writing the {next?.[1].toLowerCase()}</p>
		{:else if next}
			<div class="ask">
				<button class="btn primary small" disabled={!blocker.trim()} onclick={ask}>{next[1]}</button>
				<span class="muted">{next[2]}</span>
			</div>
		{/if}
		{#if problem}<p class="issue" role="alert">{problem}</p>{/if}
		<p class="muted small">Hints stay in this window and are gone when it closes</p>
	{/if}
</dialog>

<style>
	.sheet {
		width: min(560px, calc(100vw - 2 * var(--sp-5)));
		padding: var(--sp-6);
		border: 1px solid var(--line);
		color: var(--text);
		display: grid;
		gap: var(--sp-4);
	}
	.sheet:not([open]) {
		display: none;
	}
	.sheet::backdrop {
		background: color-mix(in srgb, var(--bg) 70%, transparent);
	}
	header {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--sp-4);
	}
	h2 {
		margin: 0;
		font-size: var(--fs-4);
		font-weight: 500;
	}
	p {
		margin: 0;
	}
	.blocker {
		display: grid;
		gap: var(--sp-2);
	}
	.blocker textarea {
		resize: vertical;
	}
	.hint {
		display: grid;
		gap: var(--sp-1);
		padding: var(--sp-3) 0 0;
		border-top: 1px solid var(--line);
	}
	.hint p,
	.deliverable {
		white-space: pre-wrap;
		line-height: 1.5;
	}
	.ask {
		display: flex;
		align-items: center;
		gap: var(--sp-3);
	}
	.small {
		font-size: var(--fs-1);
	}
	a.btn {
		justify-self: start;
		text-decoration: none;
	}
</style>
