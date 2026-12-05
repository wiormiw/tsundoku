namespace Tsundoku.Engine;

/// <summary>
/// What the API's fold worker sends: <see cref="FoldInput"/> without the callback, as JSON. <c>Rules</c> holds the
/// API's overrides; every rule left out keeps its default. <c>KeepClosed</c> bounds the closed days answered: the
/// worker never steps back over more snapshots than that, so older ones would be written and never read, and a cold
/// fold of a year would answer hundreds of views, each with every day before it.
/// </summary>
public sealed record FoldRequest(IReadOnlyList<Fact> Facts, DateOnly Today, Rules Rules, int KeepClosed, GoalStateView? Snapshot = null);

/// <summary>
/// The fold's state, the state of the newest days it closed (what a snapshot of each stores, oldest first), and how many
/// days it closed in all.
/// </summary>
public sealed record FoldResult(GoalStateView State, IReadOnlyList<GoalStateView> Closed, int ClosedDays);

/// <summary>A curriculum to check against its goal, and against the plan it would replace when it is a revision.</summary>
public sealed record ValidateRequest(Curriculum Curriculum, GoalHeader Goal, Revision? Revision = null);
