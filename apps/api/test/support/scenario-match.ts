import * as v from 'valibot';
import { INSTANT_PLACEHOLDER, Instant, UUID_PLACEHOLDER, Uuid } from '@tsundoku/contracts';

const PLACEHOLDERS: Record<string, v.GenericSchema> = {
	[INSTANT_PLACEHOLDER]: Instant,
	[UUID_PLACEHOLDER]: Uuid,
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * What differs between a fixture's expected body and the one the API sent, as `path: reason`
 * lines (empty when they match). Objects must have the same keys, arrays the same length, and a
 * placeholder string stands for any value its schema accepts: nothing else is loose.
 */
export function mismatches(expected: unknown, actual: unknown, path = '$'): string[] {
	if (typeof expected === 'string') {
		const schema = PLACEHOLDERS[expected];
		if (schema !== undefined) {
			return v.safeParse(schema, actual).success
				? []
				: [`${path}: expected ${expected}, got ${JSON.stringify(actual)}`];
		}
	}
	if (Array.isArray(expected)) {
		if (!Array.isArray(actual))
			return [`${path}: expected an array, got ${JSON.stringify(actual)}`];
		if (actual.length !== expected.length) {
			return [`${path}: expected ${expected.length} items, got ${actual.length}`];
		}
		return expected.flatMap((item, i) => mismatches(item, actual[i], `${path}[${i}]`));
	}
	if (isRecord(expected)) {
		if (!isRecord(actual)) return [`${path}: expected an object, got ${JSON.stringify(actual)}`];
		const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
		return [...keys].flatMap((key) => {
			if (!(key in expected)) return [`${path}.${key}: unexpected key`];
			if (!(key in actual)) return [`${path}.${key}: missing`];
			return mismatches(expected[key], actual[key], `${path}.${key}`);
		});
	}
	return Object.is(expected, actual)
		? []
		: [`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`];
}
