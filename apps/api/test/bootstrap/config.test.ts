import { describe, expect, test } from 'bun:test';
import { loadEnv } from '@tsundoku/lib/config';
import { createEngine } from '#src/infra/engine.ts';
import {
	assertEnvBudgets,
	assertEnvSafe,
	Env,
	llmProviders,
	rulesFromEnv,
	speechProvider,
} from '#src/bootstrap/config.ts';

const required = {
	DATABASE_URL: 'postgres://u:p@127.0.0.1:4632/db',
	VALKEY_URL: 'redis://127.0.0.1:4679',
	AUTH_SECRET: 'x'.repeat(32),
};

describe('Env', () => {
	test('loadEnv lists every bad key', () => {
		let message = '';
		try {
			loadEnv(Env, { PORT: 'abc', DATABASE_URL: 'nope' });
		} catch (error) {
			message = (error as Error).message;
		}
		expect(message).toContain('PORT');
		expect(message).toContain('DATABASE_URL');
		expect(message).toContain('VALKEY_URL');
	});

	test('defaults fill an empty env except required URLs', () => {
		const env = loadEnv(Env, required);
		expect(env).toMatchObject({
			PORT: 4600,
			ROLE: 'all',
			DB_POOL_MAX: 10,
			DB_IDLE_TIMEOUT_S: 30,
			DB_CONNECT_TIMEOUT_S: 5,
			DB_CLOSE_TIMEOUT_S: 5,
			DB_STATEMENT_TIMEOUT_MS: 5000,
			DB_LOCK_TIMEOUT_MS: 2000,
			DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: 10_000,
			DB_SLOW_QUERY_MS: 200,
			VALKEY_CONNECT_TIMEOUT_MS: 2000,
			REQUEST_TIMEOUT_MS: 10_000,
			DRAIN_TIMEOUT_MS: 10_000,
			PRE_STOP_DELAY_MS: 3000,
			SHUTDOWN_TIMEOUT_MS: 30_000,
			OTEL_SERVICE_NAME: 'tsundoku-api',
			OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4617',
			OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc',
			OBSERVABILITY_LEVEL: 'traces-sampled',
			TRACE_SAMPLE_RATIO: 0.1,
			DEBUG_ROUTES: false,
			AUTH_BASE_URL: 'http://127.0.0.1:4600',
			SIGNUP_ENABLED: false,
			NATIVE_REDIRECT_URIS: ['tsundoku://auth/callback'],
			MAIL_TRANSPORT: 'log',
		});
		expect(env.LLM_PRIMARY_API_KEY).toBeUndefined();
	});

	test('config defaults to grpc on 4617', () => {
		const env = loadEnv(Env, required);
		expect(env.OTEL_EXPORTER_OTLP_PROTOCOL).toBe('grpc');
		expect(env.OTEL_EXPORTER_OTLP_ENDPOINT).toBe('http://localhost:4617');
		expect(() => loadEnv(Env, { ...required, OTEL_EXPORTER_OTLP_PROTOCOL: 'udp' })).toThrow(
			'OTEL_EXPORTER_OTLP_PROTOCOL',
		);
	});

	test('an empty value counts as unset', () => {
		expect(loadEnv(Env, { ...required, PORT: '', LLM_PRIMARY_MODEL: '' }).PORT).toBe(4600);
	});

	test('the ratio must be within 0 and 1', () => {
		expect(() => loadEnv(Env, { ...required, TRACE_SAMPLE_RATIO: '1.5' })).toThrow(
			'TRACE_SAMPLE_RATIO',
		);
	});

	test('drain plus pre-stop delay must fit inside the shutdown deadline', () => {
		const env = loadEnv(Env, required);
		expect(() => assertEnvBudgets(env)).not.toThrow();
		expect(() => assertEnvBudgets({ ...env, SHUTDOWN_TIMEOUT_MS: 13_000 })).toThrow(
			'DRAIN_TIMEOUT_MS + PRE_STOP_DELAY_MS',
		);
	});

	test('the workers stop and both pool closes count against the shutdown deadline too', () => {
		const env = loadEnv(Env, required);
		const used =
			env.PRE_STOP_DELAY_MS +
			env.DRAIN_TIMEOUT_MS +
			env.WORKER_CANCEL_TIMEOUT_MS +
			2 * env.DB_CLOSE_TIMEOUT_S * 1000;
		// The first sum (pre-stop + drain) fits in 17000; adding the stop and the closes does not.
		const tooShort = assertEnvBudgets.bind(null, { ...env, SHUTDOWN_TIMEOUT_MS: 17_000 });
		expect(tooShort).toThrow('DB_CLOSE_TIMEOUT_S');
		expect(tooShort).toThrow('WORKER_CANCEL_TIMEOUT_MS');
		expect(() => assertEnvBudgets({ ...env, SHUTDOWN_TIMEOUT_MS: used })).toThrow();
		expect(() => assertEnvBudgets({ ...env, SHUTDOWN_TIMEOUT_MS: used + 1 })).not.toThrow();
		// A longer cancel bound alone can push the sum over.
		expect(() =>
			assertEnvBudgets({ ...env, WORKER_CANCEL_TIMEOUT_MS: env.WORKER_CANCEL_TIMEOUT_MS + 6000 }),
		).toThrow('WORKER_CANCEL_TIMEOUT_MS');
	});

	test('the respawn delay and the cancel timeout are config with defaults', () => {
		const env = loadEnv(Env, required);
		expect(env).toMatchObject({ WORKER_RESPAWN_DELAY_MS: 1000, WORKER_CANCEL_TIMEOUT_MS: 1000 });
		expect(() => loadEnv(Env, { ...required, WORKER_RESPAWN_DELAY_MS: '5' })).toThrow(
			'WORKER_RESPAWN_DELAY_MS',
		);
		expect(() => loadEnv(Env, { ...required, WORKER_CANCEL_TIMEOUT_MS: '0' })).toThrow(
			'WORKER_CANCEL_TIMEOUT_MS',
		);
	});

	test('CACHE_TTL_JITTER_RATIO defaults to 0.15 and must be in [0, 1)', () => {
		expect(loadEnv(Env, required).CACHE_TTL_JITTER_RATIO).toBe(0.15);
		expect(loadEnv(Env, { ...required, CACHE_TTL_JITTER_RATIO: '0' }).CACHE_TTL_JITTER_RATIO).toBe(
			0,
		);
		for (const bad of ['1', '-0.1', 'abc', '1.5']) {
			expect(() => loadEnv(Env, { ...required, CACHE_TTL_JITTER_RATIO: bad })).toThrow(
				'CACHE_TTL_JITTER_RATIO',
			);
		}
	});

	test.each([
		'HEALTH_CHECK_TIMEOUT_MS',
		'RATE_LIMIT_TIMEOUT_MS',
		'STATE_CACHE_TIMEOUT_MS',
	] as const)('%s must fit inside the request deadline', (key) => {
		const env = loadEnv(Env, required);
		const deadline = env.REQUEST_TIMEOUT_MS;
		expect(() => assertEnvBudgets({ ...env, [key]: deadline })).toThrow(key);
		expect(() => assertEnvBudgets({ ...env, [key]: deadline - 1 })).not.toThrow();
	});

	test('the fold timeout plus the kill grace must fit inside the request deadline', () => {
		const env = loadEnv(Env, required);
		expect(env.WORKER_KILL_GRACE_MS).toBe(2000);
		expect(() => assertEnvBudgets({ ...env, FOLD_TIMEOUT_MS: env.REQUEST_TIMEOUT_MS })).toThrow(
			'FOLD_TIMEOUT_MS',
		);
		const grace = env.REQUEST_TIMEOUT_MS - env.FOLD_TIMEOUT_MS;
		expect(() => assertEnvBudgets({ ...env, WORKER_KILL_GRACE_MS: grace })).toThrow(
			'WORKER_KILL_GRACE_MS',
		);
		expect(() => assertEnvBudgets({ ...env, WORKER_KILL_GRACE_MS: grace - 1 })).not.toThrow();
	});

	test('the workers pools, the API pool and the control pools must fit in DB_MAX_CONNECTIONS', () => {
		const env = loadEnv(Env, required);
		expect(env.DB_MAX_CONNECTIONS).toBe(90);
		expect(() => assertEnvBudgets(env)).not.toThrow();
		// 20 workers x (2 + 1) + 10 + 2 = 72 fits in 90; 30 x 3 + 12 = 102 does not.
		expect(() => assertEnvBudgets({ ...env, WORKER_POOL_SIZE: 20 })).not.toThrow();
		expect(() => assertEnvBudgets({ ...env, WORKER_POOL_SIZE: 30 })).toThrow('DB_MAX_CONNECTIONS');
		expect(() =>
			assertEnvBudgets({ ...env, WORKER_POOL_SIZE: 20, DB_MAX_CONNECTIONS: 71 }),
		).toThrow('72');
	});

	test('the worker pool defaults to the cores minus two, between one and four', () => {
		const env = loadEnv(Env, required);
		expect(env.WORKER_POOL_SIZE).toBe(Math.min(Math.max(1, navigator.hardwareConcurrency - 2), 4));
		// The default always fits the connection budget, whatever the machine.
		expect(() => assertEnvBudgets(env)).not.toThrow();
		expect(loadEnv(Env, { ...required, WORKER_POOL_SIZE: '3' }).WORKER_POOL_SIZE).toBe(3);
		expect(env).toMatchObject({
			WORKER_DB_POOL_MAX: 2,
			WORKER_QUEUE_MAX: 1000,
			FOLD_TIMEOUT_MS: 5000,
			WORKER_START_TIMEOUT_MS: 5000,
		});
	});

	test('only the rules a key sets are overrides; the engine fills in the rest', () => {
		expect(rulesFromEnv(loadEnv(Env, required))).toEqual({});
		const tuned = loadEnv(Env, {
			...required,
			RULE_BASE_MULTIPLIER: '1.4',
			RULE_DUE_WINDOW_DAYS: '3',
		});
		expect(rulesFromEnv(tuned)).toEqual({ baseMultiplier: 1.4, dueWindowDays: 3 });
		expect(() => loadEnv(Env, { ...required, RULE_TUNE_STEP: 'x' })).toThrow('RULE_TUNE_STEP');
	});

	// The check lives in the engine, beside the defaults; the API calls it at startup.
	test('every rule setting is a rule the engine knows, and incoherent ones are refused', () => {
		const engine = createEngine(loadEnv(Env, required).ENGINE_LIBRARY_PATH);
		const all = Object.fromEntries(
			Object.keys(Env.entries)
				.filter((key) => key.startsWith('RULE_'))
				.map((key) => [key, '1']),
		);
		// Every name known (an unknown one throws), and 1 everywhere happens to cohere.
		expect(engine.rulesKey(rulesFromEnv(loadEnv(Env, { ...required, ...all })))).toBe(
			'bankruptcyFloorRatio=1;bankruptcyReplanScale=1;baseMax=1;baseMin=1;baseMultiplier=1;' +
				'dailyCapRatio=1;dueWindowDays=1;escalationStep=1;multiplierMax=1;tuneStep=1',
		);
		const keyOf = (overrides: Record<string, string>) =>
			engine.rulesKey(rulesFromEnv(loadEnv(Env, { ...required, ...overrides })));
		expect(keyOf({})).toContain('baseMultiplier=1.25');
		expect(keyOf({ RULE_BASE_MAX: '1.5' })).toContain('baseMax=1.5');
		expect(() => keyOf({ RULE_BASE_MULTIPLIER: '1.05' })).toThrow('baseMin <= baseMultiplier');
		expect(() => keyOf({ RULE_DUE_WINDOW_DAYS: '2.5' })).toThrow('engine tsundoku_rules_key');
	});

	test('debug routes are refused in production', () => {
		const prod = loadEnv(Env, { ...required, NODE_ENV: 'production', DEBUG_ROUTES: 'true' });
		expect(() => assertEnvSafe(prod)).toThrow('DEBUG_ROUTES');
		const dev = loadEnv(Env, { ...required, DEBUG_ROUTES: 'true' });
		expect(() => assertEnvSafe(dev)).not.toThrow();
	});
});

describe('auth settings', () => {
	test('a short AUTH_SECRET is rejected by name', () => {
		expect(() => loadEnv(Env, { ...required, AUTH_SECRET: 'short' })).toThrow('AUTH_SECRET');
	});

	test('NATIVE_REDIRECT_URIS is trimmed and drops empty items', () => {
		const env = loadEnv(Env, { ...required, NATIVE_REDIRECT_URIS: ' a , ,b ' });
		expect(env.NATIVE_REDIRECT_URIS).toEqual(['a', 'b']);
	});

	test('Google needs both its id and its secret', () => {
		const idOnly = loadEnv(Env, { ...required, GOOGLE_CLIENT_ID: 'id' });
		expect(() => assertEnvSafe(idOnly)).toThrow('GOOGLE_CLIENT_ID');
		const secretOnly = loadEnv(Env, { ...required, GOOGLE_CLIENT_SECRET: 's' });
		expect(() => assertEnvSafe(secretOnly)).toThrow('GOOGLE_CLIENT_SECRET');
		const both = loadEnv(Env, { ...required, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's' });
		expect(() => assertEnvSafe(both)).not.toThrow();
	});

	test('the log mailer is refused in production', () => {
		const prod = loadEnv(Env, { ...required, NODE_ENV: 'production', MAIL_TRANSPORT: 'log' });
		expect(() => assertEnvSafe(prod)).toThrow('MAIL_TRANSPORT');
	});
});

// A key may be named commented out (`# RULE_BASE_MULTIPLIER=1.25`): one whose default lives
// elsewhere is documented without being set.
test('.env.example parses and names every Env key', async () => {
	const text = await Bun.file(`${import.meta.dir}/../../../../.env.example`).text();
	const named = new Set(
		text.split('\n').flatMap((line) => /^(?:# )?([A-Z_]+)=/.exec(line)?.[1] ?? []),
	);
	const values = Object.fromEntries(
		text
			.split('\n')
			.filter((line) => /^[A-Z_]+=/.test(line))
			.map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
	);
	expect(Object.keys(Env.entries).filter((key) => !named.has(key))).toEqual([]);
	// AUTH_SECRET is deliberately empty in the example: the operator generates it.
	expect(() => loadEnv(Env, { ...values, AUTH_SECRET: 'x'.repeat(32) })).not.toThrow();
});

describe('AI providers', () => {
	const env = (values: Record<string, string>) =>
		loadEnv(Env, {
			DATABASE_URL: 'postgres://u:p@h/db',
			VALKEY_URL: 'redis://h',
			AUTH_SECRET: 'x'.repeat(32),
			...values,
		});

	test('a provider counts when it has a key; blank URLs and models mean the defaults', () => {
		expect(llmProviders(env({}))).toEqual([]);
		const [primary] = llmProviders(
			env({ LLM_PRIMARY_API_KEY: 'k', LLM_PRIMARY_BASE_URL: '', LLM_PRIMARY_MODEL: '' }),
		);
		expect(primary).toMatchObject({ baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'k' });
		expect(primary?.model).not.toBe('');
	});

	test('speech goes to the local transcriber when one is set, else to the primary provider', () => {
		expect(speechProvider(env({}))).toBeUndefined();
		expect(speechProvider(env({ LLM_PRIMARY_API_KEY: 'k' }))).toMatchObject({
			name: 'primary',
			apiKey: 'k',
			model: 'whisper-large-v3-turbo',
		});
		const local = { LLM_PRIMARY_API_KEY: 'k', SPEECH_BASE_URL: 'http://127.0.0.1:4699/v1' };
		expect(speechProvider(env(local))).toEqual({
			name: 'speech',
			baseUrl: 'http://127.0.0.1:4699/v1',
			apiKey: '',
			model: 'whisper-large-v3-turbo',
		});
	});
});
