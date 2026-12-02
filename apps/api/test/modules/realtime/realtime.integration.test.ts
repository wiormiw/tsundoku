import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { ErrorCode } from '@tsundoku/lib/errors';
import { Lifecycle } from '@tsundoku/lib/lifecycle';
import { silentLogger } from '@tsundoku/lib/log';
import { systemClock } from '@tsundoku/lib/time';
import type { RealtimeTicketView, ServerEvent } from '@tsundoku/contracts';
import { createApp } from '#src/bootstrap/app.ts';
import { RealtimeHub } from '#src/infra/realtime-hub.ts';
import { createRealtimeModule } from '#src/modules/realtime/realtime.module.ts';
import { httpLimits } from '../../support/app.ts';
import { defaults } from '../../support/env.ts';
import {
	isMigrated,
	isPostgresReachable,
	isValkeyReachable,
	openDatabase,
	openValkey,
	ownerDatabaseUrl,
} from '../../support/infra.ts';
import { memoryTickets } from '../../support/realtime-tickets.ts';
import { serveOnLoopback } from '../../support/serve.ts';

const live =
	(await isValkeyReachable()) &&
	(await isPostgresReachable()) &&
	(await isMigrated(ownerDatabaseUrl));
const signal = () => AbortSignal.timeout(5000);

const valkey = openValkey();
const database = openDatabase();
if (live) {
	await valkey.start(signal());
	await database.start(signal());
}
afterAll(async () => {
	await valkey[Symbol.asyncDispose]();
	await database[Symbol.asyncDispose]();
});

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const done of cleanup.splice(0).reverse()) await done();
});

/** The realtime module on a real loopback server. The bearer token is the user id. */
async function world(maxPerUser = defaults.WS_MAX_PER_USER) {
	const logger = silentLogger();
	const lifecycle = new Lifecycle(logger);
	lifecycle.markReady();
	const hub = new RealtimeHub({ valkey, maxPerUser, logger });
	await hub.start(signal());
	const app = createApp({
		logger,
		lifecycle,
		modules: [
			createRealtimeModule({
				database,
				logger,
				tickets: memoryTickets(systemClock),
				hub,
				lifecycle,
				budgetMs: defaults.REQUEST_TIMEOUT_MS,
				ticketTtlS: defaults.REALTIME_TICKET_TTL_S,
			}),
		],
		authenticate: async (headers) => {
			const id = headers.get('authorization')?.replace('Bearer ', '');
			return id
				? { user: { id, email: 'a@example.test', name: 'T', emailVerified: true }, sessionId: 's' }
				: undefined;
		},
		...httpLimits,
		debugRoutes: false,
	});
	const server = serveOnLoopback((request, s) => app.fetch(request, s));
	cleanup.push(
		() => server.stop(true),
		() => hub.closeAll(),
	);

	const ticket = async (userId: string) => {
		const response = await app.request('/realtime/ticket', {
			method: 'POST',
			headers: { authorization: `Bearer ${userId}` },
		});
		expect(response.status).toBe(200);
		return ((await response.json()) as RealtimeTicketView).ticket;
	};

	const connect = async (userId: string) => {
		const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?ticket=${await ticket(userId)}`);
		const events: ServerEvent[] = [];
		const closed = new Promise<CloseEvent>((resolve) => (ws.onclose = resolve));
		ws.onmessage = (e) => events.push(JSON.parse(String(e.data)) as ServerEvent);
		await new Promise((resolve, reject) => {
			ws.onopen = resolve;
			ws.onerror = reject;
		});
		cleanup.push(() => ws.close());
		/** The first event of `type` from here on, waiting up to 2 s for it. */
		const next = async (type: ServerEvent['type']) => {
			const deadline = Date.now() + 2000;
			while (Date.now() < deadline) {
				const at = events.findIndex((e) => e.type === type);
				if (at >= 0) return events.splice(at, 1)[0]!;
				await Bun.sleep(5);
			}
			throw new Error(`no ${type} in 2 s; got ${JSON.stringify(events)}`);
		};
		return { ws, events, closed, next, send: (frame: unknown) => ws.send(JSON.stringify(frame)) };
	};

	return { app, hub, ticket, connect };
}

describe.skipIf(!live)('realtime', () => {
	test('a ticket needs a session', async () => {
		const { app } = await world();
		expect((await app.request('/realtime/ticket', { method: 'POST' })).status).toBe(401);
	});

	test('hello is answered with the last seq and whether to pull; ping with pong', async () => {
		const { connect } = await world();
		const client = await connect(Bun.randomUUIDv7());
		client.send({ type: 'hello', v: 1, data: { lastSeq: '0' } });
		expect(await client.next('welcome')).toEqual({
			type: 'welcome',
			v: 1,
			data: { lastSeq: '0', pull: false },
		});
		client.send({ type: 'ping', v: 1 });
		expect(await client.next('pong')).toEqual({ type: 'pong', v: 1, data: {} });
	});

	test('a ticket opens one socket: used, unknown or missing is 401 before any upgrade', async () => {
		const { app, ticket } = await world();
		const upgrade = { upgrade: 'websocket' };
		const pass = await ticket(Bun.randomUUIDv7());
		// A plain GET is refused and does not spend the ticket.
		expect((await app.request(`/ws?ticket=${pass}`)).status).toBe(400);
		// Spent here: the in-process request has no Bun server, so the upgrade itself fails after.
		await app.request(`/ws?ticket=${pass}`, { headers: upgrade });
		expect((await app.request(`/ws?ticket=${pass}`, { headers: upgrade })).status).toBe(401);
		expect((await app.request('/ws?ticket=nope', { headers: upgrade })).status).toBe(401);
		expect((await app.request('/ws', { headers: upgrade })).status).toBe(400);
	});

	test('a bad frame is an error event and the socket stays open', async () => {
		const { connect } = await world();
		const client = await connect(Bun.randomUUIDv7());
		client.ws.send('{not json');
		const error = await client.next('error');
		expect(error.type === 'error' && error.data.code).toBe(ErrorCode.common.validation);
		client.send({ type: 'hello', v: 1, data: { lastSeq: 'x' } });
		await client.next('error');
		client.send({ type: 'ping', v: 1 });
		await client.next('pong');
	});

	test("a published event reaches every socket of that user, and nobody else's", async () => {
		const { connect, hub } = await world();
		const alice = Bun.randomUUIDv7();
		const [phone, desktop, bob] = await Promise.all([
			connect(alice),
			connect(alice),
			connect(Bun.randomUUIDv7()),
		]);
		hub.publish(alice, { type: 'facts.appended', v: 1, data: { lastSeq: '7' } });
		const expected = { type: 'facts.appended', v: 1, data: { lastSeq: '7' } } as const;
		expect(await phone.next('facts.appended')).toEqual(expected);
		expect(await desktop.next('facts.appended')).toEqual(expected);
		await Bun.sleep(100);
		expect(bob.events).toEqual([]);
	});

	test("past the per-user limit the user's oldest socket is closed with 1008", async () => {
		const { connect } = await world(1);
		const userId = Bun.randomUUIDv7();
		const oldest = await connect(userId);
		const newest = await connect(userId);
		expect((await oldest.closed).code).toBe(1008);
		newest.send({ type: 'ping', v: 1 });
		await newest.next('pong');
	});

	test('closeAll says server.restart, closes with 1012, and closes later sockets at once', async () => {
		const { connect, hub } = await world();
		const client = await connect(Bun.randomUUIDv7());
		hub.closeAll();
		expect(await client.next('server.restart')).toMatchObject({ type: 'server.restart' });
		expect((await client.closed).code).toBe(1012);
		const late = await connect(Bun.randomUUIDv7());
		expect((await late.closed).code).toBe(1012);
	});
});

// Stops and starts the compose Valkey, like the outage tests in infra/valkey.integration.test.ts.
describe.skipIf(!live || Bun.env['TSUNDOKU_DOCKER_TESTS'] !== '1')(
	'realtime across a Valkey restart',
	() => {
		const container = Bun.env['TSUNDOKU_VALKEY_CONTAINER'] ?? 'tsundoku-valkey-1';

		test('the hub subscribes again, says resync, and delivers each event once', async () => {
			const { connect, hub } = await world();
			const userId = Bun.randomUUIDv7();
			const client = await connect(userId);
			const restart = Bun.spawn(['docker', 'restart', container], { stdout: 'ignore' });
			expect(await restart.exited).toBe(0);
			await client.next('resync');
			hub.publish(userId, { type: 'facts.appended', v: 1, data: { lastSeq: '9' } });
			await client.next('facts.appended');
			await Bun.sleep(200);
			expect(client.events.filter((e) => e.type === 'facts.appended')).toEqual([]);
		}, 30_000);
	},
);
