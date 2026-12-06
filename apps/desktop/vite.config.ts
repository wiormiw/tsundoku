import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

// Tauri serves the dev server on a fixed port and watches src-tauri itself.
export default defineConfig({
	plugins: [svelte()],
	clearScreen: false,
	// Two pages: the main window and the quick-log window.
	build: { rollupOptions: { input: { main: 'index.html', quickLog: 'quick-log.html' } } },
	server: { port: 4611, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
	test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
