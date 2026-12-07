import * as v from 'valibot';
import {
	ModelPlan,
	type Activity,
	type Curriculum,
	type ModelActivity,
	type ModelTrial,
	type Trial,
} from '@tsundoku/contracts';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { DraftScope } from '#src/modules/planner/planner.types.ts';
import { refsOf, remainingOf } from '#src/modules/planner/use-cases/draft-prompt.ts';

/**
 * The model's answer as a curriculum, or what is wrong with it, in words it can be told. Ids are
 * put back where it kept something and made anew elsewhere, milestones already over are put back
 * whole, and slips with one obvious meaning (a stretch under its floor, a few days short) are mended.
 */
export function readModelPlan(answer: string, scope: DraftScope): Result<Curriculum, string> {
	// Reasoning models think out loud first, and some wrap the JSON in a code fence.
	const said = answer.slice(answer.lastIndexOf('</think>') + 1);
	let json: unknown;
	try {
		json = JSON.parse(said.slice(said.indexOf('{'), said.lastIndexOf('}') + 1));
	} catch {
		return err('The answer is not one JSON object.');
	}
	const parsed = v.safeParse(ModelPlan, json);
	if (!parsed.success) {
		const issues = parsed.issues.map((i) => `${v.getDotPath(i) ?? 'answer'}: ${i.message}`);
		return err(issues.slice(0, 10).join('\n'));
	}
	const { areas } = scope.goal;
	if (parsed.output.areas.length !== areas.length) {
		return err(`"areas" must have ${areas.length} entries, one per area, in order.`);
	}

	const remaining = remainingOf(scope);
	const refs = refsOf(remaining);
	// A ref stands for its id once; repeated, the rest are new.
	const idOf = (ref: string | null | undefined) => {
		const id = ref ? refs.get(ref) : undefined;
		if (id === undefined) return Bun.randomUUIDv7();
		refs.delete(ref!);
		return id;
	};
	return ok({
		areas: areas.map((area, i) => {
			const { past } = remaining[i]!;
			const next = parsed.output.areas[i]!.milestones.map((m) => ({
				id: idOf(m.ref),
				title: m.title,
				days: m.days,
				activities: m.activities.map((a) => activityOf(a, idOf(a.ref))),
				...(m.trial && { trial: trialOf(m.trial) }),
			}));
			const covered = [...past, ...next].reduce((sum, m) => sum + m.days, 0);
			next.at(-1)!.days += Math.max(0, scope.rangeActiveDays - covered);
			return { ...area, milestones: [...past, ...next] };
		}),
	});
}

function trialOf({ timeLimitMin, ...trial }: ModelTrial): Trial {
	return { ...trial, ...(timeLimitMin != null && { timeLimitMin }) };
}

function activityOf(a: ModelActivity, id: string): Activity {
	const weekdays = [...new Set(a.weekdays ?? [])];
	return {
		id,
		name: a.name,
		unit: a.unit,
		floor: a.floor,
		stretch: Math.max(a.floor, a.stretch ?? a.floor),
		cadence:
			weekdays.length === 0 || weekdays.length === 7
				? { kind: 'daily' }
				: { kind: 'weekly', weekdays },
		...(a.deliverable && { deliverable: a.deliverable }),
	};
}
