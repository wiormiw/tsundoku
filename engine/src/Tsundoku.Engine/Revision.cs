namespace Tsundoku.Engine;

/// <summary>What a revision replaces: the plan in force, the active days already used under it, and the limit on change.</summary>
/// <param name="Current">The plan in force.</param>
/// <param name="ActiveDaysUsed">Active days closed so far; milestones that end by then are past.</param>
/// <param name="MaxChanged">The share of the remaining activities that may change; null for no limit (a prolonged goal).</param>
public sealed record Revision(Curriculum Current, int ActiveDaysUsed, double? MaxChanged = null);

public static class RevisionValidation
{
    /// <summary>
    /// The rules of a plan changed midway, besides the ones every curriculum keeps: past milestones stay as they are (the
    /// active-day number finds today's milestone by counting through them), an activity keeps its unit (its debt is owed in
    /// it), and only so much of what remains may change.
    /// </summary>
    public static IReadOnlyList<CurriculumIssue> Validate(Curriculum proposal, Revision revision)
    {
        ArgumentNullException.ThrowIfNull(proposal);
        ArgumentNullException.ThrowIfNull(revision);
        var issues = new List<CurriculumIssue>();
        var before = new Dictionary<Guid, (Activity Activity, Guid Milestone, int Days)>();
        var after = new Dictionary<Guid, (Activity Activity, Guid Milestone, int Days)>();
        foreach (var area in revision.Current.Areas)
        {
            // A missing area is the curriculum check's finding.
            if (proposal.Areas.FirstOrDefault(a => a.Id == area.Id) is not { } next) continue;
            var past = PastCount(area, revision.ActiveDaysUsed);
            for (var i = 0; i < past; i++)
            {
                if (i < next.Milestones.Count && next.Milestones[i].Id == area.Milestones[i].Id && next.Milestones[i].Days == area.Milestones[i].Days) continue;
                issues.Add(new(CurriculumIssueCodes.PastChanged, "A milestone that is already over cannot be moved or resized.", Id: area.Milestones[i].Id));
            }
            // What a past milestone was measured against stays. Trials elsewhere change freely and count toward no budget.
            for (var i = 0; i < Math.Min(past, next.Milestones.Count); i++)
            {
                if (next.Milestones[i].Id == area.Milestones[i].Id && !Trial.Same(next.Milestones[i].Trial, area.Milestones[i].Trial))
                    issues.Add(new(CurriculumIssueCodes.PastTrialChanged, "The trial of a milestone that is already over cannot change.", Id: area.Milestones[i].Id));
            }
            Collect(area.Milestones.Skip(past), before);
            Collect(next.Milestones.Skip(past), after);
        }

        foreach (var (id, now) in after)
        {
            if (before.TryGetValue(id, out var was) && was.Activity.Unit != now.Activity.Unit)
                issues.Add(new(CurriculumIssueCodes.UnitChanged, "An activity keeps its unit; add a new activity instead.", Id: id));
        }

        if (revision.MaxChanged is { } max)
        {
            var changed = before.Count(b => !after.TryGetValue(b.Key, out var now) || !Same(b.Value, now)) + after.Keys.Count(id => !before.ContainsKey(id));
            if (changed > max * before.Count)
            {
                issues.Add(new(CurriculumIssueCodes.TooLarge,
                    $"{changed} of the {before.Count} remaining activities would change; at most {(int)(max * before.Count)} may."));
            }
        }
        return issues;
    }

    private static int PastCount(Area area, int activeDaysUsed)
    {
        var (count, end) = (0, 0);
        foreach (var milestone in area.Milestones)
        {
            end += milestone.Days;
            if (end > activeDaysUsed) break;
            count++;
        }
        return count;
    }

    private static void Collect(IEnumerable<Milestone> milestones, Dictionary<Guid, (Activity, Guid, int)> into)
    {
        // A repeated id is the curriculum check's finding; the last one stands here.
        foreach (var milestone in milestones)
            foreach (var activity in milestone.Activities) into[activity.Id] = (activity, milestone.Id, milestone.Days);
    }

    private static bool Same((Activity Activity, Guid Milestone, int Days) a, (Activity Activity, Guid Milestone, int Days) b) =>
        a.Milestone == b.Milestone && a.Days == b.Days
        // Record equality compares a weekly cadence's list by reference, so the cadence is compared apart.
        && a.Activity with { Cadence = b.Activity.Cadence } == b.Activity
        && (a.Activity.Cadence, b.Activity.Cadence) switch
        {
            (Cadence.Weekly x, Cadence.Weekly y) => x.Weekdays.Order().SequenceEqual(y.Weekdays.Order()),
            (Cadence.Daily, Cadence.Daily) => true,
            _ => false,
        };
}
