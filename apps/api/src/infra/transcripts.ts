import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as v from 'valibot';
import { Transcription } from '@tsundoku/contracts';
import type { TranscriptOptions, TranscriptSource } from '#src/infra/types.ts';

/** The spoken text of a WebVTT file: no timings or tags, and no line repeated as captions roll. */
export function vttText(vtt: string): string {
	const lines: string[] = [];
	for (const raw of vtt.split('\n')) {
		const line = raw.replaceAll(/<[^>]*>/g, '').trim();
		if (
			line === '' ||
			line.includes('-->') ||
			/^(?:WEBVTT|Kind:|Language:|NOTE\b|\d+$)/.test(line)
		) {
			continue;
		}
		if (lines.at(-1) !== line) lines.push(line);
	}
	return lines.join(' ');
}

/**
 * What a video says: its captions through yt-dlp, else its audio through a speech-to-text API. The
 * contract has checked the link's host, and yt-dlp may use that site's extractor only, so a link
 * cannot make the server fetch anything else. Nothing is kept.
 */
export function createTranscripts(options: TranscriptOptions): TranscriptSource {
	const { ytDlpPath, cookiesPath, maxDurationS, speech, fetch = globalThis.fetch } = options;
	const log = options.logger.child({ component: 'transcripts' });

	async function download(url: string, dir: string, args: string[], signal: AbortSignal) {
		const proc = Bun.spawn(
			[
				ytDlpPath,
				'--ignore-config',
				'--no-playlist',
				'--use-extractors',
				'youtube,instagram',
				// YouTube needs a JavaScript runtime, and here is one.
				'--js-runtimes',
				`bun:${process.execPath}`,
				'--match-filters',
				`duration<=?${maxDurationS}`,
				'--quiet',
				'--no-warnings',
				...(cookiesPath ? ['--cookies', cookiesPath] : []),
				...args,
				'--output',
				join(dir, 'video.%(ext)s'),
				'--',
				url,
			],
			// Not the API's environment: it holds its secrets.
			{
				env: { PATH: Bun.env['PATH'] ?? '', HOME: dir },
				stdin: 'ignore',
				stdout: 'ignore',
				stderr: 'pipe',
				signal,
			},
		);
		const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
		signal.throwIfAborted();
		if (code !== 0) log.warn({ code, reason: stderr.slice(-300) }, 'yt-dlp failed');
		// Its cache is a dot directory beside the download.
		return (await readdir(dir)).filter((f) => !f.startsWith('.')).map((f) => join(dir, f));
	}

	async function transcribe(path: string, signal: AbortSignal): Promise<string | undefined> {
		if (!speech) return undefined;
		const form = new FormData();
		form.set('file', Bun.file(path));
		form.set('model', speech.model);
		const response = await fetch(`${speech.baseUrl}/audio/transcriptions`, {
			method: 'POST',
			headers: { authorization: `Bearer ${speech.apiKey}` },
			body: form,
			signal,
		});
		if (!response.ok) {
			log.warn({ status: response.status }, 'speech to text failed');
			return undefined;
		}
		return v.parse(Transcription, await response.json()).text;
	}

	return {
		async read(url, signal) {
			const dir = await mkdtemp(join(tmpdir(), 'tsundoku-video-'));
			try {
				const subs = [
					'--skip-download',
					'--write-subs',
					'--write-auto-subs',
					'--sub-format',
					'vtt',
				];
				const captions = await download(
					url,
					dir,
					[...subs, '--sub-langs', 'en,id,en-orig,id-orig'],
					signal,
				);
				const vtt = captions.find((path) => path.endsWith('.vtt'));
				if (vtt) return vttText(await Bun.file(vtt).text()) || undefined;
				if (!speech) return undefined;
				// The smallest sound there is, as one plain file (a stream needs ffmpeg), sent as it comes: speech needs no more, and the free tiers take
				// 25 MB.
				const audio = [
					'--format',
					'worstaudio[protocol=https]/worst[protocol=https]',
					'--max-filesize',
					'25M',
				];
				const [sound] = await download(url, dir, audio, signal);
				return sound ? (await transcribe(sound, signal)) || undefined : undefined;
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		},
	};
}
