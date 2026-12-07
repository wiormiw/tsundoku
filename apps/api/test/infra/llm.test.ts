import { expect, test } from 'bun:test';
import { captureLogger } from '@tsundoku/lib/testing';
import { createLlm } from '#src/infra/llm.ts';
import { defaults } from '../support/env.ts';

const provider = (name: string) => ({
	name,
	baseUrl: `https://${name}.test/v1`,
	apiKey: `key-${name}`,
	model: 'm',
});
const answer = (content: string) =>
	Response.json({
		choices: [{ message: { content } }],
		usage: { prompt_tokens: 1, completion_tokens: 2 },
	});
const never = new AbortController().signal;
const ask = [{ role: 'user' as const, content: 'my private goal' }];

function llmWith(reply: (url: string) => Response | Promise<Response>, names = ['a', 'b']) {
	const { logger, lines } = captureLogger();
	const urls: string[] = [];
	const llm = createLlm({
		providers: names.map(provider),
		timeoutMs: 1000,
		breakerFailures: defaults.LLM_BREAKER_FAILURES,
		breakerResetMs: defaults.LLM_BREAKER_RESET_MS,
		logger,
		fetch: async (url) => {
			urls.push(url);
			return reply(url);
		},
	});
	return { llm, urls, lines };
}

test('the second provider answers when the first is out of quota, which is then left alone', async () => {
	const { llm, urls } = llmWith((url) =>
		url.includes('a.test') ? new Response('', { status: 429 }) : answer('{}'),
	);
	for (let i = 0; i < 5; i++)
		expect(await llm.complete(ask, never)).toEqual({ content: '{}', provider: 'b' });
	expect(urls.filter((u) => u.includes('a.test'))).toHaveLength(defaults.LLM_BREAKER_FAILURES);
	expect(urls.filter((u) => u.includes('b.test'))).toHaveLength(5);
});

test('no provider answering is undefined, and nothing of the prompt, answer or key is logged', async () => {
	const { llm, lines } = llmWith((url) =>
		url.includes('a.test')
			? Response.json({ secret: 'answer' })
			: new Response('', { status: 500 }),
	);
	expect(await llm.complete(ask, never)).toBeUndefined();
	const logged = JSON.stringify(lines);
	expect(logged).toContain('HTTP 500');
	for (const secret of ['private', 'key-', 'secret']) expect(logged).not.toContain(secret);
});

test('without providers AI is off; an abort is thrown, not passed to the next provider', async () => {
	expect(llmWith(() => answer('{}'), []).llm.enabled).toBe(false);
	const controller = new AbortController();
	const { llm, urls } = llmWith(() => {
		controller.abort(new Error('stop'));
		throw new Error('cut');
	});
	expect(llm.complete(ask, controller.signal)).rejects.toThrow('stop');
	await Bun.sleep(5);
	expect(urls).toHaveLength(1);
});

test('passes the temperature through, 0.3 when not given', async () => {
	const bodies: { temperature: number }[] = [];
	const { logger } = captureLogger();
	const llm = createLlm({
		providers: [provider('a')],
		timeoutMs: 1000,
		breakerFailures: defaults.LLM_BREAKER_FAILURES,
		breakerResetMs: defaults.LLM_BREAKER_RESET_MS,
		logger,
		fetch: async (_url, init) => {
			bodies.push(JSON.parse(String(init?.body)));
			return answer('{}');
		},
	});
	expect(await llm.complete(ask, never, { temperature: 0 })).toEqual({
		content: '{}',
		provider: 'a',
	});
	await llm.complete(ask, never);
	expect(bodies.map((b) => b.temperature)).toEqual([0, 0.3]);
});

test('a pinned provider is the only one asked', async () => {
	const { llm, urls } = llmWith(() => answer('{}'));
	expect(await llm.complete(ask, never, { temperature: 0, provider: 'b' })).toEqual({
		content: '{}',
		provider: 'b',
	});
	expect(urls).toEqual(['https://b.test/v1/chat/completions']);
	const down = llmWith(() => new Response('', { status: 429 }));
	expect(await down.llm.complete(ask, never, { temperature: 0, provider: 'a' })).toBeUndefined();
	expect(down.urls).toEqual(['https://a.test/v1/chat/completions']);
});
