using System.Text.Json;

namespace Tsundoku.Engine.Tests;

/// <summary>The records read the TS wire shape strictly: camelCase, discriminated by <c>type</c> and <c>kind</c>, nothing unknown.</summary>
public sealed class WireShapeTests
{
    private static string Envelope(string type, string data) => $$"""
        {"type":"{{type}}","id":"00000000-0000-4000-8000-000000000001","goalId":null,"seq":"101","v":1,
         "occurredAt":"2026-03-02T05:00:00Z","receivedAt":"2026-03-02T05:00:01Z","data":{{data}}}
        """;

    [Fact]
    public void A_plan_reads_with_its_cadences_and_units()
    {
        var fact = JsonSerializer.Deserialize<Fact>(Envelope("plan.approved", """
            {"planVersion":1,"curriculum":{"areas":[{"id":"00000000-0000-4000-8000-0000000000a1","name":"Practice","milestones":[
              {"id":"00000000-0000-4000-8000-0000000000c1","title":"Core","days":100,"activities":[
                {"id":"00000000-0000-4000-8000-0000000000b1","name":"Act1","unit":"minutes","floor":40,"stretch":80,"cadence":{"kind":"daily"}},
                {"id":"00000000-0000-4000-8000-0000000000b2","name":"Act2","unit":"done","floor":1,"stretch":1,"cadence":{"kind":"weekly","weekdays":[1]}}]}]}]}}
            """), TestJson.Options);

        var plan = fact.ShouldBeOfType<Fact.PlanApproved>();
        plan.Seq.ShouldBe(101);
        var activities = plan.Data.Curriculum.Areas[0].Milestones[0].Activities;
        activities[0].Unit.ShouldBe(Unit.Minutes);
        activities[0].Cadence.ShouldBeOfType<Cadence.Daily>();
        activities[1].Cadence.ShouldBeOfType<Cadence.Weekly>().Weekdays.ShouldBe([1]);
    }

    // Postgres jsonb stores keys by length then bytes, so "data" precedes "type" and "kind" may trail its siblings.
    [Fact]
    public void The_type_and_kind_discriminators_need_not_come_first()
    {
        var fact = JsonSerializer.Deserialize<Fact>("""
            {"data":{"planVersion":1,"curriculum":{"areas":[{"id":"00000000-0000-4000-8000-0000000000a1","name":"P","milestones":[
              {"id":"00000000-0000-4000-8000-0000000000c1","title":"Core","days":100,"activities":[
                {"id":"00000000-0000-4000-8000-0000000000b2","name":"Act2","unit":"done","floor":1,"stretch":1,"cadence":{"weekdays":[1],"kind":"weekly"}}]}]}]}},
             "id":"00000000-0000-4000-8000-000000000001","goalId":null,"seq":"101","v":1,
             "occurredAt":"2026-03-02T05:00:00Z","receivedAt":"2026-03-02T05:00:01Z","type":"plan.approved"}
            """, TestJson.Options);

        var plan = fact.ShouldBeOfType<Fact.PlanApproved>();
        plan.Data.Curriculum.Areas[0].Milestones[0].Activities[0].Cadence.ShouldBeOfType<Cadence.Weekly>().Weekdays.ShouldBe([1]);
    }

    [Fact]
    public void Optional_fields_may_be_absent() =>
        JsonSerializer.Deserialize<Fact>(Envelope("goal.created", """
            {"title":"Goal","areas":[{"id":"00000000-0000-4000-8000-0000000000a1","name":"Practice"}],
             "rangeActiveDays":30,"startDate":"2026-03-02","timezone":"Asia/Jakarta","caps":{}}
            """), TestJson.Options).ShouldBeOfType<Fact.GoalCreated>().Data.Caps.OfflinePerMonth.ShouldBeNull();

    [Theory]
    [InlineData("habit.formed", """{}""")]
    [InlineData("retro.ended", """{"extra":1}""")]
    [InlineData("debt.rated", """{"areaId":"00000000-0000-4000-8000-0000000000a1","date":"2026-03-02","rating":"Hard"}""")]
    [InlineData("debt.rated", """{"areaId":"00000000-0000-4000-8000-0000000000a1","date":"2026-03-02","rating":2}""")]
    [InlineData("activity.logged", """{"amount":1}""")]
    public void Anything_off_the_contract_fails(string type, string data) =>
        Should.Throw<Exception>(() => JsonSerializer.Deserialize<Fact>(Envelope(type, data), TestJson.Options));

    // The sync fixtures show "goalId":null and "k":null; the host ignores other nulls.
    [Fact]
    public void A_null_goal_id_and_k_are_written_even_when_nulls_are_ignored()
    {
        var options = new JsonSerializerOptions(TestJson.Options) { DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull };

        JsonSerializer.Serialize(JsonSerializer.Deserialize<Fact>(Envelope("settings.changed", "{}"), TestJson.Options), options).ShouldContain("\"goalId\":null");
        JsonSerializer.Serialize(new GoalStateView.GoalDay(new DateOnly(2026, 3, 2), DayStatus.Missed, null), options).ShouldContain("\"k\":null");
        JsonSerializer.Serialize(JsonSerializer.Deserialize<Fact>(Envelope("activity.logged",
            """{"activityId":"00000000-0000-4000-8000-0000000000b1","amount":1}"""), TestJson.Options), options).ShouldNotContain("note");
    }

    private static Milestone ReadMilestone(string extra) => JsonSerializer.Deserialize<Milestone>($$$"""
        {"id":"00000000-0000-4000-8000-0000000000c1","title":"Core","days":10,"activities":[
          {"id":"00000000-0000-4000-8000-0000000000b1","name":"A","unit":"done","floor":1,"stretch":1,"cadence":{"kind":"daily"}}]{{{extra}}}}
        """, TestJson.Options)!;

    [Fact]
    public void A_milestone_reads_with_or_without_a_trial()
    {
        ReadMilestone("").Trial.ShouldBeNull();
        var trial = ReadMilestone(""","trial":{"task":"t","evidence":"figures","criteria":["c"]}""").Trial.ShouldNotBeNull();
        (trial.Evidence, trial.TimeLimitMin).ShouldBe((TrialEvidence.Figures, (int?)null));
        ReadMilestone(""","trial":{"task":"t","evidence":"code","criteria":["c"],"timeLimitMin":30}""").Trial!.TimeLimitMin.ShouldBe(30);
    }

    [Fact]
    public void A_milestone_without_a_trial_writes_no_trial_key() =>
        JsonSerializer.Serialize(ReadMilestone(""), TestJson.Options).ShouldNotContain("trial");
}
