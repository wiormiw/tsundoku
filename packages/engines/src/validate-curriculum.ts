import type { Curriculum } from '@tsundoku/contracts';

/** What a goal fixes before any plan: the areas a curriculum must cover and the range it must fill. */
export interface GoalHeader {
	areaIds: readonly string[];
	rangeActiveDays: number;
}

export const CURRICULUM_ISSUE_CODES = [
	'curriculum.area_mismatch',
	'curriculum.duplicate_milestone',
	'curriculum.duplicate_activity',
	'curriculum.floor_exceeds_stretch',
	'curriculum.range_not_covered',
] as const;
export type CurriculumIssueCode = (typeof CURRICULUM_ISSUE_CODES)[number];

/** One broken rule; `areaId` or `id` (a milestone or an activity) says where. */
export interface CurriculumIssue {
	code: CurriculumIssueCode;
	message: string;
	areaId?: string;
	id?: string;
}

/**
 * The structural rules of a curriculum against its goal; empty when it is sound. Prerequisites are
 * sequential (milestones are ordered per area), so there is no graph to check. The schema already
 * refuses a floor above the stretch; it is checked again for data that never passed through it.
 */
export function validateCurriculum(curriculum: Curriculum, goal: GoalHeader): CurriculumIssue[] {
	const issues: CurriculumIssue[] = [];

	const wanted = new Set(goal.areaIds);
	const seenAreas = new Set<string>();
	for (const id of goal.areaIds) {
		if (!curriculum.areas.some((a) => a.id === id)) {
			issues.push({
				code: 'curriculum.area_mismatch',
				areaId: id,
				message: 'The goal has an area the curriculum does not cover.',
			});
		}
	}
	for (const area of curriculum.areas) {
		if (!wanted.has(area.id) || seenAreas.has(area.id)) {
			issues.push({
				code: 'curriculum.area_mismatch',
				areaId: area.id,
				message: wanted.has(area.id)
					? 'The curriculum lists this area more than once.'
					: 'The curriculum has an area the goal does not have.',
			});
		}
		seenAreas.add(area.id);
	}

	const milestoneIds = new Set<string>();
	for (const milestone of curriculum.areas.flatMap((a) => a.milestones)) {
		if (milestoneIds.has(milestone.id)) {
			issues.push({
				code: 'curriculum.duplicate_milestone',
				id: milestone.id,
				message: 'A milestone id is used more than once.',
			});
		}
		milestoneIds.add(milestone.id);
	}

	const activityIds = new Set<string>();
	const activities = curriculum.areas.flatMap((a) => a.milestones.flatMap((m) => m.activities));
	for (const activity of activities) {
		if (activityIds.has(activity.id)) {
			issues.push({
				code: 'curriculum.duplicate_activity',
				id: activity.id,
				message: 'An activity id is used more than once.',
			});
		}
		activityIds.add(activity.id);
	}
	for (const activity of activities) {
		if (activity.floor > activity.stretch) {
			issues.push({
				code: 'curriculum.floor_exceeds_stretch',
				id: activity.id,
				message: 'An activity floor is above its stretch.',
			});
		}
	}

	for (const area of curriculum.areas) {
		const days = area.milestones.reduce((sum, m) => sum + m.days, 0);
		if (days < goal.rangeActiveDays) {
			issues.push({
				code: 'curriculum.range_not_covered',
				areaId: area.id,
				message: `The milestones cover ${days} active days; the goal needs ${goal.rangeActiveDays}.`,
			});
		}
	}
	return issues;
}
