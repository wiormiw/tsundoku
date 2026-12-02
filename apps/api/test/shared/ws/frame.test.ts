import { describe, expect, test } from 'bun:test';
import { ErrorCode, UnknownDevice } from '@tsundoku/lib/errors';
import { silentLogger } from '@tsundoku/lib/log';
import { decode, encode, errorEvent } from '#src/shared/ws/frame.ts';

const code = (raw: Parameters<typeof decode>[0]) => {
	const decoded = decode(raw);
	return decoded.ok ? 'ok' : decoded.error.code;
};

describe('decode', () => {
	test('reads a hello and a ping, the ping with or without data', () => {
		expect(decode('{"type":"hello","v":1,"data":{"lastSeq":"41"}}')).toEqual({
			ok: true,
			value: { type: 'hello', v: 1, data: { lastSeq: '41' } },
		});
		expect(decode('{"type":"ping","v":1}')).toEqual({
			ok: true,
			value: { type: 'ping', v: 1, data: {} },
		});
	});

	test('binary, non-JSON, unknown types and bad fields are validation failures, not throws', () => {
		expect(code(new ArrayBuffer(4))).toBe(ErrorCode.common.validation);
		expect(code('{nope')).toBe(ErrorCode.common.validation);
		expect(code('{"type":"shout","v":1,"data":{}}')).toBe(ErrorCode.common.validation);
		expect(code('{"type":"hello","v":1,"data":{"lastSeq":-1}}')).toBe(ErrorCode.common.validation);
		expect(code('null')).toBe(ErrorCode.common.validation);
	});

	test('a failure names the field that failed', () => {
		const decoded = decode('{"type":"hello","v":1,"data":{"lastSeq":"x"}}');
		expect(!decoded.ok && decoded.error.details?.['issues']).toEqual([
			{ path: 'data.lastSeq', message: 'seq is a non-negative integer as text' },
		]);
	});
});

describe('encode', () => {
	test('drops keys the event does not declare', () => {
		const event = { type: 'pong', v: 1, data: {}, secret: 'x' } as const;
		expect(JSON.parse(encode(event))).toEqual({ type: 'pong', v: 1, data: {} });
	});

	test('an event the schema refuses throws: it is our bug', () => {
		expect(() => encode({ type: 'facts.appended', v: 1, data: { lastSeq: 'x' } })).toThrow();
	});
});

test('errorEvent carries the problem body HTTP would, with the socket request id', () => {
	const event = errorEvent(new UnknownDevice(), {
		requestId: 'r1',
		traceId: undefined,
		logger: silentLogger(),
	});
	expect(event).toMatchObject({
		type: 'error',
		v: 1,
		data: { code: ErrorCode.journal.unknownDevice, status: 400, requestId: 'r1' },
	});
});
