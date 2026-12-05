import { expect, test } from 'bun:test';
import * as v from 'valibot';
import { RequestDraftBody } from '@tsundoku/contracts';

const allowed = (videoUrl: string) => v.is(RequestDraftBody, { videoUrl });

test('only https links to the known video sites are fetched', () => {
	for (const url of [
		'https://www.youtube.com/watch?v=abc',
		'https://youtu.be/abc',
		'https://m.youtube.com/shorts/abc',
		'https://www.instagram.com/reel/abc/',
	]) {
		expect(allowed(url)).toBe(true);
	}
	for (const url of [
		'http://youtube.com/watch?v=abc',
		'https://youtube.com.evil.test/x',
		'https://evil.test/?u=youtube.com',
		'https://youtube.com@127.0.0.1/x',
		'file:///etc/passwd',
		'--exec=sh',
	]) {
		expect(allowed(url)).toBe(false);
	}
});
