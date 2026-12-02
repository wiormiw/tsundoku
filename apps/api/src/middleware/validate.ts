import { validator } from 'hono/validator';
import * as v from 'valibot';
import { validationFailed } from '#src/shared/validation.ts';

interface ValidateOptions {
	/** Name a failing field but never quote its message (see `validationFailed`). */
	redact?: boolean;
}

/** `value` as `schema` reads it, or the 400 that says which fields failed. */
function checked<S extends v.GenericSchema>(
	schema: S,
	value: unknown,
	{ redact = false }: ValidateOptions,
): v.InferOutput<S> {
	const parsed = v.safeParse(schema, value);
	if (parsed.success) return parsed.output;
	throw validationFailed(parsed.issues, redact);
}

/**
 * The JSON body, checked against a contract; the route reads it with `c.req.valid('json')`.
 * Hono reads the body only when the content type is JSON, so a request with no body (or another
 * type) is checked as `{}`: a body whose fields are all optional may be left out. Malformed JSON
 * is Hono's 400, which the error handler answers as a validation problem.
 */
export const jsonBody = <S extends v.GenericSchema>(schema: S, options: ValidateOptions = {}) =>
	validator('json', (value) => checked(schema, value, options));

/** The query string, checked against a contract; the route reads it with `c.req.valid('query')`. */
export const queryParams = <S extends v.GenericSchema>(schema: S, options: ValidateOptions = {}) =>
	validator('query', (value) => checked(schema, value, options));
