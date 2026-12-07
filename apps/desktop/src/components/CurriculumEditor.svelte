<script lang="ts">
	// The plan as nested lists: each area's milestones, each milestone's activities. Areas are the
	// goal's own (the engine refuses any other set), so only what is inside them is edited.
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import Plus from '@lucide/svelte/icons/plus';
	import X from '@lucide/svelte/icons/x';
	import {
		UNITS,
		blankActivity,
		blankMilestone,
		blankTrial,
		issuesFor,
		type Activity,
		type Curriculum,
		type Issue,
	} from '../lib/curriculum.ts';

	let {
		plan = $bindable(),
		issues,
		range,
	}: { plan: Curriculum; issues: Issue[]; range: number } = $props();

	const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
	const general = $derived(issues.filter((i) => !i.id && !i.areaId).map((i) => i.message));

	function move<T>(list: T[], i: number, by: number) {
		const j = i + by;
		if (j < 0 || j >= list.length) return;
		const [item] = list.splice(i, 1);
		if (item !== undefined) list.splice(j, 0, item);
	}

	function setCadence(activity: Activity, kind: string) {
		activity.cadence = kind === 'weekly' ? { kind: 'weekly', weekdays: [1, 3, 5] } : { kind: 'daily' };
	}

	function toggleDay(activity: Activity, day: number) {
		if (activity.cadence.kind !== 'weekly') return;
		const days = activity.cadence.weekdays;
		activity.cadence.weekdays = days.includes(day)
			? days.filter((d) => d !== day)
			: [...days, day].sort((a, b) => a - b);
	}

	const total = (days: number[]) => days.reduce((sum, d) => sum + (Number(d) || 0), 0);
</script>

<div class="editor">
	{#each general as message (message)}<p class="issue">{message}</p>{/each}

	{#each plan.areas as area (area.id)}
		{@const covered = total(area.milestones.map((m) => m.days))}
		<section aria-labelledby="edit-{area.id}">
			<header>
				<h2 id="edit-{area.id}">{area.name}</h2>
				<span class="muted" class:short={covered < range}>
					<span class="num">{covered}</span> of <span class="num">{range}</span> active days planned
				</span>
			</header>
			{#each issuesFor(area.id, issues) as message (message)}<p class="issue">{message}</p>{/each}

			<ol class="milestones">
				{#each area.milestones as milestone, mi (milestone.id)}
					<li class="milestone">
						<div class="row head">
							<span class="index num" aria-hidden="true">{mi + 1}</span>
							<input
								class="field"
								aria-label="Milestone {mi + 1} title"
								placeholder="Milestone title"
								bind:value={milestone.title}
								aria-invalid={issuesFor(milestone.id, issues).length > 0}
							/>
							<label class="days">
								<input class="field num" type="number" min="1" step="1" bind:value={milestone.days} />
								<span class="muted">days</span>
							</label>
							<span class="tools">
								<button class="btn quiet small" aria-label="Move milestone {mi + 1} up" disabled={mi === 0} onclick={() => move(area.milestones, mi, -1)}><ArrowUp size={16} strokeWidth={1.5} /></button>
								<button class="btn quiet small" aria-label="Move milestone {mi + 1} down" disabled={mi === area.milestones.length - 1} onclick={() => move(area.milestones, mi, 1)}><ArrowDown size={16} strokeWidth={1.5} /></button>
								<button class="btn quiet small" aria-label="Remove milestone {mi + 1}" onclick={() => area.milestones.splice(mi, 1)}><X size={16} strokeWidth={1.5} /></button>
							</span>
						</div>
						{#each issuesFor(milestone.id, issues) as message (message)}<p class="issue">{message}</p>{/each}

						<ul class="activities">
							{#each milestone.activities as activity, ai (activity.id)}
								{@const name = activity.name || `activity ${ai + 1}`}
								<li>
									<div class="row activity">
										<input class="field" aria-label="Activity name" placeholder="What you do" bind:value={activity.name} aria-invalid={issuesFor(activity.id, issues).length > 0} />
										<select class="field" aria-label="Unit of {name}" bind:value={activity.unit}>
											{#each UNITS as unit (unit)}<option value={unit}>{unit}</option>{/each}
										</select>
										<label class="amount"><span class="label">Floor</span><input class="field num" type="number" min="1" step="1" bind:value={activity.floor} /></label>
										<label class="amount"><span class="label">Stretch</span><input class="field num" type="number" min="1" step="1" bind:value={activity.stretch} /></label>
										<select class="field" aria-label="How often {name}" value={activity.cadence.kind} onchange={(e) => setCadence(activity, e.currentTarget.value)}>
											<option value="daily">Daily</option>
											<option value="weekly">Some weekdays</option>
										</select>
										<span class="tools">
											<button class="btn quiet small" aria-label="Move {name} up" disabled={ai === 0} onclick={() => move(milestone.activities, ai, -1)}><ArrowUp size={16} strokeWidth={1.5} /></button>
											<button class="btn quiet small" aria-label="Move {name} down" disabled={ai === milestone.activities.length - 1} onclick={() => move(milestone.activities, ai, 1)}><ArrowDown size={16} strokeWidth={1.5} /></button>
											<button class="btn quiet small" aria-label="Remove {name}" onclick={() => milestone.activities.splice(ai, 1)}><X size={16} strokeWidth={1.5} /></button>
										</span>
									</div>
									<div class="row extra">
										{#if activity.cadence.kind === 'weekly'}
											{@const days = activity.cadence.weekdays}
											<fieldset class="weekdays">
												<legend class="label">Weekdays for {name}</legend>
												{#each WEEKDAYS as label, d (label)}
													<button class="day" aria-pressed={days.includes(d + 1)} onclick={() => toggleDay(activity, d + 1)}>{label}</button>
												{/each}
											</fieldset>
										{/if}
										<input class="field deliverable" aria-label="Deliverable of {name} (optional)" placeholder="Deliverable (optional)" value={activity.deliverable ?? ''} oninput={(e) => (activity.deliverable = e.currentTarget.value || undefined)} />
									</div>
									{#each issuesFor(activity.id, issues) as message (message)}<p class="issue">{message}</p>{/each}
								</li>
							{/each}
						</ul>
						<button class="btn quiet small add" onclick={() => milestone.activities.push(blankActivity())}><Plus size={16} strokeWidth={1.5} /> Add an activity</button>
						{#if milestone.trial}
							{@const trial = milestone.trial}
							<fieldset class="trial">
								<legend class="label">Trial: what passing milestone {mi + 1} proves</legend>
								<textarea class="field" rows="2" aria-label="What the trial of milestone {mi + 1} asks" placeholder="Explain it as if teaching a junior, then show it: solve, build or measure something" bind:value={trial.task}></textarea>
								<div class="row">
									<select class="field" aria-label="Evidence for the trial of milestone {mi + 1}" bind:value={trial.evidence}>
										<option value="code">Code</option>
										<option value="figures">Figures</option>
										<option value="text">A worked answer</option>
									</select>
									<label class="amount">
										<span class="label">Time limit</span>
										<input class="field num" type="number" min="1" step="1" placeholder="none" value={trial.timeLimitMin ?? ''} oninput={(e) => (trial.timeLimitMin = e.currentTarget.value === '' ? undefined : Number(e.currentTarget.value))} />
										<span class="muted">min</span>
									</label>
									<button class="btn quiet small remove" onclick={() => (milestone.trial = undefined)}>Remove trial</button>
								</div>
								{#each trial.criteria as _, ci (ci)}
									<div class="row criterion">
										<input class="field" aria-label="Criterion {ci + 1} of the trial of milestone {mi + 1}" placeholder="What a pass must show" bind:value={trial.criteria[ci]} />
										{#if trial.criteria.length > 1}<button class="btn quiet small" aria-label="Remove criterion {ci + 1}" onclick={() => trial.criteria.splice(ci, 1)}><X size={16} strokeWidth={1.5} /></button>{/if}
									</div>
								{/each}
								{#if trial.criteria.length < 3}<button class="btn quiet small add" onclick={() => trial.criteria.push('')}><Plus size={16} strokeWidth={1.5} /> Add a criterion</button>{/if}
							</fieldset>
						{:else}
							<button class="btn quiet small add" onclick={() => (milestone.trial = blankTrial())}><Plus size={16} strokeWidth={1.5} /> Add a trial</button>
						{/if}
					</li>
				{/each}
			</ol>
			<button class="btn small add" onclick={() => area.milestones.push(blankMilestone())}><Plus size={16} strokeWidth={1.5} /> Add a milestone</button>
		</section>
	{/each}
</div>

<style>
	.editor {
		display: grid;
		gap: var(--sp-7);
	}
	header {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--sp-4);
		margin-bottom: var(--sp-3);
	}
	h2 {
		margin: 0;
	}
	.short .num {
		color: var(--short);
	}
	ol,
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.milestones {
		display: grid;
		gap: var(--sp-4);
		margin-bottom: var(--sp-3);
	}
	.milestone {
		padding: var(--sp-4);
		border: 1px solid var(--line);
		border-radius: var(--r-panel);
		display: grid;
		gap: var(--sp-3);
	}
	.row {
		display: flex;
		align-items: center;
		gap: var(--sp-2);
	}
	.head .field:first-of-type {
		flex: 1;
		font-weight: 500;
	}
	.index {
		width: 20px;
		color: var(--text-3);
	}
	.days {
		display: flex;
		align-items: center;
		gap: var(--sp-2);
	}
	.days input,
	.amount input {
		width: 76px;
	}
	.tools {
		display: flex;
		gap: var(--sp-1);
	}
	.activities {
		display: grid;
		gap: var(--sp-3);
		padding-left: 28px;
	}
	.activities > li {
		display: grid;
		gap: var(--sp-2);
		padding-top: var(--sp-3);
		border-top: 1px solid var(--line);
	}
	.activity > input:first-child {
		flex: 1;
		min-width: 0;
	}
	.amount {
		display: flex;
		align-items: center;
		gap: var(--sp-1);
	}
	.extra {
		flex-wrap: wrap;
	}
	.deliverable {
		flex: 1;
		min-width: 200px;
	}
	.weekdays {
		display: flex;
		gap: var(--sp-1);
		border: 0;
		margin: 0;
		padding: 0;
	}
	.weekdays legend {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
	}
	.day {
		min-height: 28px;
		padding: 0 var(--sp-2);
		border-radius: var(--r-ctl);
		border: 1px solid var(--line);
		background: transparent;
		color: var(--text-2);
		font: inherit;
		font-size: var(--fs-1);
		cursor: pointer;
		transition:
			background-color var(--dur-micro) var(--ease),
			color var(--dur-micro) var(--ease);
	}
	.day:hover {
		border-color: var(--line-strong);
	}
	.day[aria-pressed='true'] {
		background: var(--text);
		color: var(--bg);
		border-color: var(--text);
	}
	.add {
		justify-self: start;
		gap: var(--sp-2);
	}
	.issue {
		margin: 0;
	}
	.trial {
		display: grid;
		gap: var(--sp-2);
		margin: 0 0 0 28px;
		padding: var(--sp-3) 0 0;
		border: 0;
		border-top: 1px solid var(--line);
	}
	.trial legend {
		float: left;
		margin-bottom: var(--sp-2);
	}
	.trial textarea {
		resize: vertical;
	}
	.criterion input {
		flex: 1;
		min-width: 0;
	}
	.remove {
		margin-left: auto;
	}
</style>
