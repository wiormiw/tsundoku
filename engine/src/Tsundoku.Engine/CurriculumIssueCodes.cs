namespace Tsundoku.Engine;

/// <summary>The issue codes; clients switch on them, so none is ever renamed.</summary>
public static class CurriculumIssueCodes
{
    public const string AreaMismatch = "curriculum.area_mismatch";
    public const string DuplicateMilestone = "curriculum.duplicate_milestone";
    public const string DuplicateActivity = "curriculum.duplicate_activity";
    public const string FloorExceedsStretch = "curriculum.floor_exceeds_stretch";
    public const string RangeNotCovered = "curriculum.range_not_covered";
    public const string TrialInvalid = "curriculum.trial_invalid";

    public const string PastChanged = "revision.past_changed";
    public const string UnitChanged = "revision.unit_changed";
    public const string TooLarge = "revision.too_large";
    public const string PastTrialChanged = "revision.past_trial_changed";

    public static IReadOnlyList<string> All { get; } =
        [AreaMismatch, DuplicateMilestone, DuplicateActivity, FloorExceedsStretch, RangeNotCovered, PastChanged, UnitChanged, TooLarge,
         TrialInvalid, PastTrialChanged];
}
