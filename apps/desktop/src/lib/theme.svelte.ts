import type { Theme } from './bindings.ts';

const dark = typeof matchMedia === 'undefined' ? null : matchMedia('(prefers-color-scheme: dark)');
let chosen: Theme = 'system';

function paint(): void {
	const resolved = chosen === 'system' ? (dark?.matches === false ? 'light' : 'dark') : chosen;
	document.documentElement.dataset.theme = resolved;
}

dark?.addEventListener('change', () => {
	if (chosen === 'system') paint();
});

/** Applies a theme; `system` keeps following the OS while it is chosen. */
export function applyTheme(theme: Theme): void {
	chosen = theme;
	paint();
}
