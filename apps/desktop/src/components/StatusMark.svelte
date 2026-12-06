<script lang="ts">
	// A day's status as a drawn mark with its word: colour never carries it alone.
	type Status = 'met' | 'short' | 'offline' | 'skipped' | 'missed' | 'retrospective';
	let { status, size = 12 }: { status: Status | string; size?: number } = $props();

	const WORDS: Record<string, string> = {
		met: 'Met',
		short: 'Short',
		offline: 'Offline',
		skipped: 'Skipped',
		missed: 'Missed',
		retrospective: 'Retrospective',
	};
</script>

<svg
	width={size}
	height={size}
	viewBox="0 0 12 12"
	role="img"
	aria-label={WORDS[status] ?? status}
	class="mark {status}"
>
	{#if status === 'met'}
		<circle cx="6" cy="6" r="5" fill="currentColor" />
	{:else if status === 'short'}
		<circle cx="6" cy="6" r="4.4" fill="none" stroke="currentColor" stroke-width="1.2" />
		<path d="M6 1.6 A4.4 4.4 0 0 1 6 10.4 Z" fill="currentColor" />
	{:else if status === 'offline'}
		<circle cx="6" cy="6" r="4.4" fill="none" stroke="currentColor" stroke-width="1.2" />
	{:else if status === 'skipped'}
		<path d="M2 6 H10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
	{:else if status === 'missed'}
		<path
			d="M2.5 2.5 L9.5 9.5 M9.5 2.5 L2.5 9.5"
			stroke="currentColor"
			stroke-width="1.6"
			stroke-linecap="round"
		/>
	{:else}
		<path d="M6 1 L11 6 L6 11 L1 6 Z" fill="none" stroke="currentColor" stroke-width="1.2" />
	{/if}
</svg>

<style>
	.mark {
		flex: none;
	}
	.met {
		color: var(--met);
	}
	.short {
		color: var(--short);
	}
	.offline {
		color: var(--offline);
	}
	.skipped {
		color: var(--skipped);
	}
	.missed {
		color: var(--missed);
	}
	.retrospective {
		color: var(--text-2);
	}
</style>
