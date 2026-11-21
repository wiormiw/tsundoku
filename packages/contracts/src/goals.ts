/** A goal's lifecycle: only a retrospective decision ends it. */
export const GOAL_STATUSES = ['drafting', 'running', 'retrospective', 'ended'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

export const PLATFORMS = ['desktop', 'android', 'other'] as const;
export type Platform = (typeof PLATFORMS)[number];
