import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

// Tauri serves the dev server on a fixed port and watches src-tauri itself.
export default defineConfig({
	plugins: [svelte()],
	clearScreen: false,
	server: { port: 4611, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
	test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
