using System.Text.Json.Serialization;

namespace Tsundoku.Engine;

/// <summary>A run of <paramref name="Days"/> active days with its activities, and optionally the trial that proves it.</summary>
public sealed record Milestone(
    Guid Id,
    string Title,
    int Days,
    IReadOnlyList<Activity> Activities,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Trial? Trial = null);
