<script lang="ts">
	// Every region that loads data has these four states; the caller supplies what each looks like.
	import type { Snippet } from 'svelte';

	type Props = {
		state: 'loading' | 'empty' | 'error' | 'full';
		loading?: Snippet;
		empty?: Snippet;
		error?: Snippet;
		children: Snippet;
	};
	let { state, loading, empty, error, children }: Props = $props();
</script>

{#if state === 'loading'}
	<div aria-busy="true" aria-live="polite">
		{#if loading}{@render loading()}{:else}<p class="muted">Loading</p>{/if}
	</div>
{:else if state === 'empty'}
	{@render empty?.()}
{:else if state === 'error'}
	<div role="alert">{@render error?.()}</div>
{:else}
	{@render children()}
{/if}
