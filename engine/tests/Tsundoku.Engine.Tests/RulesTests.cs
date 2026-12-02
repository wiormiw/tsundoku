namespace Tsundoku.Engine.Tests;

public sealed class RulesTests
{
    [Fact]
    public void Default_holds_the_spec_values_exactly() =>
        Rules.Default.ShouldBe(new Rules
        {
            BaseMultiplier = 1.25,
            DueWindowDays = 2,
            DailyCapRatio = 1.5,
            EscalationStep = 0.1,
            MultiplierMax = 2.0,
            BaseMin = 1.1,
            BaseMax = 1.75,
            TuneStep = 0.05,
            BankruptcyFloorRatio = 3,
            BankruptcyReplanScale = 0.8,
        });

    // The literal is what the snapshots already in the database carry (the TS engine wrote it before it was removed).
    [Fact]
    public void Key_of_the_default_rules_is_the_string_the_TS_engine_writes() =>
        Rules.Key(Rules.Default).ShouldBe(
            "bankruptcyFloorRatio=3;bankruptcyReplanScale=0.8;baseMax=1.75;baseMin=1.1;baseMultiplier=1.25;"
            + "dailyCapRatio=1.5;dueWindowDays=2;escalationStep=0.1;multiplierMax=2;tuneStep=0.05");

    [Fact]
    public void Key_changes_with_any_rule() =>
        Rules.Key(Rules.Default with { BaseMax = 1.35 }).ShouldContain("baseMax=1.35;");

    // Key lists the properties by hand (reflection does not survive Native AOT): a rule added and not listed fails here.
    [Fact]
    public void Key_names_every_rule_once_in_ordinal_order()
    {
        var names = typeof(Rules).GetProperties(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Instance)
            .Select(p => char.ToLowerInvariant(p.Name[0]) + p.Name[1..]).Order(StringComparer.Ordinal);
        Rules.Key(Rules.Default).Split(';').Select(pair => pair.Split('=')[0]).ShouldBe(names);
    }

    [Fact]
    public void The_defaults_cohere() => Rules.Default.Problems().ShouldBeEmpty();

    [Theory]
    [InlineData(1.05, 1.75, 2.0, 0.8, 1.5, "baseMin <= baseMultiplier <= baseMax")]
    [InlineData(1.8, 1.75, 2.0, 0.8, 1.5, "baseMin <= baseMultiplier <= baseMax")]
    [InlineData(1.25, 2.5, 2.0, 0.8, 1.5, "baseMax <= multiplierMax")]
    [InlineData(1.25, 1.75, 2.0, 0, 1.5, "0 < bankruptcyReplanScale <= 1")]
    [InlineData(1.25, 1.75, 2.0, 1.2, 1.5, "0 < bankruptcyReplanScale <= 1")]
    [InlineData(1.25, 1.75, 2.0, 0.8, 0.9, "dailyCapRatio >= 1")]
    public void Incoherent_rules_name_what_they_break(double multiplier, double baseMax, double multiplierMax, double replanScale, double capRatio, string problem) =>
        (Rules.Default with
        {
            BaseMultiplier = multiplier,
            BaseMax = baseMax,
            MultiplierMax = multiplierMax,
            BankruptcyReplanScale = replanScale,
            DailyCapRatio = capRatio,
        }).Problems().ShouldContain(problem);

    [Fact]
    public void A_replan_scale_of_exactly_one_is_fine() => (Rules.Default with { BankruptcyReplanScale = 1 }).Problems().ShouldBeEmpty();
}
