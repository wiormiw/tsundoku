import { createEngine } from '#src/infra/engine.ts';
import { defaults } from './env.ts';

/** The built .NET engine (`bun run engine:build`), loaded on first use: tests fold through it as the API does. */
export const engineLibraryPath = defaults.ENGINE_LIBRARY_PATH;
export const engine = createEngine(engineLibraryPath);

/** The key of the default rules (no overrides), as the engine writes it into snapshots. */
export const defaultRulesKey = () => engine.rulesKey({});
