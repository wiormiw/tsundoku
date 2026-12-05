import { metrics } from '@opentelemetry/api';
import * as v from 'valibot';
import { ChatCompletion } from '@tsundoku/contracts';
import { CircuitBreaker } from '@tsundoku/lib/circuit-breaker';
import type { Llm, LlmOptions } from '#src/infra/types.ts';

const tokens = () =>
	metrics.getMeter('tsundoku').createCounter('llm.tokens', {
		description: 'Tokens used, by provider and kind.',
	});

/**
 * Chat completion over OpenAI-compatible providers, tried in order. One that fails (a free tier's
 * 429, a timeout) is passed over for the next, and left alone for a while once it keeps failing.
 * Prompts and answers are never logged.
 */
export function createLlm(options: LlmOptions): Llm {
	const { timeoutMs, breakerFailures, breakerResetMs, fetch = globalThis.fetch } = options;
	const log = options.logger.child({ component: 'llm' });
	const providers = options.providers.map((provider) => ({
		...provider,
		breaker: new CircuitBreaker({
			failureThreshold: breakerFailures,
			resetTimeoutMs: breakerResetMs,
		}),
	}));

	return {
		enabled: providers.length > 0,
		async complete(messages, signal) {
			for (const { name, baseUrl, apiKey, model, breaker } of providers) {
				try {
					const answer = await breaker.exec(async () => {
						const response = await fetch(`${baseUrl}/chat/completions`, {
							method: 'POST',
							headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
							body: JSON.stringify({
								model,
								messages,
								temperature: 0.3,
								response_format: { type: 'json_object' },
							}),
							signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
						});
						if (!response.ok) throw new Error(`HTTP ${response.status}`);
						return v.parse(ChatCompletion, await response.json());
					});
					tokens().add(answer.usage?.prompt_tokens ?? 0, { provider: name, kind: 'input' });
					tokens().add(answer.usage?.completion_tokens ?? 0, { provider: name, kind: 'output' });
					return answer.choices[0]!.message.content;
				} catch (error) {
					signal.throwIfAborted();
					// The message alone: a parse error carries the answer it refused.
					const reason = error instanceof v.ValiError ? 'unreadable answer' : String(error);
					log.warn({ provider: name, reason }, 'llm provider failed');
				}
			}
			return undefined;
		},
	};
}
