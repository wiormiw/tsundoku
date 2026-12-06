<script lang="ts">
	// Logged against what today asks: the floor, then the debt carried in (hatched).
	let { logged, total, debt }: { logged: number; total: number; debt: number } = $props();

	const filled = $derived(total > 0 ? Math.min(1, logged / total) : 1);
	const debtShare = $derived(total > 0 ? Math.min(1, debt / total) : 0);
</script>

<div class="track" aria-hidden="true">
	{#if debtShare > 0}
		<div class="debt" style:width="{debtShare * 100}%"></div>
	{/if}
	<div class="fill" class:done={filled >= 1} style:transform="scaleX({filled})"></div>
</div>

<style>
	.track {
		position: relative;
		height: 6px;
		border-radius: 3px;
		background: var(--sunken);
		overflow: hidden;
	}
	.debt {
		position: absolute;
		inset: 0 0 0 auto;
		background: repeating-linear-gradient(
			135deg,
			color-mix(in oklab, var(--short) 45%, transparent) 0 2px,
			transparent 2px 5px
		);
	}
	.fill {
		position: absolute;
		inset: 0;
		background: var(--text-2);
		transform-origin: left;
		transition:
			transform var(--dur-short) var(--ease),
			background-color var(--dur-short) var(--ease);
	}
	.fill.done {
		background: var(--met);
	}
</style>
