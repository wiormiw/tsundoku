import { expect, test } from 'bun:test';
import { LoadShedder } from '#src/infra/load-shedder.ts';

function shedder(over = {}) {
	let at = 0;
	const s = new LoadShedder({
		minInFlight: 2,
		maxInFlight: 10,
		targetLatencyMs: 100,
		maxLoopDelayMs: 200,
		maxMemoryRatio: 0.9,
		now: () => at,
		...over,
	});
	const fill = (priority: 'critical' | 'normal' | 'low') => {
		const ends: (() => void)[] = [];
		for (let end = s.admit(priority); end; end = s.admit(priority)) ends.push(end);
		return ends;
	};
	/** Fast requests until the limit is at its highest. */
	const warm = () => {
		for (let i = 0; i < 200; i++) for (const end of fill('critical')) end();
	};
	return { s, fill, warm, pass: (ms: number) => (at += ms) };
}

test('it starts at the bottom', () => {
	expect(shedder().fill('critical')).toHaveLength(2);
});

test('the less a request matters, the sooner it is refused', () => {
	const { fill, warm } = shedder();
	warm();
	expect([fill('low').length, fill('normal').length, fill('critical').length]).toEqual([5, 3, 2]);
});

test('slow requests lower the limit to its floor, fast ones in use raise it again', () => {
	const { fill, warm, pass } = shedder();
	warm();
	expect(fill('critical').map((end) => end())).toHaveLength(10);
	for (let i = 0; i < 40; i++) {
		const ends = fill('critical');
		pass(1001);
		for (const end of ends) end();
	}
	const low = fill('critical');
	expect(low).toHaveLength(2);
	for (const end of low) end();
	warm();
	expect(fill('critical')).toHaveLength(10);
});

test('ending a request twice frees one place', () => {
	const { s, fill, warm } = shedder();
	warm();
	const end = s.admit('critical')!;
	end();
	end();
	expect(fill('critical')).toHaveLength(10);
});

test('a late event loop or full memory takes critical requests only, until it has passed', () => {
	for (const pressure of [
		{ loopDelayMs: 201, memoryRatio: 0 },
		{ loopDelayMs: 0, memoryRatio: 0.91 },
	]) {
		const { s, warm, pass } = shedder();
		warm();
		const calm = { loopDelayMs: 10, memoryRatio: 0.1 };
		s.observe(pressure);
		expect(s.admit('normal')).toBeUndefined();
		expect(s.admit('critical')).toBeFunction();
		s.observe(calm);
		expect(s.admit('normal')).toBeUndefined();
		pass(2000);
		s.observe(calm);
		expect(s.admit('normal')).toBeFunction();
	}
});
