import { describe, expect, test } from 'bun:test';
import { Glob } from 'bun';
import { existsSync } from 'node:fs';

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

describe('structure', () => {
	test('a glob that matches nothing fails the rule instead of passing it', () => {
		expect(() => scan('apps/api/src/no-such-dir/**/*.ts')).toThrow('matched no files');
		expect(scan('apps/api/src/*.ts').length).toBeGreaterThan(0);
	});

	test('only container.ts imports @inferdi/inferdi', async () => {
		expect(await importers(/^@inferdi\/inferdi(\/|$)/)).toEqual(['apps/api/src/container.ts']);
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

	// modules/ is empty in slice 1, so these rules would scan nothing and fail the glob check.
	// Enabled by the first module (slice B2): drop `.skip` there and run them against real files.
	// A module is a directory under modules/; beside them sit module.ts (the contract every module
	// may import) and index.ts (the one file that knows every module).
	test.skip('a module folder holds role files only', () => {
		const stray: string[] = [];
		for (const f of scan('apps/api/src/modules/*/*.ts')) {
			const [, name, file] = /^apps\/api\/src\/modules\/([^/]+)\/(.+)$/.exec(f)!;
			const role = new RegExp(
				`^${name}(\\.[a-z][a-z0-9-]*\\.service|\\.(module|service|routes|consumer|types|grpc|graphql))\\.ts$`,
			);
			if (!role.test(file!)) stray.push(f);
		}
		expect(stray).toEqual([]);
	});

	test.skip('modules never import each other, nor the module list', async () => {
		const crossing: string[] = [];
		for (const f of scan('apps/api/src/modules/*/**/*.ts', 'apps/api/test/modules/*/**/*.ts')) {
			const own = /^apps\/api\/(?:src|test)\/modules\/([^/]+)\//.exec(f)?.[1];
			for (const s of specifiers(await read(f))) {
				const under = /^#src\/modules(?:\/(.*))?$/.exec(s);
				if (!under) continue;
				const rel = under[1] || 'index.ts';
				if (rel === 'module.ts') continue;
				if (rel.split('/')[0] !== own) crossing.push(`${f} -> ${rel}`);
			}
		}
		expect(crossing).toEqual([]);
	});

	test.skip('no fail. and no raw responses under modules/', async () => {
		const bad: string[] = [];
		for (const f of scan('apps/api/src/modules/**/*.ts')) {
			const code = strip(await read(f));
			if (/\bfail\.[A-Za-z_]/.test(code)) bad.push(`${f}: fail.`);
			if (/\b\w+\.json\(|\.body\(|new Response\(|Response\.json\(/.test(code)) {
				bad.push(`${f}: raw response`);
			}
		}
		expect(bad).toEqual([]);
	});
});
