using System.Text.Json.Serialization;

namespace Tsundoku.Engine;

/// <summary>One thing to do in a milestone. <c>Deliverable</c> is optional on the wire: absent, never <c>null</c>.</summary>
public sealed record Activity(
    Guid Id,
    string Name,
    Unit Unit,
    int Floor,
    int Stretch,
    Cadence Cadence,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Deliverable = null);
