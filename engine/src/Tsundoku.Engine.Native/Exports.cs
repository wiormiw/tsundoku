using System.Buffers;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization.Metadata;

namespace Tsundoku.Engine.Native;

/// <summary>
/// The C ABI the API calls through bun:ffi. Every call takes a UTF-8 JSON request and returns a UTF-8 JSON answer the
/// caller must give back with <c>tsundoku_free</c>. <c>meta</c> points at two ints the call writes: the answer's
/// length in bytes, and a status, <see cref="Ok"/> or <see cref="Failed"/> (the answer is then an error message).
/// Nothing may throw out of an export: an exception crossing it would end the whole Bun process.
/// </summary>
public static unsafe class Exports
{
    private const int Ok = 0;
    private const int Failed = 1;

    // One per calling thread (each fold worker is one), reused so a fold allocates no output buffer of its own.
    [ThreadStatic] private static ArrayBufferWriter<byte>? buffer;

    [UnmanagedCallersOnly(EntryPoint = "tsundoku_fold")]
    public static byte* FoldGoal(byte* request, int length, int* meta) =>
        Call(request, length, meta, WireJsonContext.Default.FoldRequest, WireJsonContext.Default.FoldResult, input =>
        {
            var keep = Math.Max(0, input.KeepClosed);
            var closed = new Queue<GoalStateView>(keep + 1);
            var count = 0;
            var state = Fold.FoldGoal(new FoldInput(input.Facts, input.Today, input.Rules, input.Snapshot, view =>
            {
                count++;
                if (keep == 0) return;
                if (closed.Count == keep) closed.Dequeue();
                closed.Enqueue(view);
            }));
            return new FoldResult(state, [.. closed], count);
        });

    [UnmanagedCallersOnly(EntryPoint = "tsundoku_validate_curriculum")]
    public static byte* ValidateCurriculum(byte* request, int length, int* meta) =>
        Call(request, length, meta, WireJsonContext.Default.ValidateRequest, WireJsonContext.Default.IReadOnlyListCurriculumIssue,
            IReadOnlyList<CurriculumIssue> (input) =>
            [
                .. CurriculumValidation.Validate(input.Curriculum, input.Goal),
                .. input.Revision is { } revision ? RevisionValidation.Validate(input.Curriculum, revision) : [],
            ]);

    /// <summary>
    /// The overrides with the defaults filled in, as the key snapshots carry. An unknown rule name, a value of the wrong
    /// type or rules that do not cohere fail: the API calls this at startup and refuses to start then.
    /// </summary>
    [UnmanagedCallersOnly(EntryPoint = "tsundoku_rules_key")]
    public static byte* RulesKey(byte* request, int length, int* meta) =>
        Call(request, length, meta, WireJsonContext.Default.Rules, WireJsonContext.Default.String, rules =>
            rules.Problems() is [_, ..] problems
                ? throw new ArgumentException("rules must satisfy " + string.Join("; ", problems))
                : Rules.Key(rules));

    [UnmanagedCallersOnly(EntryPoint = "tsundoku_free")]
    public static void Free(byte* answer) => NativeMemory.Free(answer);

    private static byte* Call<TIn, TOut>(byte* request, int length, int* meta, JsonTypeInfo<TIn> input, JsonTypeInfo<TOut> output, Func<TIn, TOut> work)
    {
        var writer = buffer ??= new ArrayBufferWriter<byte>(64 * 1024);
        writer.ResetWrittenCount();
        int status;
        try
        {
            var value = JsonSerializer.Deserialize(new ReadOnlySpan<byte>(request, length), input)
                ?? throw new JsonException("the request is null");
            using var json = new Utf8JsonWriter(writer);
            JsonSerializer.Serialize(json, work(value), output);
            status = Ok;
        }
#pragma warning disable CA1031 // Every failure becomes an answer: one escaping the export kills the host process.
        catch (Exception error)
#pragma warning restore CA1031
        {
            writer.ResetWrittenCount();
            Encoding.UTF8.GetBytes($"{error.GetType().Name}: {error.Message}", writer);
            status = Failed;
        }
        var written = writer.WrittenSpan;
        var answer = (byte*)NativeMemory.Alloc((nuint)Math.Max(written.Length, 1));
        written.CopyTo(new Span<byte>(answer, written.Length));
        meta[0] = written.Length;
        meta[1] = status;
        return answer;
    }
}
