<script lang="ts">
	// One milestone's trial in four steps: the brief, the explanation with its evidence, the
	// grader's follow-ups, the result. The rubric stays beside every step; a timed trial counts down
	// from the server's deadline and cannot pause. A draft autosaves.
	import { onMount } from 'svelte';
	import {
		commands,
		events,
		type SaveAttemptBody_Deserialize,
		type TrialEvidence_Deserialize,
		type TrialRecordView_Serialize,
	} from '../lib/bindings.ts';
	import { app } from '../lib/app.svelte.ts';
	import { say } from '../lib/copy.ts';
	import { describe, type Answer } from '../lib/errors.ts';
	import { withRequest } from '../lib/request.ts';
	import { router } from '../lib/router.svelte.ts';
	import {
		EVIDENCE_LABEL,
		FIXED_CRITERIA,
		SCORE_LABEL,
		afterExplain,
		answerSlots,
		clock,
		remainingSeconds,
		selfScoredCriteria,
		step,
		timerShown,
		type Attempt,
	} from '../lib/trial.ts';

	const goalId = $derived(router.route.params.id ?? '');
	const milestoneId = $derived(router.route.params.mid ?? '');
	const voice = $derived(app.settings.coachVoice);

	const SAVE_DEBOUNCE_MS = 800; // typing pause before an autosave, not a setting
	const POLL_MS = 5000; // only a fallback for a missed event, as in DraftWait
	const MAX_FIGURES = 12;

	let record = $state<TrialRecordView_Serialize | null>(null);
	let attempt = $state<Attempt | undefined>(undefined);
	let problem = $state('');
	let busy = $state(false);
	let saved = $state<'saved' | 'saving' | ''>('');
	let scoring = $state(false);
	let now = $state(Date.now());

	// The draft being written.
	let explanation = $state('');
	let snippet = $state('');
	let timeTaken = $state('');
	let testsPassed = $state('');
	let testsTotal = $state('');
	let figures = $state<{ label: string; value: string; unit: string }[]>([]);
	let habit = $state('');
	let answer = $state('');
	let answers = $state<string[]>([]);
	let scores = $state<{ criterion: string; score: number | null; reason: string }[]>([]);

	const controller = new AbortController();
	const milestone = $derived(record?.milestones.find((m) => m.milestoneId === milestoneId));
	const trial = $derived(attempt?.rubric ?? milestone?.trial ?? null);
	const aiGrading = $derived(record?.aiGrading ?? 'off');
	const current = $derived(scoring ? 'score' : step(attempt, aiGrading));
	const answersReady = $derived(
		attempt !== undefined &&
			answers.length === attempt.followups.length &&
			answers.every((a) => a?.trim()),
	);
	const left = $derived(remainingSeconds(attempt?.deadline, now));

	async function call<T>(run: (id: string) => Promise<Answer<T>>): Promise<T | undefined> {
		const answer = await withRequest(run, controller.signal);
		if (answer.status === 'ok') {
			problem = '';
			return answer.data;
		}
		if (answer.error.kind !== 'cancelled') problem = describe(answer.error);
		return undefined;
	}

	async function load() {
		const page = await call((id) => commands.trialRecord(id, goalId));
		if (!page) return;
		record = page.record;
		const newest = page.record.milestones.find((m) => m.milestoneId === milestoneId)?.attempts[0];
		if (attempt) {
			attempt = page.record.milestones.flatMap((m) => m.attempts).find((a) => a.id === attempt?.id) ?? attempt;
			answers = answerSlots(attempt, answers);
		}
		else if (newest) take(newest);
	}

	/** Holds an attempt and fills the form from what the server kept. */
	function take(a: Attempt) {
		attempt = a;
		explanation = a.explanation;
		const e = a.evidence;
		snippet = e?.kind === 'code' ? e.snippet : '';
		timeTaken = e?.kind === 'code' && e.timeTakenMin ? String(e.timeTakenMin) : '';
		testsPassed = e?.kind === 'code' && e.testsPassed != null ? String(e.testsPassed) : '';
		testsTotal = e?.kind === 'code' && e.testsTotal ? String(e.testsTotal) : '';
		figures =
			e?.kind === 'figures'
				? e.figures.map((f) => ({ label: f.label, value: String(f.value), unit: f.unit ?? '' }))
				: [{ label: '', value: '', unit: '' }];
		habit = e?.kind === 'figures' ? (e.habit ?? '') : '';
		answer = e?.kind === 'text' ? e.answer : '';
		answers = answerSlots(a, []);
		if (step(a, aiGrading) === 'score') beginScoring();
	}

	const whole = (text: string, min: number) => {
		const n = Number(text);
		return text.trim() !== '' && Number.isInteger(n) && n >= min ? n : undefined;
	};

	/** The evidence as the contract takes it, or `undefined` while it is not filled enough. */
	function evidence(): TrialEvidence_Deserialize | undefined {
		if (!trial) return undefined;
		if (trial.evidence === 'code') {
			if (!snippet.trim()) return undefined;
			return {
				kind: 'code',
				snippet,
				timeTakenMin: whole(timeTaken, 1),
				testsPassed: whole(testsPassed, 0),
				testsTotal: whole(testsTotal, 1),
			};
		}
		if (trial.evidence === 'figures') {
			const rows = figures
				.filter((f) => f.label.trim() && f.value.trim() !== '' && Number.isFinite(Number(f.value)))
				.map((f) => ({ label: f.label.trim(), value: Number(f.value), unit: f.unit.trim() || undefined }));
			if (rows.length === 0) return undefined;
			return { kind: 'figures', figures: rows, habit: habit.trim() || undefined };
		}
		return answer.trim() ? { kind: 'text', answer } : undefined;
	}

	const ready = $derived(explanation.trim() !== '' && evidence() !== undefined);

	async function save(): Promise<boolean> {
		if (attempt?.state !== 'drafting' || attempt.submittedAt) return true;
		const body: SaveAttemptBody_Deserialize = { explanation, evidence: evidence() };
		saved = 'saving';
		const next = await call((id) => commands.saveAttempt(id, attempt?.id ?? '', body));
		saved = next ? 'saved' : '';
		return next !== undefined;
	}

	// Autosave: a pause in typing saves the draft.
	$effect(() => {
		void [explanation, snippet, timeTaken, testsPassed, testsTotal, habit, answer, JSON.stringify(figures)];
		if (attempt?.state !== 'drafting' || attempt.submittedAt) return;
		const timer = setTimeout(() => void save(), SAVE_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	});

	async function start() {
		busy = true;
		const a = await call((id) => commands.startAttempt(id, goalId, milestoneId));
		busy = false;
		if (a) take(a);
	}

	async function handIn() {
		if (!attempt || !ready) return;
		busy = true;
		if (!(await save())) {
			busy = false;
			return;
		}
		// The hand-in stops the clock either way; with AI off, the user's own scores come next.
		const a = await call((id) => commands.submitAttempt(id, attempt?.id ?? ''));
		busy = false;
		if (!a) return;
		attempt = a;
		if (afterExplain(aiGrading) === 'self_score') beginScoring();
	}

	async function sendAnswers() {
		if (!attempt || !answersReady) return;
		busy = true;
		const a = await call((id) => commands.answerAttempt(id, attempt?.id ?? '', answers));
		busy = false;
		if (a) attempt = a;
	}

	async function regrade() {
		busy = true;
		const a = await call((id) => commands.regradeAttempt(id, attempt?.id ?? ''));
		busy = false;
		if (a) attempt = a;
	}

	function beginScoring() {
		if (!attempt) return;
		scores = selfScoredCriteria(attempt.rubric).map((criterion) => ({ criterion, score: null, reason: '' }));
		scoring = true;
	}

	async function sendScores() {
		if (scores.some((s) => s.score === null || !s.reason.trim())) return;
		busy = true;
		const body = scores.map((s) => ({ criterion: s.criterion, score: s.score ?? 0, reason: s.reason.trim() }));
		const a = await call((id) => commands.selfScoreAttempt(id, attempt?.id ?? '', body));
		busy = false;
		if (a) {
			attempt = a;
			scoring = false;
		}
	}

	async function discard() {
		if (!attempt) return;
		busy = true;
		const done = await call((id) => commands.discardAttempt(id, attempt?.id ?? ''));
		busy = false;
		if (done !== undefined) attempt = undefined;
	}

	onMount(() => {
		void load();
		const tick = setInterval(() => (now = Date.now()), 1000);
		// Waiting for the grader: the event says when, a poll covers a missed one.
		const poll = setInterval(() => {
			if (current === 'waiting' && document.visibilityState === 'visible') void load();
		}, POLL_MS);
		const unlisten = events.trialUpdated.listen((e) => {
			if (e.payload.attemptId === attempt?.id) void load();
		});
		return () => {
			controller.abort();
			clearInterval(tick);
			clearInterval(poll);
			void unlisten.then((stop) => stop());
		};
	});

	const providerNote = $derived.by(() => {
		if (aiGrading !== 'available' || !trial) return '';
		// No provider names: providers change, and the user only needs to know the work leaves the device.
		return trial.evidence === 'figures'
			? 'Graded by AI; your figures are sent with it. To keep them on this device, turn AI off in Settings and score it yourself'
			: 'Graded by AI';
	});
</script>

<div class="trial-screen enter">
	<header>
		<a class="back muted" href="#/goals/{goalId}/trials">All trials</a>
		<h1>{milestone?.title ?? 'Trial'}</h1>
		{#if left !== undefined && timerShown(current)}
			<p class="timer num" class:out={left === 0} role="timer" aria-live="off">
				{left === 0 ? 'Time is up: hand it in; over time counts as not yet' : `${clock(left)} left`}
			</p>
		{/if}
	</header>

	{#if problem}<p class="issue" role="alert">{problem}</p>{/if}

	{#if !record}
		<div class="skeleton" style:height="240px"></div>
	{:else if !trial}
		<p class="muted">This milestone has no trial</p>
	{:else}
		<div class="layout">
			<div class="work">
				{#if current === 'brief'}
					<section class="panel step">
						<h2>The brief</h2>
						<p class="task">{trial.task}</p>
						<p class="secondary">
							Evidence: {EVIDENCE_LABEL[trial.evidence]}.
							{#if trial.timeLimitMin}<span class="num">{trial.timeLimitMin}</span> minutes from the start; the clock does not pause{:else}No time limit{/if}
						</p>
						{#if milestone && milestone.helpCount > 0}
							<p class="muted">You needed help <span class="num">{milestone.helpCount}</span> {milestone.helpCount === 1 ? 'time' : 'times'} on this milestone</p>
						{/if}
						{#if milestone?.started}
							<button class="btn primary" disabled={busy} onclick={start}>Start the trial</button>
						{:else}
							<p class="muted">The trial opens on the milestone's first day</p>
						{/if}
					</section>
				{:else if current === 'explain' && attempt}
					<section class="step">
						<h2>Explain it</h2>
						<p class="secondary">Write it as if teaching a junior: what it is, why it works, where it breaks</p>
						<textarea class="field prose" rows="10" aria-label="Your explanation" bind:value={explanation}></textarea>

						<h2>{EVIDENCE_LABEL[trial.evidence]}</h2>
						{#if providerNote}<p class="muted note">{providerNote}</p>{/if}
						{#if trial.evidence === 'code'}
							<textarea class="field code" rows="12" spellcheck="false" aria-label="Your code" bind:value={snippet}></textarea>
							<div class="row">
								<label class="pair"><span class="label">Time taken</span><input class="field num small-input" inputmode="numeric" bind:value={timeTaken} /><span class="muted">min</span></label>
								<label class="pair"><span class="label">Tests passed</span><input class="field num small-input" inputmode="numeric" bind:value={testsPassed} /></label>
								<label class="pair"><span class="label">of</span><input class="field num small-input" inputmode="numeric" bind:value={testsTotal} /></label>
							</div>
						{:else if trial.evidence === 'figures'}
							<ul class="figures">
								{#each figures as figure, i (i)}
									<li class="row">
										<input class="field grow" placeholder="What it measures" aria-label="Figure {i + 1} label" bind:value={figure.label} />
										<input class="field num value-input" inputmode="decimal" placeholder="Value" aria-label="Figure {i + 1} value" bind:value={figure.value} />
										<input class="field small-input" placeholder="Unit" aria-label="Figure {i + 1} unit" bind:value={figure.unit} />
										{#if figures.length > 1}<button class="btn quiet small" aria-label="Remove figure {i + 1}" onclick={() => figures.splice(i, 1)}>Remove</button>{/if}
									</li>
								{/each}
							</ul>
							{#if figures.length < MAX_FIGURES}
								<button class="btn quiet small" onclick={() => figures.push({ label: '', value: '', unit: '' })}>Add a figure</button>
							{/if}
							<input class="field" placeholder="The habit behind them (optional)" aria-label="The habit behind the figures" bind:value={habit} />
						{:else}
							<textarea class="field prose" rows="8" aria-label="Your worked answer" bind:value={answer}></textarea>
						{/if}

						<div class="actions">
							<button class="btn primary" disabled={busy || !ready} onclick={handIn}>{afterExplain(aiGrading) === 'submit' ? 'Hand it in' : 'Score it myself'}</button>
							<button class="btn quiet" disabled={busy} onclick={discard}>Discard</button>
							<span class="muted saved" aria-live="polite">{saved === 'saving' ? 'Saving' : saved === 'saved' ? 'Saved' : ''}</span>
						</div>
					</section>
				{:else if current === 'waiting'}
					<section class="panel step wait" aria-live="polite" aria-busy="true">
						<div class="line" aria-hidden="true"><span></span></div>
						<h2>{attempt?.state === 'grading' ? 'Grading' : 'Reading your explanation'}</h2>
						<p class="secondary">
							{attempt?.state === 'grading'
								? 'The grader is scoring each criterion against your own words'
								: 'The grader is writing follow-up questions about the weakest parts'}. You can leave; it waits on the trial
						</p>
					</section>
				{:else if current === 'answer' && attempt}
					<section class="step">
						<h2>Follow-ups</h2>
						<p class="secondary">Answer each in your own words; they count toward the grade</p>
						{#each attempt.followups as followup, i (i)}
							<label class="followup">
								<span>{followup.question}</span>
								<textarea class="field prose" rows="4" bind:value={answers[i]}></textarea>
							</label>
						{/each}
						<div class="actions">
							<button class="btn primary" disabled={busy || !answersReady || aiGrading !== 'available'} onclick={sendAnswers}>Send the answers</button>
							{#if aiGrading !== 'available'}
								<span class="muted">AI is off, so no grade can come</span>
								<button class="btn quiet" disabled={busy} onclick={discard}>Discard</button>
							{/if}
						</div>
					</section>
				{:else if current === 'score' && attempt}
					<section class="step">
						<h2>Score it yourself</h2>
						<p class="secondary">{say('trial.selfScored', voice)}</p>
						{#each scores as s, i (s.criterion)}
							<fieldset class="score">
								<legend>{s.criterion}</legend>
								<div class="row">
									{#each SCORE_LABEL as label, n (label)}
										<label class="choice"><input type="radio" name="score-{i}" value={n} bind:group={s.score} /> {label}</label>
									{/each}
								</div>
								<input class="field" placeholder="One line: why this score" aria-label="Why {s.criterion} scores this" bind:value={s.reason} />
							</fieldset>
						{/each}
						<div class="actions">
							<button class="btn primary" disabled={busy || scores.some((s) => s.score === null || !s.reason.trim())} onclick={sendScores}>Record the score</button>
							{#if attempt.state !== 'drafting'}<button class="btn quiet" onclick={() => (scoring = false)}>Back</button>{/if}
						</div>
					</section>
				{:else if current === 'failed'}
					<section class="panel step">
						<h2>No grade yet</h2>
						<p>{say('trial.gradingFailed', voice)}</p>
						<div class="actions">
							<button class="btn primary" disabled={busy} onclick={regrade}>Try grading again</button>
							<button class="btn" disabled={busy} onclick={beginScoring}>Score it myself</button>
							<button class="btn quiet" disabled={busy} onclick={discard}>Discard</button>
						</div>
					</section>
				{:else if current === 'result' && attempt?.result}
					{@const result = attempt.result}
					<section class="step">
						<div class="verdict" class:passed={result.passed}>
							<span class="total num">{result.score}</span>
							<div>
								<h2>{result.passed ? 'Passed' : 'Not yet'}</h2>
								<p class="secondary">
									{result.passed
										? say('trial.passed', voice)
										: result.overTime
											? say('trial.overTime', voice)
											: say('trial.notYetResult', voice)}
								</p>
								{#if attempt.selfScored}<p class="muted">Self-scored</p>{/if}
							</div>
						</div>
						<ul class="criteria">
							{#each result.criteria as c (c.criterion)}
								<li>
									<div class="row between">
										<span>{c.criterion}</span>
										<span class="mark" data-score={c.score}>{SCORE_LABEL[c.score] ?? c.score}</span>
									</div>
									{#if c.quote}<blockquote>{c.quote}</blockquote>{/if}
									<p class="secondary">{c.reason}</p>
								</li>
							{/each}
						</ul>
						{#if result.practise.length > 0}
							<h3>Practise next</h3>
							<ul class="practise">
								{#each result.practise as item (item)}<li>{item}</li>{/each}
							</ul>
						{/if}
						<div class="actions">
							<a class="btn" href="#/goals/{goalId}/trials">All trials</a>
							<button class={result.passed ? 'btn' : 'btn primary'} onclick={() => (attempt = undefined)}>Take it again</button>
						</div>
					</section>
				{/if}
			</div>

			<aside class="rubric panel" aria-label="Rubric">
				{#if current !== 'brief'}
					<!-- The brief is gone once the trial starts; the task stays in view beside the work. -->
					<h2>The task</h2>
					<p class="brief-task">{trial.task}</p>
				{/if}
				<h2>Rubric</h2>
				<p class="muted">Each scores met, partly or not met. A pass needs a high enough score and nothing unmet</p>
				<dl>
					{#each FIXED_CRITERIA as [name, meaning] (name)}
						{#if !(name === 'follow-ups' && (aiGrading === 'off' || attempt?.selfScored || scoring))}
							<dt>{name}</dt>
							<dd>{meaning}</dd>
						{/if}
					{/each}
					{#each trial.criteria as criterion (criterion)}
						<dt>specific</dt>
						<dd>{criterion}</dd>
					{/each}
				</dl>
			</aside>
		</div>
	{/if}
</div>

<style>
	.trial-screen {
		display: grid;
		gap: var(--sp-5);
	}
	header {
		display: grid;
		gap: var(--sp-1);
	}
	h1 {
		margin: 0;
	}
	h2 {
		margin: 0;
		font-size: var(--fs-4);
		font-weight: 500;
	}
	h3 {
		margin: var(--sp-2) 0 0;
		font-size: var(--fs-3);
		font-weight: 500;
	}
	p {
		margin: 0;
	}
	.back {
		font-size: var(--fs-1);
		text-decoration: none;
		justify-self: start;
	}
	.back:hover {
		color: var(--text);
	}
	.timer {
		justify-self: start;
		font-size: var(--fs-3);
		color: var(--accent-ink);
	}
	.timer.out {
		color: var(--short);
		font-family: var(--font-ui);
		font-size: var(--fs-2);
	}
	.layout {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 300px;
		gap: var(--sp-6);
		align-items: start;
	}
	.work {
		min-width: 0;
	}
	.step {
		display: grid;
		gap: var(--sp-3);
		justify-items: start;
	}
	.panel.step {
		padding: var(--sp-6);
	}
	.step > .field,
	.followup,
	.score,
	.criteria,
	.figures {
		width: 100%;
	}
	.task {
		font-size: var(--fs-3);
		max-width: 64ch;
	}
	.prose {
		resize: vertical;
		line-height: 1.5;
	}
	.code {
		font-family: var(--font-num);
		font-size: var(--fs-2);
		resize: vertical;
		tab-size: 4;
	}
	.note {
		font-size: var(--fs-1);
	}
	.row {
		display: flex;
		align-items: center;
		gap: var(--sp-2);
		flex-wrap: wrap;
	}
	.between {
		justify-content: space-between;
	}
	.pair {
		display: flex;
		align-items: center;
		gap: var(--sp-2);
	}
	.small-input {
		width: 84px;
	}
	.value-input {
		width: 148px;
	}
	.grow {
		flex: 1;
		min-width: 160px;
	}
	.figures,
	.criteria,
	.practise {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-2);
	}
	.actions {
		display: flex;
		align-items: center;
		gap: var(--sp-3);
		margin-top: var(--sp-2);
	}
	.actions a {
		text-decoration: none;
	}
	.saved {
		font-size: var(--fs-1);
	}
	.followup {
		display: grid;
		gap: var(--sp-2);
	}
	.score {
		display: grid;
		gap: var(--sp-2);
		margin: 0;
		padding: var(--sp-3) 0 0;
		border: 0;
		border-top: 1px solid var(--line);
	}
	.score legend {
		float: left;
		font-weight: 500;
		margin-bottom: var(--sp-2);
	}
	.choice {
		display: flex;
		align-items: center;
		gap: var(--sp-1);
		margin-right: var(--sp-3);
	}
	.verdict {
		display: flex;
		align-items: center;
		gap: var(--sp-5);
		margin-bottom: var(--sp-3);
	}
	.verdict .total {
		font-size: var(--fs-6);
		color: var(--short);
	}
	.verdict.passed .total {
		color: var(--met);
	}
	.criteria li {
		display: grid;
		gap: var(--sp-1);
		padding: var(--sp-3) 0;
		border-top: 1px solid var(--line);
	}
	.mark {
		font-size: var(--fs-1);
		color: var(--text-2);
	}
	.mark[data-score='2'] {
		color: var(--met);
	}
	.mark[data-score='0'] {
		color: var(--short);
	}
	blockquote {
		margin: 0;
		padding-left: var(--sp-3);
		border-left: 2px solid var(--line-strong);
		color: var(--text-2);
		font-size: var(--fs-2);
	}
	.practise li::before {
		content: '';
		display: inline-block;
		width: 6px;
		height: 6px;
		margin-right: var(--sp-2);
		border-radius: 50%;
		background: var(--accent);
		vertical-align: middle;
	}
	.rubric .brief-task {
		font-size: var(--fs-2);
		margin: 0 0 var(--sp-3);
		padding-bottom: var(--sp-4);
		border-bottom: 1px solid var(--line);
		line-height: 1.5;
		white-space: pre-wrap;
	}
	.rubric {
		position: sticky;
		top: var(--sp-5);
		display: grid;
		gap: var(--sp-3);
		padding: var(--sp-5);
	}
	.rubric p {
		font-size: var(--fs-1);
	}
	dl {
		margin: 0;
		display: grid;
		gap: var(--sp-1);
	}
	dt {
		font-size: var(--fs-1);
		color: var(--text-3);
	}
	dd {
		margin: 0 0 var(--sp-2);
		font-size: var(--fs-2);
	}
	.wait .line {
		width: 100%;
		height: 2px;
		background: var(--line);
		overflow: hidden;
		border-radius: 1px;
	}
	.wait .line span {
		display: block;
		width: 30%;
		height: 100%;
		background: var(--accent);
		animation: travel 1.4s var(--ease) infinite;
	}
	@keyframes travel {
		from {
			transform: translateX(-100%);
		}
		to {
			transform: translateX(340%);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.wait .line span {
			animation: none;
			width: 100%;
			opacity: 0.4;
		}
	}
	@media (max-width: 60rem) {
		.layout {
			grid-template-columns: minmax(0, 1fr);
		}
		.rubric {
			position: static;
			order: -1;
		}
	}
</style>
