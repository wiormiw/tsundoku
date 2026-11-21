// foldGoal inline, per fact count: the CPU cost of the fold itself, facts already in hand.
import type { Fact } from '@tsundoku/contracts';
import { DEFAULT_RULES, foldGoal } from '@tsundoku/engines';
import { goalFacts, todayFor } from './facts.ts';

const COUNTS = [50, 200, 1000, 10_000];
const PER_DAY = 3;

const asFacts = (rows: ReturnType<typeof goalFacts>): Fact[] =>
	rows.map((f, i) => ({ ...f, seq: String(i + 1), receivedAt: f.occurredAt }) as Fact);

console.log('facts | days | fold median | p99 | per fact');
for (const count of COUNTS) {
	const days = Math.ceil((count - 2) / 2.8);
	let facts = asFacts(goalFacts({ goalId: Bun.randomUUIDv7(), days, perDay: PER_DAY }));
	const today = todayFor(days);
	const runs = count >= 10_000 ? 60 : 400;
	const sample: number[] = [];
	for (let i = 0; i < runs + 200; i++) {
		const t0 = performance.now();
		const state = foldGoal({ facts, today, rules: DEFAULT_RULES });
		const dt = performance.now() - t0;
		if (i >= 200) sample.push(dt);
		if (i === 0 && state.phase === undefined) throw new Error('no state');
	}
	sample.sort((a, b) => a - b);
	const median = sample[Math.floor(sample.length / 2)]!;
	const p99 = sample[Math.floor(sample.length * 0.99)]!;
	console.log(
		`${facts.length} | ${days} | ${(median * 1000).toFixed(0)} us | ${(p99 * 1000).toFixed(0)} us | ${((median * 1e6) / facts.length).toFixed(2)} ns`,
	);
	facts = [];
}
