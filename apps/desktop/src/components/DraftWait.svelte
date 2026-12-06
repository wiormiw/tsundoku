<script lang="ts">
	// Waits for the planner: the draft-updated event says when, and a poll every 5 s covers a missed
	// event while the window is visible.
	import { onMount } from 'svelte';
	import { commands, events, type DraftView } from '../lib/bindings.ts';
	import { describe } from '../lib/errors.ts';
	import { withRequest } from '../lib/request.ts';

	type Props = {
		goalId: string;
		/** A finished draft: proposed or failed. */
		ondone: (draft: DraftView) => void;
		oncancel: () => void;
	};
	let { goalId, ondone, oncancel }: Props = $props();

	const POLL_MS = 5000; // only a fallback for a missed event, so not a setting
	let error = $state('');

	onMount(() => {
		const controller = new AbortController();
		let finished = false;

		async function check() {
			if (finished || document.visibilityState !== 'visible') return;
			const answer = await withRequest((id) => commands.draft(id, goalId), controller.signal);
			if (finished) return;
			if (answer.status === 'error') {
				if (answer.error.kind !== 'cancelled') error = describe(answer.error);
				return;
			}
			error = '';
			const draft = answer.data;
			if (draft && draft.state !== 'requested') {
				finished = true;
				ondone(draft);
			}
		}

		const unlisten = events.draftUpdated.listen((e) => {
			if (e.payload.goalId === goalId && e.payload.state !== 'requested') void check();
		});
		const timer = setInterval(check, POLL_MS);
		void check();
		return () => {
			finished = true;
			controller.abort();
			clearInterval(timer);
			void unlisten.then((stop) => stop());
		};
	});
</script>

<div class="wait panel" aria-live="polite" aria-busy="true">
	<div class="line" aria-hidden="true"><span></span></div>
	<h2>Drafting the plan</h2>
	<p class="secondary">
		The planner is turning your goal into milestones and daily floors. This takes up to a minute,
		longer with a video. You can leave; the draft waits on the goal
	</p>
	{#if error}<p class="issue">{error}. Still trying</p>{/if}
	<button class="btn" onclick={oncancel}>Cancel</button>
</div>

<style>
	.wait {
		display: grid;
		gap: var(--sp-3);
		justify-items: start;
		padding: var(--sp-6);
		max-width: 560px;
	}
	h2,
	p {
		margin: 0;
	}
	.line {
		width: 100%;
		height: 2px;
		background: var(--line);
		overflow: hidden;
		border-radius: 1px;
	}
	.line span {
		display: block;
		width: 30%;
		height: 100%;
		background: var(--accent);
		animation: travel 1.4s var(--ease) infinite;
	}
	@keyframes travel {
		from {
			transform: translateX(-100%);
		}
		to {
			transform: translateX(340%);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.line span {
			animation: none;
			width: 100%;
			opacity: 0.4;
		}
	}
</style>
