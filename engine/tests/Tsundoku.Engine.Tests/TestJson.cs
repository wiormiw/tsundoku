using System.Text.Json;
using System.Text.Json.Serialization.Metadata;

namespace Tsundoku.Engine.Tests;

/// <summary>
/// The engine's wire options, plus reflection for the types only tests use (the scenario tables, JSON nodes). The
/// engine's own types still go through its source-generated context, so the tests read what the native library reads.
/// </summary>
public static class TestJson
{
    public static JsonSerializerOptions Options { get; } = new(WireJson.Options)
    {
        TypeInfoResolver = JsonTypeInfoResolver.Combine(WireJsonContext.Default, new DefaultJsonTypeInfoResolver()),
    };
}
