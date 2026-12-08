// What the mock answers, per command (snake_case, as invoked). Grown with each screen.
const signedIn = new URLSearchParams(location.search).get('mock') !== 'signedout';

export const fixtures: Record<string, unknown> = {
	session: { signedIn, email: 'joy@example.com', name: 'Joy' },
	sync_status: {
		state: 'idle',
		lastOk: new Date(Date.now() - 120_000).toISOString(),
		pending: 0,
	},
	device_settings: {
		theme: new URLSearchParams(location.search).get('theme') ?? 'dark',
		coachVoice: 'firm',
		morningReminder: '08:00',
		eveningReminder: '20:00',
		quickLogShortcut: 'Ctrl+Shift+L',
		startAtLogin: true,
	},
	api_base_url: 'http://127.0.0.1:4600',
};

// Two goals: one behind with debt, one young.
function history(
	pattern: string,
	start: string,
): { date: string; status: string; k: number | null }[] {
	const status: Record<string, string> = {
		m: 'met',
		s: 'short',
		o: 'offline',
		x: 'missed',
		k: 'skipped',
	};
	let k = 0;
	return [...pattern].map((c, i) => {
		const date = new Date(Date.parse(`${start}T00:00:00Z`) + i * 86_400_000)
			.toISOString()
			.slice(0, 10);
		const s = status[c] ?? 'met';
		const active = s !== 'offline' && s !== 'skipped';
		return { date, status: s, k: active ? k++ : null };
	});
}

const backendDays = history('mmmmsmmxmmommmsmmmmsmxmmmsmmommsmmmsmxmmmmsmmmsmmm', '2026-10-18');
const backend = {
	phase: 'running',
	today: '2026-12-07',
	endDate: '2027-08-26',
	activeDaysUsed: backendDays.filter((d) => d.k !== null).length,
	activeDaysTotal: 300,
	days: backendDays,
	required: [
		{ activityId: 'read', floor: 20, debtDue: 6, total: 26 },
		{ activityId: 'code', floor: 45, debtDue: 0, total: 45 },
		{ activityId: 'cards', floor: 1, debtDue: 0, total: 1 },
	],
	offlineToday: false,
	stale: false,
	markedOffline: [],
	debt: [{ activityId: 'read', amount: 6, overdue: false }],
	areas: [],
	allowance: [{ month: '2026-12', used: 1, cap: 4 }],
	bankruptcies: [],
};
const moneyDays = history('mmmm', '2026-12-03');
const money = {
	...backend,
	endDate: '2027-12-02',
	activeDaysUsed: 4,
	activeDaysTotal: 365,
	days: moneyDays,
	required: [{ activityId: 'budget', floor: 15, debtDue: 0, total: 15 }],
	debt: [],
	allowance: [{ month: '2026-12', used: 0, cap: 2 }],
};

const goalInfo = (id: string, title: string, range: number, start: string) => ({
	id,
	title,
	status: 'running',
	rangeActiveDays: range,
	startDate: start,
	timezone: 'Asia/Jakarta',
	offlineCapPerMonth: 4,
	areas: [{ id: `${id}-area`, name: title }],
});

fixtures.today = new URLSearchParams(location.search).has('empty')
	? []
	: [
			{
				goalId: 'g1',
				title: 'Cracked backend engineer',
				timezone: 'Asia/Jakarta',
				date: '2026-12-07',
				offlineToday: false,
				stale: false,
				phase: 'running',
				activities: [
					{
						activityId: 'read',
						name: 'Read Designing Data-Intensive Applications',
						unit: 'pages',
						floor: 20,
						debtDue: 6,
						total: 26,
						loggedToday: 14,
						done: false,
					},
					{
						activityId: 'code',
						name: 'Build the queue project',
						unit: 'minutes',
						floor: 45,
						debtDue: 0,
						total: 45,
						loggedToday: 45,
						done: true,
					},
					{
						activityId: 'cards',
						name: 'Review flashcards',
						unit: 'sessions',
						floor: 1,
						debtDue: 0,
						total: 1,
						loggedToday: 0,
						done: false,
					},
					{
						activityId: 'savings',
						name: 'Set up automated savings/investments',
						unit: 'done',
						floor: 1,
						debtDue: 0,
						total: 1,
						loggedToday: 0,
						done: false,
					},
				],
			},
			{
				goalId: 'g2',
				title: 'Financial freedom',
				timezone: 'Asia/Jakarta',
				date: '2026-12-07',
				offlineToday: false,
				stale: false,
				phase: 'running',
				activities: [
					{
						activityId: 'budget',
						name: 'Track spending',
						unit: 'minutes',
						floor: 15,
						debtDue: 0,
						total: 15,
						loggedToday: 0,
						done: false,
					},
				],
			},
		];
fixtures.goal_detail = ({ goalId }: Record<string, unknown>) =>
	goalId === 'g1'
		? {
				goal: goalInfo('g1', 'Cracked backend engineer', 300, '2026-10-18'),
				plan: null,
				planVersion: 1,
				state: backend,
			}
		: {
				goal: goalInfo('g2', 'Financial freedom', 365, '2026-12-03'),
				plan: null,
				planVersion: 1,
				state: money,
			};
fixtures.pending_ratings = [];

const act = (
	id: string,
	name: string,
	unit: string,
	floor: number,
	stretch: number,
	weekdays?: number[],
) => ({
	id,
	name,
	unit,
	floor,
	stretch,
	cadence: weekdays ? { kind: 'weekly', weekdays } : { kind: 'daily' },
});
const backendPlan = {
	areas: [
		{
			id: 'g1-area',
			name: 'Backend engineering',
			milestones: [
				{
					id: 'm1',
					title: 'Storage and retrieval',
					days: 60,
					activities: [
						act('read', 'Read Designing Data-Intensive Applications', 'pages', 20, 40),
						act('code', 'Build the queue project', 'minutes', 45, 90),
					],
				},
				{
					id: 'm2',
					title: 'Replication and partitioning',
					days: 90,
					activities: [
						act('read2', 'Read Designing Data-Intensive Applications', 'pages', 20, 40),
						act('cards', 'Review flashcards', 'sessions', 1, 2, [1, 3, 5]),
					],
				},
				{
					id: 'm3',
					title: 'Consensus',
					days: 150,
					activities: [act('raft', 'Build a Raft log', 'minutes', 60, 120)],
				},
			],
		},
	],
};
const detail = fixtures.goal_detail as (args: Record<string, unknown>) => Record<string, unknown>;
fixtures.goal_detail = (args: Record<string, unknown>) => {
	const page = detail(args);
	return args.goalId === 'g1' ? { ...page, plan: backendPlan } : page;
};
fixtures.goal_pages = [
	detail({ goalId: 'g2' }),
	{ ...detail({ goalId: 'g1' }), plan: backendPlan },
	{
		goal: { ...goalInfo('g3', 'Learn Japanese', 200, '2026-12-08'), status: 'drafting' },
		plan: null,
		planVersion: null,
		state: null,
	},
];
fixtures.mark_offline = null;
fixtures.retrospective = {
	phase: 'running',
	endDate: backend.endDate,
	activeDaysUsed: backend.activeDaysUsed,
	activeDaysTotal: 300,
	debt: backend.debt,
	areas: [],
	bankruptcies: [{ areaId: 'g1-area', date: '2026-11-02' }],
	days: { met: 36, short: 9, offline: 2, missed: 3 },
	activities: [
		{
			activityId: 'read',
			name: 'Read Designing Data-Intensive Applications',
			unit: 'pages',
			amount: 912,
			days: 44,
		},
		{
			activityId: 'code',
			name: 'Build the queue project',
			unit: 'minutes',
			amount: 2310,
			days: 41,
		},
		{ activityId: 'cards', name: 'Review flashcards', unit: 'sessions', amount: 19, days: 19 },
	],
};

// The wizard: `?draft=failed` makes the planner fail.
const g3 =
	fixtures.goal_pages instanceof Array
		? (fixtures.goal_pages as Record<string, unknown>[])[2]
		: null;
const detailWithPlan = fixtures.goal_detail as (args: Record<string, unknown>) => unknown;
fixtures.goal_detail = (args: Record<string, unknown>) =>
	args.goalId === 'g3' ? g3 : detailWithPlan(args);
fixtures.account_settings = {
	timezone: 'Asia/Jakarta',
	emailReminders: true,
	llmEnabled: true,
	stale: false,
};
fixtures.create_goal = ({ body }: Record<string, unknown>) => {
	const b = body as {
		title: string;
		areas: { name: string }[];
		rangeActiveDays: number;
		startDate: string;
	};
	return {
		id: 'g3',
		title: b.title,
		status: 'drafting',
		rangeActiveDays: b.rangeActiveDays,
		startDate: b.startDate,
		timezone: 'Asia/Jakarta',
		offlineCapPerMonth: null,
		areas: b.areas.map((a, i) => ({ id: `g3-area-${i}`, name: a.name })),
	};
};
fixtures.draft = null;
fixtures.request_draft = {
	id: 'd1',
	state: 'requested',
	proposal: null,
	error: null,
	requestedAt: new Date().toISOString(),
};
fixtures.approve_plan = null;
fixtures.revise_plan = null;
fixtures.prolong_goal = null;
fixtures.end_goal = null;
fixtures.rename_goal = null;
fixtures.shortcut_error =
	"Global shortcuts are not available on this desktop. Bind `tsundoku --quick-log` in your system's shortcut settings";
fixtures.set_device_settings = null;
fixtures.update_account_settings = ({ body }: Record<string, unknown>) => ({
	...(fixtures.account_settings as object),
	...(body as object),
});

// Trials. `?trial=` picks the open attempt's state on milestone m2 (drafting, asking, answering,
// grading, grading_failed, passed, not_yet, overtime, handed: self-scoring after the hand-in), `?evidence=` its kind (code, figures,
// text), `?ai=off` turns grading off, `?help=` the hint's state (ready, pending, failed).
const query = new URLSearchParams(location.search);
const minutesFromNow = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const rubric = (evidence: string, timeLimitMin?: number) => ({
	task:
		evidence === 'figures'
			? 'Show an emergency fund that covers three months, and explain how you sized it'
			: evidence === 'text'
				? 'Explain why leader-based replication needs a log, with one failure it prevents'
				: 'Explain leader-based replication and build a follower that applies the leader log in order',
	evidence,
	criteria:
		evidence === 'figures'
			? ['the months covered follow from your own monthly spending']
			: [
					'explains why followers must apply writes in the leader order',
					'names what happens when the leader fails',
				],
	timeLimitMin,
});
const graded = (passed: boolean, overTime = false) => ({
	criteria: [
		{
			criterion: 'correct',
			score: 2,
			quote: 'followers apply the same log in the same order',
			reason: 'Accurate.',
		},
		{
			criterion: 'complete',
			score: passed ? 2 : 1,
			quote: 'the follower replays the log',
			reason: passed ? 'Covers the task.' : 'Catch-up after a gap is missing.',
		},
		{
			criterion: 'limits',
			score: passed ? 1 : 0,
			quote: 'when the leader dies',
			reason: passed ? 'Split brain is named, not explained.' : 'No limit is named.',
		},
		{
			criterion: 'follow-ups',
			score: 2,
			quote: 'it asks for the log from its last offset',
			reason: 'Sound answers.',
		},
		{
			criterion: 'explains why followers must apply writes in the leader order',
			score: 2,
			quote: 'same order, same state',
			reason: 'Says it plainly.',
		},
	],
	score: passed ? 90 : 70,
	passed,
	overTime,
	practise: passed
		? []
		: [
				'Say what breaks when two nodes both think they lead',
				'Show how a follower catches up after a gap',
			],
});
const evidenceOf = (kind: string) =>
	kind === 'figures'
		? {
				kind,
				figures: [
					{ label: 'Monthly spending', value: 6500000, unit: 'IDR' },
					{ label: 'Emergency fund', value: 21000000, unit: 'IDR' },
				],
				habit: 'Auto-transfer ran 4 of 4 weeks',
			}
		: kind === 'text'
			? { kind, answer: 'Without a log the follower cannot tell which write came first.' }
			: {
					kind: 'code',
					snippet:
						'fn apply(log: &[Entry], state: &mut State) {\n    for entry in log {\n        state.apply(entry);\n    }\n}',
					timeTakenMin: 24,
					testsPassed: 5,
					testsTotal: 6,
				};
const attemptOf = (milestoneId: string, state: string, over: Record<string, unknown> = {}) => {
	const { kind: given, ...rest } = over;
	const kind = (given as string | undefined) ?? 'code';
	const timed = kind === 'code' ? 30 : undefined;
	const finished = state === 'passed' || state === 'not_yet';
	return {
		id: `${milestoneId}-${state}`,
		goalId: 'g1',
		milestoneId,
		state,
		rubric: rubric(kind, timed),
		explanation:
			state === 'drafting'
				? 'A leader takes every write and appends it to its log. Followers'
				: 'A leader takes every write and appends it to its log; followers apply the same log in the same order, so every replica reaches the same state.',
		evidence: evidenceOf(kind),
		followups:
			state === 'drafting' || state === 'asking'
				? []
				: [
						{
							question: 'What does a follower do after it was offline for an hour?',
							answer: state === 'answering' ? null : 'It asks for the log from its last offset.',
						},
						{
							question: 'What happens when the leader dies mid-write?',
							answer:
								state === 'answering'
									? null
									: 'A new leader is elected; the half-written entry may be lost.',
						},
					],
		result: finished ? graded(state === 'passed') : null,
		selfScored: Boolean(over.selfScored),
		provider: finished && !over.selfScored ? 'groq' : null,
		startedAt: timed ? minutesFromNow(-26) : '2026-12-06T10:00:00.000Z',
		submittedAt: state === 'drafting' ? null : '2026-12-06T10:24:00.000Z',
		deadline: timed ? minutesFromNow(4) : null,
		...rest,
	};
};
const openState = query.get('trial') ?? 'drafting';
const openAttempt =
	openState === 'overtime'
		? attemptOf('m2', 'not_yet', {
				kind: query.get('evidence') ?? 'code',
				result: graded(false, true),
			})
		: openState === 'handed'
			? attemptOf('m2', 'drafting', {
					kind: query.get('evidence') ?? 'code',
					submittedAt: minutesFromNow(-1),
				})
			: attemptOf('m2', openState, { kind: query.get('evidence') ?? 'code' });
const trialMilestone = (
	id: string,
	title: string,
	started: boolean,
	attempts: unknown[],
	kind = 'code',
	helpCount = 0,
) => ({
	milestoneId: id,
	title,
	trial: rubric(kind, kind === 'code' ? 30 : undefined),
	helpCount,
	started,
	attempts,
});
fixtures.trial_record = {
	cached: query.has('cached'),
	record: {
		aiGrading: query.get('ai') === 'off' ? 'off' : 'available',
		providers: ['groq', 'openrouter'],
		milestones: [
			trialMilestone(
				'm1',
				'Storage and retrieval',
				true,
				[attemptOf('m1', 'passed'), attemptOf('m1', 'not_yet')],
				'code',
				2,
			),
			trialMilestone(
				'm2',
				'Replication and partitioning',
				true,
				[openAttempt],
				query.get('evidence') ?? 'code',
				1,
			),
			trialMilestone('m4', 'Batch processing', true, [], 'text'),
			trialMilestone('m5', 'Stream processing', true, [
				attemptOf('m5', 'not_yet', { result: graded(false, true) }),
			]),
			trialMilestone(
				'm6',
				'Emergency fund',
				true,
				[attemptOf('m6', 'passed', { kind: 'figures', selfScored: true })],
				'figures',
			),
			trialMilestone('m3', 'Consensus', false, []),
			{
				milestoneId: 'm7',
				title: 'Review',
				trial: null,
				helpCount: 0,
				started: false,
				attempts: [],
			},
		],
	},
};
fixtures.start_attempt = attemptOf('m2', 'drafting', {
	kind: query.get('evidence') ?? 'code',
	explanation: '',
	followups: [],
});
fixtures.save_attempt = openAttempt;
fixtures.discard_attempt = null;
fixtures.submit_attempt = attemptOf('m2', 'asking');
fixtures.answer_attempt = attemptOf('m2', 'grading');
fixtures.regrade_attempt = attemptOf('m2', 'grading');
fixtures.self_score_attempt = attemptOf('m2', 'passed', { selfScored: true });
const HINTS: Record<string, string> = {
	nudge: 'What does a follower need from the leader to apply writes in the same order?',
	approach:
		'Number each write. A follower that sees the numbers can apply them in order and ask for any it missed.',
	explain:
		'The log is the order. The leader appends each write with the next number; followers apply entries strictly by number, so all replicas pass through the same states. A follower that falls behind asks for the log from its last applied number.',
};
const helpState = query.get('help') ?? 'ready';
fixtures.request_help = ({ body }: Record<string, unknown>) => ({
	requestId: (body as { rung: string }).rung,
	state: helpState,
	hint: helpState === 'ready' ? HINTS[(body as { rung: string }).rung] : null,
});
fixtures.help = ({ helpId }: Record<string, unknown>) => ({
	requestId: helpId,
	state: helpState,
	hint: helpState === 'ready' ? HINTS[helpId as string] : null,
});
fixtures.open_in_main = null;
if (query.get('ai') === 'off')
	fixtures.account_settings = { ...(fixtures.account_settings as object), llmEnabled: false };
// Today: one trial ready, one never passed.
for (const goal of fixtures.today as { goalId: string; trials?: unknown[] }[])
	goal.trials =
		goal.goalId === 'g1'
			? [
					{ milestoneId: 'm2', title: 'Replication and partitioning', kind: 'ready' },
					{ milestoneId: 'm5', title: 'Stream processing', kind: 'notYetPassed' },
				]
			: [];
