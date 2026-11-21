// Seeds goals with 90 days of realistic facts through appendFacts under asUser, into whatever
// DATABASE_URL (the app role) and DATABASE_MIGRATION_URL (the owner) name. Run it against a
// throwaway database, never the one you develop in. See README.md.
import { SQL } from 'bun';
import { appendFacts, asUser, BunSqlDatabase } from '@tsundoku/db';
import { silentLogger } from '@tsundoku/lib/log';
import { goalFacts } from './facts.ts';

const count = Number(Bun.argv[2] ?? 2000);
const days = Number(Bun.argv[3] ?? 90);
const ownerUrl = Bun.env['DATABASE_MIGRATION_URL']!;
const appUrl = Bun.env['DATABASE_URL']!;

const owner = new SQL({ url: ownerUrl, max: 2 });
const app = new BunSqlDatabase({
	url: appUrl,
	poolMax: 8,
	idleTimeoutS: 5,
	connectTimeoutS: 5,
	closeTimeoutS: 5,
	maxLifetimeS: 1800,
	checkTimeoutMs: 1000,
	slowQueryMs: 60_000,
	logger: silentLogger(),
});
const never = new AbortController().signal;

const began = performance.now();
const users = Array.from({ length: count }, () => ({
	userId: Bun.randomUUIDv7(),
	goalId: Bun.randomUUIDv7(),
}));
for (let i = 0; i < users.length; i += 500) {
	const slice = users.slice(i, i + 500);
	await owner`insert into "user" (id, name, email) select u, 'bench', u || '@bench.test' from unnest(${`{${slice.map((s) => s.userId).join(',')}}`}::uuid[]) as u`;
}
let facts = 0;
let next = 0;
await Promise.all(
	Array.from({ length: 8 }, async () => {
		for (let i = next++; i < users.length; i = next++) {
			const { userId, goalId } = users[i]!;
			const rows = goalFacts({ goalId, days, seed: i + 1 });
			const result = await asUser(app, { userId, signal: never, operation: 'seed' }, (tx) =>
				appendFacts(tx, userId, rows),
			);
			if (!result.ok) throw result.error;
			facts += rows.length;
		}
	}),
);
console.log(
	`seeded ${count} goals, ${facts} facts (${Math.round(facts / count)} per goal) in ${Math.round(performance.now() - began)} ms`,
);
await app[Symbol.asyncDispose]();
await owner.close();
