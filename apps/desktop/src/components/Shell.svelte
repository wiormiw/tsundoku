<script lang="ts">
	import type { Snippet } from 'svelte';
	import TopBar from './TopBar.svelte';

	let { children }: { children: Snippet } = $props();
</script>

<TopBar />
<main>
	{@render children()}
</main>

<style>
	main {
		max-width: var(--container);
		margin: 0 auto;
		padding: var(--sp-7) var(--sp-6) var(--sp-8);
	}
</style>
