using System.Text.Json;
using RyanSports.LuckyShot.Core;
using RyanSports.LuckyShot.Web;

namespace RyanSports.LuckyShot.Tests;

public class FullGameTests
{
    [Fact] // T05、T07、T19
    public async Task Twenty_players_each_get_one_prize()
    {
        using var h = new Host();
        await h.StartFormal();
        for (var round = 0; round < 20; round++)
        {
            var before = await h.State();
            var request = Host.Shot(before);
            var slots = before.GetProperty("layout").GetProperty("slots").Deserialize<LayoutSlot[]>(SessionDb.Json)!;
            Assert.Equal(20 - round, slots.Length);
            var shot = await h.Ok("/api/game/shots", request);
            var hit = shot.GetProperty("hitPrizeNo").GetInt32();
            Assert.Equal(ShotCalculator.Calculate(new PhysicsConfig(), slots, request.Direction, request.Elevation).HitPrizeNo, hit);
            Assert.Equal($"機密獎品{hit:00}", shot.GetProperty("reveal").GetProperty("prizeName").GetString());

            // 揭曉完成前，右側清單與布局維持原樣。
            var revealing = await h.State();
            Assert.Contains(hit, revealing.GetProperty("remaining").EnumerateArray().Select(x => x.GetInt32()));
            Assert.Equal(before.GetProperty("layout").GetProperty("id").GetString(), revealing.GetProperty("layout").GetProperty("id").GetString());

            await h.Advance();
            var after = await h.State();
            var remaining = after.GetProperty("remaining").EnumerateArray().Select(x => x.GetInt32()).ToArray();
            Assert.Equal(19 - round, remaining.Length);
            Assert.DoesNotContain(hit, remaining);
        }

        var done = await h.State();
        Assert.Equal("Completed", done.GetProperty("session").GetProperty("status").GetString());
        Assert.Empty(done.GetProperty("remaining").EnumerateArray());
        var awards = (await h.Overview()).GetProperty("awards").EnumerateArray().ToArray();
        Assert.Equal(20, awards.Select(a => a.GetProperty("code").GetString()).Distinct().Count());
        Assert.Equal(20, awards.Select(a => a.GetProperty("prizeNo").GetInt32()).Distinct().Count());
        var again = await h.Post("/api/game/shots", new ShotRequest(done.GetProperty("session").GetProperty("id").GetString()!, "another-command", done.GetProperty("session").GetProperty("stateVersion").GetInt32(), 1, 0, 60));
        Assert.Equal(409, again.Status);
        var csv = await h.Http.GetStringAsync("/api/admin/export");
        Assert.Equal(21, csv.Trim().Split("\r\n").Length);
    }

    [Fact]
    public async Task Fewer_players_need_confirmation_and_leave_prizes_unopened()
    {
        using var h = new Host();
        await h.Ok("/api/admin/session/mode", new { mode = "formal" });
        await h.Import("participants", "測試員01\n測試員02\n測試員03");
        await h.Import("prizes", Host.PrizeCsv);
        Assert.Equal("short_roster", (await h.Post("/api/admin/session/start", await h.Command())).Body.GetProperty("error").GetString());
        await h.Ok("/api/admin/session/start", await h.Command() with { Flag = true, Reason = "其他人請假" });
        await h.Play(3);
        var state = await h.State();
        Assert.Equal("Completed", state.GetProperty("session").GetProperty("status").GetString());
        Assert.Equal(17, state.GetProperty("remaining").GetArrayLength());
        Assert.Contains("（未開出）", await h.Http.GetStringAsync("/api/admin/export"));
    }
}

public class CommandTests
{
    [Fact] // T06
    public async Task Miss_keeps_player_prizes_and_layout()
    {
        using var h = new Host();
        await h.StartFormal();
        var before = await h.State();
        var miss = await h.Ok("/api/game/shots", Host.Shot(before, false));
        Assert.Equal("Missed", miss.GetProperty("outcome").GetString());
        Assert.Equal(JsonValueKind.Null, miss.GetProperty("reveal").ValueKind);
        var after = await h.State();
        foreach (var key in new[] { "layout", "remaining" }) Assert.Equal(before.GetProperty(key).ToString(), after.GetProperty(key).ToString());
        Assert.Equal(before.GetProperty("current").GetProperty("id").GetString(), after.GetProperty("current").GetProperty("id").GetString());
    }

    [Fact] // T09、T10
    public async Task Concurrent_shots_award_once()
    {
        using var h = new Host();
        await h.StartFormal();
        var state = await h.State();
        var results = await Task.WhenAll(Enumerable.Range(0, 10).Select(_ => h.Post("/api/game/shots", Host.Shot(state))));
        Assert.Single(results, r => r.Status == 200);
        Assert.All(results.Where(r => r.Status != 200), r => Assert.Equal(409, r.Status));
        Assert.Single((await h.Overview()).GetProperty("awards").EnumerateArray());
    }

    [Fact]
    public async Task Same_command_is_idempotent_and_changed_content_is_rejected()
    {
        using var h = new Host();
        await h.StartFormal();
        var request = Host.Shot(await h.State());
        var first = await h.Ok("/api/game/shots", request);
        Assert.Equal(first.ToString(), (await h.Ok("/api/game/shots", request)).ToString());
        var changed = await h.Post("/api/game/shots", request with { Direction = request.Direction == 0 ? 2 : 0 });
        Assert.Equal("command_reused", changed.Body.GetProperty("error").GetString());
    }

    [Fact]
    public async Task Invalid_angle_pause_and_double_shot_are_rejected()
    {
        using var h = new Host();
        await h.StartFormal();
        var state = await h.State();
        Assert.Equal(400, (await h.Post("/api/game/shots", Host.Shot(state) with { Elevation = 89 })).Status);
        await h.Ok("/api/admin/pause", await h.Command() with { Flag = true });
        Assert.Equal("paused", (await h.Post("/api/game/shots", Host.Shot(await h.State()))).Body.GetProperty("error").GetString());
        await h.Ok("/api/admin/pause", await h.Command());
        await h.ShootHit();
        Assert.Equal("not_aiming", (await h.Post("/api/game/shots", Host.Shot(await h.State()))).Body.GetProperty("error").GetString());
    }

    [Fact] // T03
    public async Task Start_requires_complete_setup_and_locks_it()
    {
        using var h = new Host();
        await h.Ok("/api/admin/session/mode", new { mode = "formal" });
        await h.Import("participants", "測試員01");
        Assert.Equal("not_ready", (await h.Post("/api/admin/session/start", await h.Command() with { Flag = true, Reason = "x" })).Body.GetProperty("error").GetString());
        var bad = await h.Ok("/api/admin/import/paste", new { kind = "prizes", text = Host.PrizeCsv.Replace("\n20,", "\n19,") });
        Assert.Equal(JsonValueKind.Null, bad.GetProperty("token").ValueKind);
        await h.Import("prizes", Host.PrizeCsv);
        await h.Ok("/api/admin/session/start", await h.Command() with { Flag = true, Reason = "只測一人" });
        Assert.Equal("locked", (await h.Post("/api/admin/import/paste", new { kind = "prizes", text = Host.PrizeCsv })).Body.GetProperty("error").GetString());
    }

    [Fact] // T16
    public async Task Practice_never_touches_formal_session()
    {
        using var h = new Host();
        await h.StartFormal();
        await h.Play(1);
        var formal = await h.State();
        await h.Ok("/api/admin/session/mode", new { mode = "practice" });
        await h.Play(3);
        await h.Ok("/api/admin/session/reset-practice", new { });
        Assert.Equal(20, (await h.State()).GetProperty("remaining").GetArrayLength());
        await h.Ok("/api/admin/session/mode", new { mode = "formal" });
        Assert.Equal(formal.ToString(), (await h.State()).ToString());
    }

    [Fact]
    public async Task Xlsx_template_round_trips_and_placeholders_are_rejected()
    {
        using var h = new Host();
        await h.Ok("/api/admin/session/mode", new { mode = "formal" });
        var file = await h.Http.GetByteArrayAsync("/api/admin/template/prizes.xlsx");
        using var form = new MultipartFormDataContent { { new ByteArrayContent(file), "file", "prizes.xlsx" } };
        var body = await (await h.Http.PostAsync("/api/admin/import/preview/prizes", form)).Content.ReadAsStringAsync();
        Assert.Contains("占位文字", JsonDocument.Parse(body).RootElement.GetProperty("errors")[0].GetProperty("message").GetString());
        using var broken = new MultipartFormDataContent { { new ByteArrayContent([1, 2, 3]), "file", "x.xlsx" } };
        Assert.Equal(400, (int)(await h.Http.PostAsync("/api/admin/import/preview/prizes", broken)).StatusCode);
    }
}

public class CorrectionTests
{
    [Fact] // T17
    public async Task Undo_restores_player_prize_and_original_layout()
    {
        using var h = new Host();
        await h.StartFormal();
        await h.Play(2);
        var before = await h.State();
        await h.ShootHit();
        var id = (await h.Overview()).GetProperty("awards")[0].GetProperty("id").GetString();
        await h.Ok("/api/admin/correction", await h.Command("undo-latest") with { TargetId = id, Reason = "誤按" });
        var after = await h.State();
        foreach (var key in new[] { "layout", "remaining" }) Assert.Equal(before.GetProperty(key).ToString(), after.GetProperty(key).ToString());
        Assert.Equal(before.GetProperty("current").GetProperty("id").GetString(), after.GetProperty("current").GetProperty("id").GetString());
        await h.Play(18);
        Assert.Equal("Completed", (await h.State()).GetProperty("session").GetProperty("status").GetString());
    }

    [Fact] // T17
    public async Task Delivered_award_needs_review()
    {
        using var h = new Host();
        await h.StartFormal();
        await h.Play(3);
        var awards = (await h.Overview()).GetProperty("awards").EnumerateArray().ToArray();
        string Id(int i) => awards[i].GetProperty("id").GetString()!;
        Assert.Equal("needs_review", (await h.Post("/api/admin/correction", await h.Command("undo-latest") with { TargetId = Id(0), Reason = "x" })).Body.GetProperty("error").GetString());
        Assert.Equal("review_required", (await h.Post("/api/admin/correction", await h.Command("review-swap") with { TargetId = Id(0), OtherId = Id(1), Reason = "x" })).Body.GetProperty("error").GetString());

        await h.Ok("/api/admin/correction", await h.Command("review-open") with { Reason = "核對" });
        Assert.Equal("review_locked", (await h.Post("/api/game/shots", Host.Shot(await h.State()))).Body.GetProperty("error").GetString());
        await h.Ok("/api/admin/correction", await h.Command("review-swap") with { TargetId = Id(0), OtherId = Id(1), Reason = "拿反了", Flag = true });
        await h.Ok("/api/admin/correction", await h.Command("review-void") with { TargetId = Id(2), Reason = "重投" });
        await h.Ok("/api/admin/correction", await h.Command("review-close") with { Reason = "完成" });

        var valid = (await h.Overview()).GetProperty("awards").EnumerateArray().Where(a => a.GetProperty("voidAt").ValueKind == JsonValueKind.Null).ToArray();
        Assert.Equal(2, valid.Length);
        int No(string code) => valid.Single(a => a.GetProperty("code").GetString() == code).GetProperty("prizeNo").GetInt32();
        Assert.Equal(awards[1].GetProperty("prizeNo").GetInt32(), No(awards[0].GetProperty("code").GetString()!));
        Assert.Equal(18, (await h.State()).GetProperty("layout").GetProperty("slots").GetArrayLength());
        await h.Play(18);
        Assert.Equal("Completed", (await h.State()).GetProperty("session").GetProperty("status").GetString());
    }

    [Fact]
    public async Task Manual_award_defer_absent_and_rename()
    {
        using var h = new Host();
        await h.StartFormal(4);
        var first = (await h.State()).GetProperty("current").GetProperty("id").GetString();
        var layout = (await h.State()).GetProperty("layout").ToString();
        await h.Ok("/api/admin/correction", await h.Command("defer") with { TargetId = first, Reason = "去洗手間" });
        var state = await h.State();
        Assert.NotEqual(first, state.GetProperty("current").GetProperty("id").GetString());
        Assert.Equal(layout, state.GetProperty("layout").ToString()); // 換人不重新洗牌
        await h.Ok("/api/admin/correction", await h.Command("absent") with { TargetId = first, Reason = "先離開" });
        await h.Ok("/api/admin/correction", await h.Command("rename") with { TargetId = first, Text = "測試更名", Reason = "錯字" });
        Assert.Equal(400, (await h.Post("/api/admin/manual-award", await h.Command() with { PrizeNo = 7 })).Status);
        await h.Ok("/api/admin/manual-award", await h.Command() with { PrizeNo = 7, Reason = "投影故障" });
        Assert.Equal("Manual", (await h.State()).GetProperty("pending").GetProperty("source").GetString());
        await h.Advance();
        await h.Play(2);
        Assert.Equal("Completed", (await h.State()).GetProperty("session").GetProperty("status").GetString());
        await h.Ok("/api/admin/correction", await h.Command("present") with { TargetId = first, Reason = "回來了" });
        await h.Play(1);
        Assert.Equal(16, (await h.State()).GetProperty("remaining").GetArrayLength());
    }
}
