import { afterAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { StateView } from '@tsundoku/contracts';
import { captureLogger } from '@tsundoku/lib/testing';
import { DEFAULT_RULES } from '@tsundoku/engines/rules';
import { createStateCache, stateCachePrefix } from '#src/infra/state-cache.ts';
import { isValkeyReachable, openValkey } from '../support/infra.ts';
import { stateCacheContract } from './state-cache.contract.ts';

const live = await isValkeyReachable();
const valkey = openValkey();
if (live) await valkey.start(AbortSignal.timeout(2000));
afterAll(() => valkey[Symbol.asyncDispose]());

const prefix = `test:state:${Bun.randomUUIDv7()}:`;
const cache = (ttlS: number) =>
	createStateCache(valkey, {
		prefix,
		ttlS,
		jitterRatio: 0.15,
		timeoutMs: 1000,
		logger: captureLogger().logger,
	});
const view = async () =>
	v.parse(
		StateView,
		await Bun.file(
			new URL('../../../../packages/contracts/samples/StateView.json', import.meta.url),
		).json(),
	);

describe.skipIf(!live)('valkey state cache', () => {
	stateCacheContract(
		cache,
		(ms) => Bun.sleep(ms),
		() => Bun.randomUUIDv7(),
	);

	test('the entry carries a ttl within 15 % of the setting', async () => {
		const key = Bun.randomUUIDv7();
		await cache(100).set(key, await view(), AbortSignal.timeout(1000));
		const ms = Number(await valkey.command.send('PTTL', [`${prefix}${key}`]));
		expect(ms).toBeGreaterThan(84_000);
		expect(ms).toBeLessThanOrEqual(115_000);
	});

	test("caches built under different rules do not see each other's entries", async () => {
		const build = (rules: typeof DEFAULT_RULES) =>
			createStateCache(valkey, {
				prefix: `${prefix}${stateCachePrefix(rules)}`,
				ttlS: 60,
				jitterRatio: 0.15,
				timeoutMs: 1000,
				logger: captureLogger().logger,
			});
		const before = build(DEFAULT_RULES);
		const after = build({ ...DEFAULT_RULES, baseMultiplier: DEFAULT_RULES.baseMultiplier + 0.5 });
		const key = Bun.randomUUIDv7();
		const signal = AbortSignal.timeout(1000);
		await before.set(key, await view(), signal);
		expect(await before.get(key, signal)).toBeDefined();
		expect(await after.get(key, signal)).toBeUndefined();
		expect(await build(DEFAULT_RULES).get(key, signal)).toBeDefined();
	});

	test('an entry that is not a state view reads as a miss', async () => {
		const key = Bun.randomUUIDv7();
		await valkey.command.send('SET', [`${prefix}${key}`, '{"nonsense":true}', 'EX', '60']);
		expect(await cache(60).get(key, AbortSignal.timeout(1000))).toBeUndefined();
	});
});

describe('valkey state cache, Valkey unreachable', () => {
	test('it fails open: a miss on get, nothing on set, a warning each', async () => {
		const { logger, lines } = captureLogger();
		const dead = openValkey('redis://127.0.0.1:1');
		const down = createStateCache(dead, {
			prefix,
			ttlS: 60,
			jitterRatio: 0.15,
			timeoutMs: 50,
			logger,
		});
		expect(await down.get('k', new AbortController().signal)).toBeUndefined();
		await down.set('k', await view(), new AbortController().signal);
		expect(lines.filter((l) => l['msg'] === 'state cache unavailable').length).toBe(2);
		await dead[Symbol.asyncDispose]();
	});

	test('a caller that aborted is not mistaken for a cache failure', async () => {
		const dead = openValkey('redis://127.0.0.1:1');
		const down = createStateCache(dead, {
			prefix,
			ttlS: 60,
			jitterRatio: 0.15,
			timeoutMs: 5000,
			logger: captureLogger().logger,
		});
		const gone = new AbortController();
		const reason = new Error('client left');
		const pending = down.get('k', gone.signal);
		gone.abort(reason);
		await expect(pending).rejects.toBe(reason);
		await dead[Symbol.asyncDispose]();
	});
});
