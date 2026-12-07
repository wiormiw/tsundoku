<script lang="ts">
	import { onMount } from 'svelte';
	import Shell from './components/Shell.svelte';
	import { app, startApp } from './lib/app.svelte.ts';
	import { router } from './lib/router.svelte.ts';
	import Settings from './screens/Settings.svelte';
	import SignIn from './screens/SignIn.svelte';
	import Goal from './screens/Goal.svelte';
	import Goals from './screens/Goals.svelte';
	import NewGoal from './screens/NewGoal.svelte';
	import Retro from './screens/Retro.svelte';
	import Revise from './screens/Revise.svelte';
	import Today from './screens/Today.svelte';
	import Trial from './screens/Trial.svelte';

	onMount(startApp);
</script>

{#if app.ready}
	{#if !app.session.signedIn}
		<SignIn />
	{:else}
		<Shell>
			<!-- A goal's tabs share one page, so switching tabs does not read the goal again. -->
			{#key router.route.name.split('.')[0] + (router.route.params.id ?? '')}
				{#if router.route.name === 'goal.revise'}
					<Revise />
				{:else if router.route.name === 'goal.retro'}
					<Retro />
				{:else if router.route.name === 'trial'}
					<Trial />
				{:else if router.route.name.startsWith('goal.')}
					<Goal />
				{:else if router.route.name === 'goals.new'}
					<NewGoal />
				{:else if router.route.name === 'settings'}
					<Settings />
				{:else if router.route.name === 'goals'}
					<Goals />
				{:else}
					<Today />
				{/if}
			{/key}
		</Shell>
	{/if}
{/if}
