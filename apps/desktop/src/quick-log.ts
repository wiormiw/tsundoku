// The quick-log window's entry: its own small page, sharing the tokens and fonts of the main one.
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-mono/400.css';
import './styles/base.css';
import { mount } from 'svelte';
import QuickLog from './screens/QuickLog.svelte';

function start(): void {
	const target = document.getElementById('app');
	if (!target) throw new Error('#app is missing from quick-log.html');
	mount(QuickLog, { target });
}

if (import.meta.env.DEV && new URLSearchParams(location.search).has('mock')) {
	void import('./dev/mock.ts').then(({ installMock }) => {
		installMock();
		start();
	});
} else {
	start();
}
