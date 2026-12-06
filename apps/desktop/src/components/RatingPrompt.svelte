<script lang="ts">
	import { commands, type CoachVoice, type DebtRating, type PendingRating } from '../lib/bindings.ts';
	import { say } from '../lib/copy.ts';
	import { describe } from '../lib/errors.ts';

	let { rating, voice }: { rating: PendingRating; voice: CoachVoice } = $props();
	let error = $state('');

	const choices: { value: DebtRating; label: string }[] = [
		{ value: 'easy', label: 'Too easy' },
		{ value: 'right', label: 'About right' },
		{ value: 'hard', label: 'Too hard' },
	];

	async function rate(value: DebtRating) {
		const answer = await commands.rateDebt(rating.goalId, rating.areaId, rating.date, value);
		if (answer.status === 'error') error = describe(answer.error);
	}

	async function dismiss() {
		await commands.dismissRating(rating.goalId, rating.areaId, rating.date);
	}
</script>

<div class="prompt panel" role="group" aria-label="Rate the penalty">
	<p>{say('rating.ask', voice, { area: rating.areaName })}</p>
	<div class="choices">
		{#each choices as choice (choice.value)}
			<button class="btn small" onclick={() => rate(choice.value)}>{choice.label}</button>
		{/each}
		<button class="btn small quiet" onclick={dismiss}>Not now</button>
	</div>
	{#if error}<p class="issue">{error}</p>{/if}
</div>

<style>
	.prompt {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--sp-3) var(--sp-4);
		padding: var(--sp-3) var(--sp-4);
	}
	.choices {
		display: flex;
		gap: var(--sp-2);
	}
</style>
