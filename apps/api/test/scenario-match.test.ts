import { describe, expect, test } from 'bun:test';
import { mismatches } from './support/scenario-match.ts';

const ID = '01930000-0000-7000-8000-000000000001';

describe('mismatches', () => {
	test('equal values and satisfied placeholders match', () => {
		const actual = { id: ID, at: '2026-11-21T10:00:00.000Z', list: [1, 'a', null], ok: true };
		expect(
			mismatches({ id: '<uuid>', at: '<instant>', list: [1, 'a', null], ok: true }, actual),
		).toEqual([]);
	});

	test('a placeholder rejects a value of another kind', () => {
		expect(mismatches({ id: '<uuid>' }, { id: 'nope' })).toEqual([
			'$.id: expected <uuid>, got "nope"',
		]);
		expect(mismatches({ at: '<instant>' }, { at: 'yesterday' })).toHaveLength(1);
		expect(mismatches({ at: '<instant>' }, { at: 5 })).toHaveLength(1);
	});

	test('a different literal, a missing key and an extra key are each reported', () => {
		expect(mismatches({ a: 1 }, { a: 2 })).toEqual(['$.a: expected 1, got 2']);
		expect(mismatches({ a: 1, b: 2 }, { a: 1 })).toEqual(['$.b: missing']);
		expect(mismatches({ a: 1 }, { a: 1, b: 2 })).toEqual(['$.b: unexpected key']);
	});

	test('arrays differ by length and by item, with the path of the item', () => {
		expect(mismatches([1, 2], [1])).toEqual(['$: expected 2 items, got 1']);
		expect(mismatches({ xs: [{ n: 1 }, { n: 2 }] }, { xs: [{ n: 1 }, { n: 3 }] })).toEqual([
			'$.xs[1].n: expected 2, got 3',
		]);
		expect(mismatches([], {})).toHaveLength(1);
		expect(mismatches({}, [])).toHaveLength(1);
	});

	test('null is not a missing key, and a string is not its placeholder-looking neighbour', () => {
		expect(mismatches({ a: null }, { a: 0 })).toHaveLength(1);
		expect(mismatches({ a: '<other>' }, { a: 'x' })).toEqual(['$.a: expected "<other>", got "x"']);
	});
});

describe('localMismatches-style row checks', () => {
	test('an instant placeholder accepts a real instant in a local row and rejects a non-instant', () => {
		expect(
			mismatches({ receivedAt: '<instant>' }, { receivedAt: '2026-11-21T10:00:00.123Z' }),
		).toEqual([]);
		expect(mismatches({ receivedAt: '<instant>' }, { receivedAt: 'soon' })).toHaveLength(1);
	});
});
