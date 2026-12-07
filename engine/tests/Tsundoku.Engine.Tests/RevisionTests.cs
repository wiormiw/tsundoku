namespace Tsundoku.Engine.Tests;

public sealed class RevisionTests
{
    private static Activity Act(string name) => new(Guid.CreateVersion7(), name, Unit.Minutes, 10, 20, new Cadence.Weekly([1, 3]));

    private static Milestone Mile(int days, params Activity[] activities) => new(Guid.CreateVersion7(), "M", days, activities);

    /// <summary>Two milestones of 10 days; four activities each.</summary>
    private static Curriculum Plan() => new([new Area(Guid.CreateVersion7(), "A",
        [Mile(10, Act("a"), Act("b"), Act("c"), Act("d")), Mile(10, Act("e"), Act("f"), Act("g"), Act("h"))])]);

    private static Curriculum With(Curriculum plan, int milestone, Func<Milestone, Milestone> change)
    {
        var area = plan.Areas[0];
        return new([area with { Milestones = [.. area.Milestones.Select((m, i) => i == milestone ? change(m) : m)] }]);
    }

    private static Milestone Replace(Milestone m, int index, Func<Activity, Activity> change) =>
        m with { Activities = [.. m.Activities.Select((a, i) => i == index ? change(a) : a)] };

    private static IEnumerable<string> Codes(Curriculum proposal, Curriculum current, int used, double? max = 0.3) =>
        RevisionValidation.Validate(proposal, new Revision(current, used, max)).Select(i => i.Code);

    [Fact]
    public void The_same_plan_is_no_change_even_with_new_lists()
    {
        var plan = Plan();
        var copy = With(plan, 1, m => Replace(m, 0, a => a with { Cadence = new Cadence.Weekly([3, 1]) }));
        Codes(copy, plan, 0, 0).ShouldBeEmpty();
    }

    [Fact]
    public void Only_the_remaining_activities_count_toward_the_limit()
    {
        var plan = Plan();
        var one = With(plan, 1, m => Replace(m, 0, a => a with { Floor = 12 }));
        Codes(one, plan, 10).ShouldBeEmpty();
        var two = With(one, 1, m => Replace(m, 1, a => a with { Floor = 12 }));
        // Two of eight at the start, two of four once the first milestone is over.
        Codes(two, plan, 0).ShouldBeEmpty();
        Codes(two, plan, 10).ShouldBe([CurriculumIssueCodes.TooLarge]);
        Codes(two, plan, 10, max: null).ShouldBeEmpty();
    }

    [Fact]
    public void A_removed_and_an_added_activity_are_two_changes()
    {
        var plan = Plan();
        var swapped = With(plan, 1, m => Replace(m, 0, _ => Act("new")));
        Codes(swapped, plan, 10).ShouldBe([CurriculumIssueCodes.TooLarge]);
    }

    [Fact]
    public void Resizing_a_milestone_changes_everything_in_it()
    {
        var plan = Plan();
        Codes(With(plan, 1, m => m with { Days = 12 }), plan, 0).ShouldBe([CurriculumIssueCodes.TooLarge]);
    }

    [Fact]
    public void A_past_milestone_cannot_be_resized_even_without_a_limit()
    {
        var plan = Plan();
        Codes(With(plan, 0, m => m with { Days = 9 }), plan, 10, null).ShouldBe([CurriculumIssueCodes.PastChanged]);
        Codes(With(plan, 0, m => m with { Days = 9 }), plan, 9, null).ShouldBeEmpty();
    }

    [Fact]
    public void An_activity_keeps_its_unit()
    {
        var plan = Plan();
        Codes(With(plan, 1, m => Replace(m, 0, a => a with { Unit = Unit.Reps })), plan, 0).ShouldBe([CurriculumIssueCodes.UnitChanged]);
    }

    private static Trial Trial(string task = "Explain it") => new(task, TrialEvidence.Text, ["names the invariant"]);

    private static Curriculum WithTrials() => With(With(Plan(), 0, m => m with { Trial = Trial() }), 1, m => m with { Trial = Trial() });

    [Fact]
    public void A_past_milestones_trial_cannot_change()
    {
        var plan = WithTrials();
        var edited = With(plan, 0, m => m with { Trial = Trial("Something else") });
        Codes(edited, plan, 10).ShouldBe([CurriculumIssueCodes.PastTrialChanged]);
    }

    [Fact]
    public void A_past_milestones_trial_cannot_be_removed()
    {
        var plan = WithTrials();
        Codes(With(plan, 0, m => m with { Trial = null }), plan, 10).ShouldBe([CurriculumIssueCodes.PastTrialChanged]);
    }

    [Fact]
    public void A_past_milestones_trial_with_a_new_list_of_the_same_criteria_is_no_change()
    {
        var plan = WithTrials();
        var copy = With(plan, 0, m => m with { Trial = m.Trial! with { Criteria = [.. m.Trial.Criteria] } });
        Codes(copy, plan, 10, 0).ShouldBeEmpty();
    }

    [Fact]
    public void A_remaining_milestones_trial_may_change_freely()
    {
        var plan = WithTrials();
        var edited = With(plan, 1, m => m with { Trial = Trial("New") with { Criteria = ["x", "y"], TimeLimitMin = 20 } });
        Codes(edited, plan, 10, 0).ShouldBeEmpty();
        Codes(With(plan, 1, m => m with { Trial = null }), plan, 10, 0).ShouldBeEmpty();
    }
}
