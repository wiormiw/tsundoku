import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './styles/base.css';
import { mount } from 'svelte';
import App from './App.svelte';

function start(): void {
	const target = document.getElementById('app');
	if (!target) throw new Error('#app is missing from index.html');
	mount(App, { target });
}

// `?mock` (dev only) swaps the Tauri bridge for fixtures, to look at screens in a browser.
if (import.meta.env.DEV && new URLSearchParams(location.search).has('mock')) {
	void import('./dev/mock.ts').then(({ installMock }) => {
		installMock();
		start();
	});
} else {
	start();
}
