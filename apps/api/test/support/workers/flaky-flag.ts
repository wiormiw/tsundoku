import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** While this file exists, `flaky-start.ts` workers never come online. */
export const hangFlag = join(tmpdir(), `tsundoku-flaky-worker-${process.pid}`);
