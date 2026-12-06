<script lang="ts">
	// Active days done against calendar days: the plan (thin), what happened (solid), where the
	// current pace leads (dashed), the planned end (tick) and today (the bookmark).
	import type { StateView } from '../lib/bindings.ts';
	import { daysBetween, type Pace } from '../lib/pace.ts';
	import { shortDate } from '../lib/format.ts';

	let { startDate, state, pace }: { startDate: string; state: StateView; pace: Pace } = $props();

	const W = 560;
	const H = 132;
	const PAD = { top: 18, right: 12, bottom: 22, left: 12 };

	const end = $derived(pace.kind === 'forecast' ? pace.projectedEnd : pace.plannedEnd);
	const last = $derived(end > pace.plannedEnd ? end : pace.plannedEnd);
	const span = $derived(Math.max(1, daysBetween(startDate, last)));
	const total = $derived(Math.max(1, state.activeDaysTotal));

	const x = (date: string) =>
		PAD.left + (daysBetween(startDate, date) / span) * (W - PAD.left - PAD.right);
	const y = (active: number) => H - PAD.bottom - (active / total) * (H - PAD.top - PAD.bottom);

	// The closed days that counted as active, in order, then today.
	const actual = $derived.by(() => {
		const points = [`${x(startDate)},${y(0)}`];
		for (const day of state.days) if (day.k != null) points.push(`${x(day.date)},${y(day.k + 1)}`);
		points.push(`${x(state.today)},${y(state.activeDaysUsed)}`);
		return points.join(' ');
	});
	const behind = $derived(pace.kind === 'forecast' && pace.daysVsPlan > 0);
</script>

<figure>
	<svg viewBox="0 0 {W} {H}" role="img" aria-label="Pace: {state.activeDaysUsed} of {state.activeDaysTotal} active days done; planned end {shortDate(pace.plannedEnd)}{pace.kind === 'forecast' ? `, projected end ${shortDate(pace.projectedEnd)}` : ''}">
		<line class="base" x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} />
		<line class="plan" x1={x(startDate)} y1={y(0)} x2={x(pace.plannedEnd)} y2={y(total)} />
		{#if pace.kind === 'forecast'}
			<line
				class="projection"
				class:behind
				x1={x(state.today)}
				y1={y(state.activeDaysUsed)}
				x2={x(pace.projectedEnd)}
				y2={y(total)}
			/>
		{/if}
		<polyline class="actual" points={actual} />

		<g class="deadline" transform="translate({x(pace.plannedEnd)} 0)">
			<line y1={PAD.top - 6} y2={H - PAD.bottom} />
		</g>

		<g class="bookmark" transform="translate({x(state.today)} 0)">
			<line class="today" y1={PAD.top} y2={H - PAD.bottom} />
			<path d="M-4 0 H4 V14 L0 10.5 L-4 14 Z" />
		</g>
	</svg>
	<figcaption>
		<span>Start <span class="num">{shortDate(startDate)}</span></span>
		<span>Planned end <span class="num">{shortDate(pace.plannedEnd)}</span></span>
		{#if pace.kind === 'forecast'}
			<span class:late={behind}>At this pace <span class="num">{shortDate(pace.projectedEnd)}</span></span>
		{/if}
	</figcaption>
</figure>

<style>
	figure {
		margin: 0;
	}
	svg {
		width: 100%;
		height: auto;
		overflow: visible;
	}
	line,
	polyline {
		fill: none;
		vector-effect: non-scaling-stroke;
	}
	.base {
		stroke: var(--line-strong);
	}
	.plan {
		stroke: var(--text-3);
		stroke-width: 1;
	}
	.projection {
		stroke: var(--text-2);
		stroke-width: 1.5;
		stroke-dasharray: 4 4;
	}
	.projection.behind {
		stroke: var(--short);
	}
	.actual {
		stroke: var(--text);
		stroke-width: 2;
		stroke-linejoin: round;
		stroke-linecap: round;
		stroke-dasharray: 2000;
		stroke-dashoffset: 0;
		animation: draw var(--dur-enter) var(--ease) both;
	}
	@keyframes draw {
		from {
			stroke-dashoffset: 2000;
		}
	}
	.deadline line {
		stroke: var(--text-3);
		stroke-width: 1;
	}
	.bookmark path {
		fill: var(--accent);
	}
	.bookmark .today {
		stroke: color-mix(in oklab, var(--accent) 55%, transparent);
		stroke-width: 1;
	}
	figcaption {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-2) var(--sp-5);
		margin-top: var(--sp-2);
		font-size: var(--fs-1);
		color: var(--text-3);
	}
	figcaption .num {
		color: var(--text-2);
	}
	.late .num {
		color: var(--short);
	}
</style>
