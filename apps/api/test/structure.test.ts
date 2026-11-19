import { describe, expect, test } from 'bun:test';
import { Glob } from 'bun';
import { existsSync } from 'node:fs';
import { posix } from 'node:path';

const api = `${import.meta.dir}/..`;
const repo = `${api}/../..`;
const self = 'apps/api/test/structure.test.ts';

/**
 * Repo-relative paths of every .ts file under the given repo-relative globs. Each glob must find
 * at least one file: a rule over nothing passes whatever the code does, so a broken glob fails.
 */
const scan = (...patterns: string[]) => {
	const out = new Set<string>();
	for (const p of patterns) {
		let found = 0;
		for (const f of new Glob(p).scanSync({ cwd: repo })) {
			const rel = f.replaceAll('\\', '/');
			if (!rel.includes('node_modules/') && rel !== self) {
				out.add(rel);
				found++;
			}
		}
		expect(found, `"${p}" matched no files`).toBeGreaterThan(0);
	}
	return [...out].sort();
};
const read = (f: string) => Bun.file(`${repo}/${f}`).text();

// scripts/ does not exist until a slice adds one; once it does, its glob must match like the rest.
const everywhere = () =>
	scan(
		'apps/api/src/**/*.ts',
		...(existsSync(`${api}/scripts`) ? ['apps/api/scripts/**/*.ts'] : []),
		'apps/api/test/**/*.ts',
		'packages/*/src/**/*.ts',
	);

// Static `from`, side-effect `import "x"` and dynamic `import("x")`, either quote style.
const specifiers = (src: string) =>
	[...src.matchAll(/(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g)].map((m) => m[1]!);

const importers = async (pattern: RegExp) => {
	const found: string[] = [];
	for (const f of everywhere()) {
		if (specifiers(await read(f)).some((s) => pattern.test(s))) found.push(f);
	}
	return found;
};

/**
 * The source with comments blanked and string/template contents emptied, newlines kept so line
 * numbers hold. A small scanner, not a parser: it does not know regex literals (a quote inside
 * one can desync it) nor `${}` nesting inside a template (the whole template is emptied).
 */
const strip = (src: string) => {
	let out = '';
	let i = 0;
	while (i < src.length) {
		const ch = src[i]!;
		const next = src[i + 1];
		if (ch === '/' && next === '/') {
			while (i < src.length && src[i] !== '\n') i++;
		} else if (ch === '/' && next === '*') {
			const end = src.indexOf('*/', i + 2);
			const stop = end === -1 ? src.length : end + 2;
			out += src.slice(i, stop).replaceAll(/[^\n]/g, ' ');
			i = stop;
		} else if (ch === "'" || ch === '"' || ch === '`') {
			out += ch;
			i++;
			while (i < src.length && src[i] !== ch) {
				if (src[i] === '\\') i++;
				else if (src[i] === '\n') out += '\n';
				i++;
			}
			out += ch;
			i++;
		} else {
			out += ch;
			i++;
		}
	}
	return out;
};

/**
 * TypeScript-only syntax left in comment- and string-free source: `enum`, `namespace`, the
 * `private`/`protected` modifiers and constructor parameter properties. A text heuristic: a
 * modifier counts only in member position (after whitespace or `;{}`, then an identifier and one of
 * `( : = ; ? < !`), so `#private`, a `private:` key and the word in prose do not. It cannot catch
 * a modifier on its own line from the member it modifies, nor anything behind a desynced strip()
 * (a quote inside a regex literal). tsc's erasableSyntaxOnly is the real gate for enum/namespace
 * and parameter properties; this rule keeps the text honest where tsc is not run.
 */
const tsOnly = (src: string) => {
	const code = strip(src);
	const rules: [string, RegExp][] = [
		['enum', /(?<![\w.#$])enum\s+[A-Za-z_$]/],
		['namespace', /(?<![\w.#$])namespace\s+[A-Za-z_$]/],
		[
			'private/protected modifier',
			/(?:^|[\s;{}])(?:private|protected)\s+(?:(?:static|readonly|async|abstract|override|declare)\s+)*[A-Za-z_$][\w$]*\s*[(:=;?<!]/m,
		],
		['parameter property', /constructor\(\s*(?:private|protected|public|readonly)\b/],
	];
	return rules.filter(([, re]) => re.test(code)).map(([name]) => name);
};

/**
 * The repo-relative path a specifier points at, alias or relative, or undefined for a package.
 * `importer` is repo-relative too. No extension is added: a specifier into a folder stays a folder.
 */
const resolveSpec = (importer: string, spec: string) => {
	if (spec.startsWith('#src/')) return `apps/api/src/${spec.slice('#src/'.length)}`;
	if (spec.startsWith('./') || spec.startsWith('../')) {
		return posix.normalize(posix.join(posix.dirname(importer), spec));
	}
	return undefined;
};

const MODULE_PATH = /^apps\/api\/(src|test)\/modules\/([^/]+)(?:\/(.*))?$/;
const KEBAB_TS = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*\.ts$/;

/** Why a file under apps/api/src/modules does not fit the module shape, or undefined if it does. */
const moduleLayoutViolation = (path: string) => {
	const m = /^apps\/api\/src\/modules\/(.+)$/.exec(path);
	if (!m) return undefined;
	const parts = m[1]!.split('/');
	const [name, ...rest] = parts;
	if (rest.length === 0) return 'a file directly under modules/, which holds module folders only';
	const roleFiles = new Set([`${name}.module.ts`, `${name}.types.ts`]);
	const sub: Record<string, (file: string) => boolean> = {
		router: (f) => f === `${name}.router.ts`,
		'use-cases': (f) => KEBAB_TS.test(f),
		repository: (f) => f === `${name}.repository.ts`,
		consumers: (f) => f === `${name}.consumer.ts`,
	};
	if (rest.length === 1) return roleFiles.has(rest[0]!) ? undefined : 'not a module role file';
	const [dir, file, ...deeper] = rest;
	const ok = sub[dir!];
	if (!ok) return `"${dir}/" is not a module subfolder`;
	if (deeper.length > 0) return `nested below ${dir}/`;
	return ok(file!) ? undefined : `not an allowed file name in ${dir}/`;
};

/** Specifiers in `src` that land in a module other than the importer's own (`own`). */
const crossModuleImports = (file: string, src: string, own: string | undefined) =>
	specifiers(src).filter((s) => {
		const hit = MODULE_PATH.exec(resolveSpec(file, s) ?? '');
		return hit !== null && hit[2] !== own;
	});

/** Specifiers in `src` that land anywhere under apps/api/src/modules. */
const moduleImports = (file: string, src: string) =>
	specifiers(src).filter((s) => /^apps\/api\/src\/modules(\/|$)/.test(resolveSpec(file, s) ?? ''));

/** Specifiers in `src` that land in a module's repository folder. */
const repositoryImports = (file: string, src: string) =>
	specifiers(src).filter((s) =>
		/^apps\/api\/src\/modules\/[^/]+\/repository(\/|$)/.test(resolveSpec(file, s) ?? ''),
	);

/** A response built by hand instead of through `reply`/`respond`, in comment- and string-free code. */
const rawResponse = (src: string) =>
	/\bc\.json\(|\.body\(|new Response\(|Response\.json\(/.test(strip(src));

describe('structure', () => {
	test('a glob that matches nothing fails the rule instead of passing it', () => {
		expect(() => scan('apps/api/src/no-such-dir/**/*.ts')).toThrow('matched no files');
		expect(scan('apps/api/src/*.ts').length).toBeGreaterThan(0);
	});

	test('only container.ts imports @inferdi/inferdi', async () => {
		expect(await importers(/^@inferdi\/inferdi(\/|$)/)).toEqual([
			'apps/api/src/bootstrap/container.ts',
		]);
	});

	test('only main.ts calls Bun.serve or handleSignals', async () => {
		const starting: string[] = [];
		// lifecycle.ts defines handleSignals; main.ts is the one place that calls it.
		for (const f of everywhere()) {
			if (f === 'apps/api/src/main.ts' || f === 'packages/lib/src/lifecycle.ts') continue;
			if (/Bun\.serve\(|handleSignals\(/.test(strip(await read(f)))) starting.push(f);
		}
		expect(starting).toEqual([]);
	});

	// packages/jobs gets the exception in slice B6 (its glob is added there); until then nothing may
	// import ioredis.
	test('ioredis is imported only under packages/jobs', async () => {
		expect(await importers(/^ioredis(\/|$)/)).toEqual([]);
	});

	test('the TypeScript-only syntax detector catches each form and ignores look-alikes', () => {
		expect(tsOnly('enum X {}')).toEqual(['enum']);
		expect(tsOnly('declare namespace N {}')).toEqual(['namespace']);
		expect(tsOnly('class A {\n\tprivate x = 1;\n}')).toEqual(['private/protected modifier']);
		expect(tsOnly('class A { protected static readonly y: number }')).toEqual([
			'private/protected modifier',
		]);
		expect(tsOnly('class A { private async run() {} }')).toEqual(['private/protected modifier']);
		expect(tsOnly('class A { constructor(private x: X) {} }')).toEqual(['parameter property']);
		expect(tsOnly('class A { constructor(readonly x: X) {} }')).toEqual(['parameter property']);
		expect(
			tsOnly(
				[
					'// private enum Foo {}',
					"const s = 'enum X {} private y = 1';",
					'const t = `namespace N {}`;',
					'/* protected z: number */',
					'class A { #private = 1; #enumerate() {} }',
					'const o = { private: true, enumerable: 1 };',
					'export const namespaced = 1;',
				].join('\n'),
			),
		).toEqual([]);
	});

	test('no TypeScript-only syntax', async () => {
		const found: string[] = [];
		for (const f of everywhere()) {
			for (const what of tsOnly(await read(f))) found.push(`${f}: ${what}`);
		}
		expect(found).toEqual([]);
	});

	// Inside apps/api/src a file reaches its own tree through `#src/...`, never `../`.
	test('no relative ../ imports inside apps/api/src', async () => {
		const up: string[] = [];
		for (const f of scan('apps/api/src/**/*.ts')) {
			for (const s of specifiers(await read(f))) if (s.startsWith('../')) up.push(`${f} -> ${s}`);
		}
		expect(up).toEqual([]);
	});

	// scripts/ is scanned when it exists; its rules join in the slice that adds the folder.

	// A module is a directory under modules/ holding <m>.module.ts, <m>.types.ts and the subfolders
	// router/, use-cases/, repository/ and consumers/, each with the files its role allows.
	test('the module layout detector flags each stray file and accepts the shape', () => {
		const m = 'apps/api/src/modules/health';
		expect(moduleLayoutViolation(`${m}/health.module.ts`)).toBeUndefined();
		expect(moduleLayoutViolation(`${m}/health.types.ts`)).toBeUndefined();
		expect(moduleLayoutViolation(`${m}/router/health.router.ts`)).toBeUndefined();
		expect(moduleLayoutViolation(`${m}/use-cases/check-readiness.ts`)).toBeUndefined();
		expect(moduleLayoutViolation(`${m}/repository/health.repository.ts`)).toBeUndefined();
		expect(moduleLayoutViolation(`${m}/consumers/health.consumer.ts`)).toBeUndefined();
		expect(moduleLayoutViolation(`${m}/health.service.ts`)).toBeDefined();
		expect(moduleLayoutViolation(`${m}/billing.module.ts`)).toBeDefined();
		expect(moduleLayoutViolation(`${m}/router/extra.ts`)).toBeDefined();
		expect(moduleLayoutViolation(`${m}/use-cases/CheckReadiness.ts`)).toBeDefined();
		expect(moduleLayoutViolation(`${m}/use-cases/deep/check.ts`)).toBeDefined();
		expect(moduleLayoutViolation(`${m}/repository/queries.ts`)).toBeDefined();
		expect(moduleLayoutViolation(`${m}/consumers/health.router.ts`)).toBeDefined();
		expect(moduleLayoutViolation(`${m}/helpers/x.ts`)).toBeDefined();
		expect(moduleLayoutViolation('apps/api/src/modules/stray.ts')).toBeDefined();
	});

	test('a module folder holds role files only', () => {
		const stray: string[] = [];
		for (const f of scan('apps/api/src/modules/**/*.ts')) {
			const why = moduleLayoutViolation(f);
			if (why) stray.push(`${f}: ${why}`);
		}
		expect(stray).toEqual([]);
	});

	test('the cross-module detector catches alias and relative imports into another module', () => {
		const from = 'apps/api/src/modules/health/router/health.router.ts';
		const hit = (src: string, file = from, own = 'health') => crossModuleImports(file, src, own);
		expect(hit("import { x } from '#src/modules/goals/goals.module.ts';")).toHaveLength(1);
		expect(hit("import { x } from '../../goals/goals.types.ts';")).toHaveLength(1);
		expect(hit("export * from '#src/modules/goals/use-cases/a.ts';")).toHaveLength(1);
		expect(hit("const m = await import('#src/modules/goals/goals.module.ts');")).toHaveLength(1);
		expect(hit("import { x } from '../../../../test/modules/goals/a.ts';", from)).toHaveLength(1);
		expect(hit("import { x } from '#src/modules/health/health.types.ts';")).toEqual([]);
		expect(hit("import { x } from '../health.types.ts';")).toEqual([]);
		expect(hit("import { x } from '#src/bootstrap/types.ts';")).toEqual([]);
		expect(hit("import { x } from 'hono';")).toEqual([]);
	});

	test('modules never import each other', async () => {
		const crossing: string[] = [];
		for (const f of scan('apps/api/src/modules/*/**/*.ts', 'apps/api/test/modules/*/**/*.ts')) {
			const own = MODULE_PATH.exec(f)?.[2];
			for (const s of crossModuleImports(f, await read(f), own)) crossing.push(`${f} -> ${s}`);
		}
		expect(crossing).toEqual([]);
	});

	test('the modules-import detector catches alias and relative imports of a module', () => {
		const from = 'apps/api/src/middleware/security.ts';
		expect(
			moduleImports(from, "import { x } from '#src/modules/health/health.module.ts';"),
		).toHaveLength(1);
		expect(
			moduleImports(from, "import { x } from '../modules/health/health.module.ts';"),
		).toHaveLength(1);
		expect(moduleImports(from, "import { x } from '#src/bootstrap/types.ts';")).toEqual([]);
		expect(moduleImports(from, "import { x } from 'hono';")).toEqual([]);
	});

	test('only src/bootstrap imports from src/modules', async () => {
		const outside: string[] = [];
		for (const f of scan('apps/api/src/**/*.ts')) {
			if (f.startsWith('apps/api/src/bootstrap/') || f.startsWith('apps/api/src/modules/'))
				continue;
			for (const s of moduleImports(f, await read(f))) outside.push(`${f} -> ${s}`);
		}
		expect(outside).toEqual([]);
	});

	test('the router detector catches a repository import, alias or relative', () => {
		const from = 'apps/api/src/modules/health/router/health.router.ts';
		expect(
			repositoryImports(
				from,
				"import { r } from '#src/modules/health/repository/health.repository.ts';",
			),
		).toHaveLength(1);
		expect(
			repositoryImports(from, "import { r } from '../repository/health.repository.ts';"),
		).toHaveLength(1);
		expect(
			repositoryImports(
				from,
				"import { c } from '#src/modules/health/use-cases/check-readiness.ts';",
			),
		).toEqual([]);
		expect(
			repositoryImports(from, "import { c } from '#src/modules/health/health.types.ts';"),
		).toEqual([]);
	});

	test('routers never import a repository directly', async () => {
		const bad: string[] = [];
		for (const f of scan('apps/api/src/modules/*/router/**/*.ts')) {
			for (const s of repositoryImports(f, await read(f))) bad.push(`${f} -> ${s}`);
		}
		expect(bad).toEqual([]);
	});

	test('the raw-response detector catches each form and ignores look-alikes', () => {
		expect(rawResponse('return c.json({ a: 1 });')).toBe(true);
		expect(rawResponse('return c.body(null, 204);')).toBe(true);
		expect(rawResponse('return new Response("x");')).toBe(true);
		expect(rawResponse('return Response.json({});')).toBe(true);
		expect(rawResponse('return reply(c, HealthView, { status: "ok" });')).toBe(false);
		expect(rawResponse('// c.json({}) is not allowed\nconst s = "new Response(";')).toBe(false);
	});

	test('no raw responses under modules/', async () => {
		const bad: string[] = [];
		for (const f of scan('apps/api/src/modules/**/*.ts')) {
			if (rawResponse(await read(f))) bad.push(f);
		}
		expect(bad).toEqual([]);
	});
});
