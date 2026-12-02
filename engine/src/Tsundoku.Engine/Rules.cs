using System.Globalization;

namespace Tsundoku.Engine;

/// <summary>The domain tunables of the engine. Each default is here and only here; the API overrides them from config.</summary>
public sealed record Rules
{
    public static Rules Default { get; } = new();

    /// <summary>Starting debt multiplier of an area, and what it returns to when its debt is paid.</summary>
    public double BaseMultiplier { get; init; } = 1.25;

    /// <summary>Active days a debt item has before it is flagged overdue.</summary>
    public int DueWindowDays { get; init; } = 2;

    /// <summary>A day never requires more than this share of a floor (floor plus debt).</summary>
    public double DailyCapRatio { get; init; } = 1.5;

    /// <summary>Added to an area's multiplier when it creates new debt on consecutive days.</summary>
    public double EscalationStep { get; init; } = 0.1;

    public double MultiplierMax { get; init; } = 2.0;

    /// <summary>Self-tuning keeps an area's base within [BaseMin, BaseMax].</summary>
    public double BaseMin { get; init; } = 1.1;

    public double BaseMax { get; init; } = 1.75;

    public double TuneStep { get; init; } = 0.05;

    /// <summary>Bankruptcy when outstanding debt exceeds this many times the area's total daily floor.</summary>
    public double BankruptcyFloorRatio { get; init; } = 3;

    /// <summary>What the area's floors are multiplied by on each bankruptcy.</summary>
    public double BankruptcyReplanScale { get; init; } = 0.8;

    /// <summary>
    /// The rules as text, keys sorted: a snapshot stores it so a fold can tell it was computed under other rules.
    /// Byte for byte what the snapshots in the database carry: camelCase names in ordinal order, numbers shortest
    /// round-trip (like JS). Written out rather than reflected, so it survives Native AOT trimming; a test checks every
    /// property is listed.
    /// </summary>
    public static string Key(Rules rules)
    {
        ArgumentNullException.ThrowIfNull(rules);
        return string.Join(';',
            Pair("bankruptcyFloorRatio", rules.BankruptcyFloorRatio),
            Pair("bankruptcyReplanScale", rules.BankruptcyReplanScale),
            Pair("baseMax", rules.BaseMax),
            Pair("baseMin", rules.BaseMin),
            Pair("baseMultiplier", rules.BaseMultiplier),
            Pair("dailyCapRatio", rules.DailyCapRatio),
            Pair("dueWindowDays", rules.DueWindowDays),
            Pair("escalationStep", rules.EscalationStep),
            Pair("multiplierMax", rules.MultiplierMax),
            Pair("tuneStep", rules.TuneStep));
    }

    /// <summary>
    /// What is wrong with a set of rules, empty when nothing is: they must order the way the fold assumes, or multipliers
    /// and floors go nonsensical. The API refuses to start on any.
    /// </summary>
    public IReadOnlyList<string> Problems()
    {
        var problems = new List<string>();
        if (!(BaseMin <= BaseMultiplier && BaseMultiplier <= BaseMax)) problems.Add("baseMin <= baseMultiplier <= baseMax");
        if (!(BaseMax <= MultiplierMax)) problems.Add("baseMax <= multiplierMax");
        if (!(BankruptcyReplanScale > 0 && BankruptcyReplanScale <= 1)) problems.Add("0 < bankruptcyReplanScale <= 1");
        if (!(DailyCapRatio >= 1)) problems.Add("dailyCapRatio >= 1");
        if (DueWindowDays < 0) problems.Add("dueWindowDays >= 0");
        return problems;
    }

    private static string Pair(string name, double value) => name + "=" + value.ToString(CultureInfo.InvariantCulture);
}
