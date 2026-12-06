<script lang="ts">
	import { onMount } from 'svelte';
	import Shell from './components/Shell.svelte';
	import { app, startApp } from './lib/app.svelte.ts';
	import { router } from './lib/router.svelte.ts';
	import SignIn from './screens/SignIn.svelte';
	import Today from './screens/Today.svelte';

	onMount(startApp);
</script>

{#if app.ready}
	{#if !app.session.signedIn}
		<SignIn />
	{:else}
		<Shell>
			{#key router.route.name + (router.route.params.id ?? '')}
				{#if router.route.name === 'today'}
					<Today />
				{:else}
					<Today />
				{/if}
			{/key}
		</Shell>
	{/if}
{/if}
