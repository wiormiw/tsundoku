using System.Text.Json.Serialization;

namespace Tsundoku.Engine;

[JsonConverter(typeof(WireEnumConverter<TrialEvidence>))]
public enum TrialEvidence
{
    Code,
    Figures,
    Text,
}

/// <summary>
/// What proves a milestone: a task, the kind of evidence it takes, and one to three checkable criteria (the fixed four
/// live in the API's contracts). <c>TimeLimitMin</c> is optional on the wire: absent, never <c>null</c>.
/// </summary>
public sealed record Trial(
    string Task,
    TrialEvidence Evidence,
    IReadOnlyList<string> Criteria,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? TimeLimitMin = null)
{
    public const int MaxCriteria = 3;

    /// <summary>Value equality, criteria included (record equality compares the list by reference).</summary>
    public static bool Same(Trial? a, Trial? b) =>
        (a, b) switch
        {
            (null, null) => true,
            ({ } x, { } y) => x.Task == y.Task && x.Evidence == y.Evidence && x.TimeLimitMin == y.TimeLimitMin
                && x.Criteria.SequenceEqual(y.Criteria),
            _ => false,
        };
}
