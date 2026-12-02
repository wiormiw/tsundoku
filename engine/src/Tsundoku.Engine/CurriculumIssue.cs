using System.Text.Json.Serialization;

namespace Tsundoku.Engine;

/// <summary>One broken rule; <c>AreaId</c> or <c>Id</c> (a milestone or an activity) says where, and the other is left out.</summary>
public sealed record CurriculumIssue(
    string Code,
    string Message,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Guid? AreaId = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Guid? Id = null);
