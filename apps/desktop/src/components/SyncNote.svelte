<script lang="ts">
	import { commands } from '../lib/bindings.ts';
	import { app } from '../lib/app.svelte.ts';
	import { ago } from '../lib/format.ts';

	let now = $state(new Date());
	$effect(() => {
		const tick = setInterval(() => (now = new Date()), 30_000);
		return () => clearInterval(tick);
	});

	const text = $derived.by(() => {
		const sync = app.sync;
		if (!sync) return '';
		const waiting = sync.pending > 0 ? `, ${sync.pending} waiting` : '';
		if (sync.state === 'syncing') return 'Syncing';
		if (sync.state === 'offline') return `Offline${waiting}`;
		if (sync.lastOk) return `Synced ${ago(sync.lastOk, now)}${waiting}`;
		return `Not synced yet${waiting}`;
	});
</script>

{#if text}
	<button
		class="note"
		class:offline={app.sync?.state === 'offline'}
		title="Sync now"
		onclick={() => void commands.syncNow()}>{text}</button
	>
{/if}

<style>
	.note {
		border: 0;
		background: transparent;
		padding: var(--sp-1) var(--sp-2);
		border-radius: var(--r-ctl);
		font-size: var(--fs-1);
		color: var(--text-3);
		cursor: pointer;
		transition: color var(--dur-micro) var(--ease);
	}
	.note:hover {
		color: var(--text);
	}
	.offline {
		color: var(--short);
	}
</style>
