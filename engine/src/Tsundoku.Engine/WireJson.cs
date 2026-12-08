using System.Text.Json;
using System.Text.Json.Serialization;

namespace Tsundoku.Engine;

/// <summary>
/// The one set of options that reads and writes the engine's wire shapes (facts, snapshots, the native calls). Strict:
/// an unknown member or a missing required one fails with a <see cref="JsonException"/>. Out-of-order metadata is
/// allowed because Postgres jsonb reorders keys, so <c>type</c> and <c>kind</c> need not come first. Source-generated,
/// so it works under Native AOT, where reflection-based serialization does not.
/// </summary>
public static class WireJson
{
    public static JsonSerializerOptions Options => WireJsonContext.Default.Options;
}

[JsonSourceGenerationOptions(
    JsonSerializerDefaults.Web,
    UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
    RespectNullableAnnotations = true,
    RespectRequiredConstructorParameters = true,
    AllowOutOfOrderMetadataProperties = true)]
// Every fact type nests a record named Payload; each needs its own name in the generated context.
[JsonSerializable(typeof(Fact))]
[JsonSerializable(typeof(Fact.GoalCreated.Payload), TypeInfoPropertyName = "GoalCreatedPayload")]
[JsonSerializable(typeof(Fact.GoalRenamed.Payload), TypeInfoPropertyName = "GoalRenamedPayload")]
[JsonSerializable(typeof(Fact.PlanApproved.Payload), TypeInfoPropertyName = "PlanApprovedPayload")]
[JsonSerializable(typeof(Fact.RevisionApproved.Payload), TypeInfoPropertyName = "RevisionApprovedPayload")]
[JsonSerializable(typeof(Fact.ActivityLogged.Payload), TypeInfoPropertyName = "ActivityLoggedPayload")]
[JsonSerializable(typeof(Fact.DebtRated.Payload), TypeInfoPropertyName = "DebtRatedPayload")]
[JsonSerializable(typeof(Fact.RetroProlonged.Payload), TypeInfoPropertyName = "RetroProlongedPayload")]
[JsonSerializable(typeof(Fact.RetroEnded.Payload), TypeInfoPropertyName = "RetroEndedPayload")]
[JsonSerializable(typeof(Fact.SettingsChanged.Payload), TypeInfoPropertyName = "SettingsChangedPayload")]
[JsonSerializable(typeof(GoalStateView))]
[JsonSerializable(typeof(Rules))]
[JsonSerializable(typeof(FoldRequest))]
[JsonSerializable(typeof(FoldResult))]
[JsonSerializable(typeof(ValidateRequest))]
[JsonSerializable(typeof(IReadOnlyList<CurriculumIssue>))]
public sealed partial class WireJsonContext : JsonSerializerContext;
