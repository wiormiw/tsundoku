import { beforeEach, expect, test, vi } from 'vitest';

const cancelRequest = vi.fn(async (_id: string) => ({ status: 'ok', data: null }));
vi.mock('./bindings.ts', () => ({ commands: { cancelRequest } }));

const { withRequest } = await import('./request.ts');

beforeEach(() => cancelRequest.mockClear());

test('withRequest_cancels_on_abort', async () => {
	const controller = new AbortController();
	let seen = '';
	const pending = withRequest((id) => {
		seen = id;
		return new Promise<string>(() => {});
	}, controller.signal);
	controller.abort();
	expect(cancelRequest).toHaveBeenCalledWith(seen);
	expect(seen).not.toBe('');
	void pending;
});

test('withRequest_resolves_without_cancel', async () => {
	const controller = new AbortController();
	const answer = await withRequest(async (id) => `done ${id.length > 0}`, controller.signal);
	controller.abort();
	expect(answer).toBe('done true');
	expect(cancelRequest).not.toHaveBeenCalled();
});
