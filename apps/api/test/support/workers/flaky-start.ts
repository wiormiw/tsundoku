import { hangFlag } from './flaky-flag.ts';

// The crashing fold worker, except that while the `hangFlag` file exists it never comes online: a
// replacement for a crashed worker that cannot start. The parent creates and removes the file
// between spawns (a worker does not see the parent's later environment changes).
if (await Bun.file(hangFlag).exists()) setInterval(() => {}, 1000);
else await import('./crashing-fold.ts');
