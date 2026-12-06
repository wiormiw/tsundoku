<script lang="ts">
	import { router } from '../lib/router.svelte.ts';
	import SyncNote from './SyncNote.svelte';

	const links = [
		{ href: '#/today', label: 'Today', match: (n: string) => n === 'today' },
		{ href: '#/goals', label: 'Goals', match: (n: string) => n.startsWith('goal') },
		{ href: '#/settings', label: 'Settings', match: (n: string) => n === 'settings' },
	];
</script>

<header>
	<div class="bar">
		<span class="mark">Tsundoku</span>
		<nav aria-label="Main">
			{#each links as link (link.href)}
				<a
					href={link.href}
					aria-current={link.match(router.route.name) ? 'page' : undefined}>{link.label}</a
				>
			{/each}
		</nav>
		<SyncNote />
	</div>
</header>

<style>
	header {
		border-bottom: 1px solid var(--line);
		background: var(--bg);
		position: sticky;
		top: 0;
		z-index: 10;
	}
	.bar {
		max-width: var(--container);
		margin: 0 auto;
		padding: 0 var(--sp-6);
		height: 52px;
		display: flex;
		align-items: center;
		gap: var(--sp-6);
	}
	.mark {
		font-weight: 500;
		letter-spacing: -0.01em;
	}
	nav {
		display: flex;
		gap: var(--sp-1);
		flex: 1;
	}
	a {
		padding: var(--sp-2) var(--sp-3);
		border-radius: var(--r-ctl);
		color: var(--text-2);
		text-decoration: none;
		transition:
			color var(--dur-micro) var(--ease),
			background-color var(--dur-micro) var(--ease);
	}
	a:hover {
		color: var(--text);
		background: color-mix(in oklab, transparent, var(--text) 5%);
	}
	a[aria-current='page'] {
		color: var(--text);
		background: var(--raised);
		box-shadow: inset 0 0 0 1px var(--line);
	}
</style>
