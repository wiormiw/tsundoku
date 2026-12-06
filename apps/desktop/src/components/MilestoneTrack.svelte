<script lang="ts">
	// An area's milestones as segments along its active days; the bookmark is where the goal stands.
	import type { Milestone } from '../lib/curriculum.ts';

	let { milestones, used }: { milestones: Milestone[]; used: number } = $props();

	const total = $derived(Math.max(1, milestones.reduce((sum, m) => sum + m.days, 0)));
	const at = $derived((Math.min(used, total) / total) * 100);
</script>

<div class="track" role="img" aria-label="Day {used} of {total} across {milestones.length} milestones">
	{#each milestones as milestone (milestone.id)}
		<span class="segment" style:flex-grow={milestone.days}></span>
	{/each}
	<span class="bookmark" style:left="{at}%" aria-hidden="true">
		<svg width="8" height="14" viewBox="-4 0 8 14"><path d="M-4 0 H4 V14 L0 10.5 L-4 14 Z" /></svg>
	</span>
</div>

<style>
	.track {
		position: relative;
		display: flex;
		gap: 2px;
		height: 6px;
		margin: var(--sp-3) 0 var(--sp-2);
	}
	.segment {
		flex-basis: 0;
		background: var(--line-strong);
		border-radius: 1px;
	}
	.bookmark {
		position: absolute;
		top: -10px;
		translate: -50% 0;
	}
	.bookmark path {
		fill: var(--accent);
	}
</style>
