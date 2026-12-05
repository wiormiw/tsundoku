import { afterAll, expect, test } from 'bun:test';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { silentLogger } from '@tsundoku/lib/log';
import { createTranscripts, vttText } from '#src/infra/transcripts.ts';

const dir = await mkdtemp(join(tmpdir(), 'tsundoku-test-'));
afterAll(() => rm(dir, { recursive: true }));
const never = new AbortController().signal;
const URL_ = 'https://youtu.be/x';

const VTT = `WEBVTT
Kind: captions
Language: en

00:00:00.000 --> 00:00:02.000
learn <c>the</c> basics

00:00:02.000 --> 00:00:04.000
learn the basics
then build something`;

/** A yt-dlp that runs `body` with $out as the path it was told to write, without its extension. */
async function fakeYtDlp(name: string, body: string): Promise<string> {
	const path = join(dir, name);
	const find = 'while [ "$1" != "--output" ]; do shift; done; out="${2%.%(ext)s}"';
	await Bun.write(path, `#!/bin/sh\necho "$@" >> ${path}.log\n${find}\n${body}\n`);
	await chmod(path, 0o755);
	return path;
}
const speech = { name: 's', baseUrl: 'https://s.test/v1', apiKey: 'k', model: 'whisper' };

test('vttText keeps what is said, once', () => {
	expect(vttText(VTT)).toBe('learn the basics then build something');
});

test('captions are read, with the link after -- and only the two sites allowed', async () => {
	await Bun.write(join(dir, 'captions.vtt'), VTT);
	const ytDlpPath = await fakeYtDlp('captions', `cp ${dir}/captions.vtt "$out.en.vtt"`);
	const source = createTranscripts({ ytDlpPath, maxDurationS: 60, logger: silentLogger() });
	expect(await source.read(URL_, never)).toBe('learn the basics then build something');
	const args = await Bun.file(`${ytDlpPath}.log`).text();
	expect(args.trim()).toEndWith(`-- ${URL_}`);
	expect(args).toContain('--use-extractors youtube,instagram');
});

test('without captions the audio goes to speech to text; without that there is no transcript', async () => {
	const ytDlpPath = await fakeYtDlp(
		'audio',
		`case "$(cat $0.log | tail -1)" in *--extract-audio*) echo sound > "$out.mp3";; esac`,
	);
	const base = { ytDlpPath, maxDurationS: 60, logger: silentLogger() };
	const sent: string[] = [];
	const source = createTranscripts({
		...base,
		speech,
		fetch: async (url, init) => {
			sent.push(url, String((init.body as FormData).get('model')));
			return Response.json({ text: 'spoken words' });
		},
	});
	expect(await source.read(URL_, never)).toBe('spoken words');
	expect(sent).toEqual(['https://s.test/v1/audio/transcriptions', 'whisper']);
	expect(await createTranscripts(base).read(URL_, never)).toBeUndefined();
});
