using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using RyanSports.LuckyShot.Core;
using RyanSports.LuckyShot.Web;

namespace RyanSports.LuckyShot.Tests;

/// <summary>用正式資料試玩後，把場次重置回「正式開始」之前。</summary>
public class ResetTests
{
    private const string Url = "/api/admin/session/reset", Fix = "/api/admin/correction";

    private static async Task<CommandRequest> Reset(Host h, string? reason = "試玩結束", string? text = "確認重置") => await h.Command() with { Reason = reason, Text = text };
    private static string[] Archives(Host h) => Directory.GetFiles(Path.Combine(h.Dir, "backups"), "*-before-reset.zip", SearchOption.AllDirectories);
    private static string Id(JsonElement x) => x.GetProperty("id").GetString()!;
    private static async Task<string> Status(Host h) => (await h.State()).GetProperty("session").GetProperty("status").GetString()!;
    private static async Task<string> DbPath(Host h) => Path.Combine(h.Dir, "sessions", Id((await h.State()).GetProperty("session")), "session.db");
    private static JsonElement[] Valid(JsonElement overview) => overview.GetProperty("awards").EnumerateArray().Where(a => a.GetProperty("voidAt").ValueKind == JsonValueKind.Null).ToArray();
    private static async Task<(string Id, int Order, bool Eligible)[]> Roster(Host h) =>
        (await h.Overview()).GetProperty("participants").EnumerateArray().Select(p => (Id(p), p.GetProperty("drawOrder").GetInt32(), p.GetProperty("eligible").GetBoolean())).ToArray();
    private static async Task<CommandRequest> Change(Host h, string kind, string id) => await h.Command(kind) with { TargetId = id, Reason = "測試" };

    [Fact]
    public async Task Reset_clears_the_trial_and_the_session_can_be_played_again()
    {
        using var h = new Host();
        await h.StartFormal();
        await h.Play(3);
        await h.Ok("/api/game/shots", Host.Shot(await h.State(), hit: false));
        var stale = Host.Shot(await h.State());

        var result = await h.Ok(Url, await Reset(h));
        Assert.True(result.GetProperty("reset").GetBoolean());
        Assert.Equal(3, result.GetProperty("clearedAwards").GetInt32());
        Assert.Equal(4, result.GetProperty("clearedShots").GetInt32());
        Assert.True(result.GetProperty("rosterRestored").GetBoolean());
        Assert.EndsWith("-before-reset.zip", result.GetProperty("backup").GetString());

        var state = await h.State();
        Assert.Equal("Configured", state.GetProperty("session").GetProperty("status").GetString());
        Assert.Equal(result.GetProperty("stateVersion").GetInt32(), state.GetProperty("session").GetProperty("stateVersion").GetInt32());
        foreach (var key in new[] { "layout", "current", "pending" }) Assert.Equal(JsonValueKind.Null, state.GetProperty(key).ValueKind);
        Assert.Empty(state.GetProperty("remaining").EnumerateArray());
        var overview = await h.Overview();
        Assert.False(overview.GetProperty("session").GetProperty("started").GetBoolean());
        Assert.Empty(overview.GetProperty("awards").EnumerateArray());
        Assert.Empty(overview.GetProperty("startProblems").EnumerateArray());
        Assert.Equal(result.GetProperty("backup").GetString(), overview.GetProperty("backup").GetProperty("last").GetProperty("fileName").GetString());
        Assert.All(overview.GetProperty("participants").EnumerateArray(), p =>
        {
            Assert.False(p.GetProperty("done").GetBoolean());
            Assert.False(p.GetProperty("isCurrent").GetBoolean());
            Assert.Equal(0, p.GetProperty("misses").GetInt32());
        });
        var csv = await h.Http.GetStringAsync("/api/admin/export");
        Assert.Equal(21, csv.Trim().Split("\r\n").Length);
        Assert.DoesNotContain("已交付", csv);
        Assert.Equal(409, (await h.Post("/api/game/shots", stale)).Status);

        // 回到開始前：名單可以重新匯入，開始後能完整玩完一場。
        await h.Import("participants", string.Join("\n", Enumerable.Range(1, 20).Select(i => $"測試員{i:00}")));
        await h.Ok("/api/admin/session/start", await h.Command());
        Assert.Equal(409, (await h.Post("/api/game/shots", stale)).Status);
        Assert.Equal(20, (await h.State()).GetProperty("remaining").GetArrayLength());
        await h.Play(20);
        Assert.Equal("Completed", await Status(h));
        var awards = Valid(await h.Overview());
        Assert.Equal(20, awards.Select(a => a.GetProperty("code").GetString()).Distinct().Count());
        Assert.Equal(20, awards.Select(a => a.GetProperty("prizeNo").GetInt32()).Distinct().Count());
        using var restarted = new Host(h.Dir);
        Assert.Equal((await h.State()).ToString(), (await restarted.State()).ToString());
    }

    [Fact]
    public async Task Reset_puts_order_and_attendance_back_to_how_they_were_at_start()
    {
        using var h = new Host();
        await h.Ok("/api/admin/session/mode", new { mode = "formal" });
        await h.Import("participants", string.Join("\n", Enumerable.Range(1, 6).Select(i => $"測試員{i:00}")));
        await h.Import("prizes", Host.PrizeCsv);
        var imported = (await Roster(h)).Select(p => p.Id).ToArray();
        await h.Ok("/api/admin/setup", await h.Command("order") with { Order = Enumerable.Reverse(imported).ToArray() });
        await h.Ok("/api/admin/setup", await h.Command("attendance") with { TargetId = imported[2], Flag = false });
        await h.Ok("/api/admin/session/start", await h.Command() with { Flag = true, Reason = "只測六人" });
        var atStart = await Roster(h);
        var order = atStart.Select(p => p.Id).ToArray();
        Assert.Equal(imported[2], order[3]);

        await h.Play(1);
        await h.Ok(Fix, await Change(h, "select", order[4]));
        await h.Ok(Fix, await Change(h, "defer", order[4]));
        await h.Ok(Fix, await Change(h, "absent", order[2]));
        await h.Ok(Fix, await Change(h, "present", order[3]));
        await h.Ok(Fix, await Change(h, "rename", order[5]) with { Text = "測試更名" });
        await h.Ok(Fix, await h.Command("prize-text") with { PrizeNo = 4, Text = "測試備註", Reason = "補充" });
        Assert.NotEqual(atStart, await Roster(h));

        Assert.True((await h.Ok(Url, await Reset(h))).GetProperty("rosterRestored").GetBoolean());
        Assert.Equal(atStart, await Roster(h));
        // 更正過的姓名與獎品備註不是試玩資料，保留。
        Assert.Equal("測試更名", (await h.Overview()).GetProperty("participants").EnumerateArray().Single(p => Id(p) == order[5]).GetProperty("name").GetString());
        var prizes = await h.Http.GetFromJsonAsync<JsonElement>("/api/admin/prizes");
        Assert.Equal("測試備註", prizes.GetProperty("items").EnumerateArray().Single(p => p.GetProperty("no").GetInt32() == 4).GetProperty("remark").GetString());

        await h.Ok("/api/admin/session/start", await h.Command() with { Flag = true, Reason = "只測六人" });
        Assert.Equal(order[0], Id((await h.State()).GetProperty("current")));
        await h.Play(5);
        Assert.Equal("Completed", await Status(h));
        // 第二次重置用的是第二次開始時的快照。
        Assert.True((await h.Ok(Url, await Reset(h, "再試一次"))).GetProperty("rosterRestored").GetBoolean());
        Assert.Equal(atStart, await Roster(h));
    }

    [Fact]
    public async Task Reset_record_keeps_the_winners_and_its_backup_survives_and_restores()
    {
        using var h = new Host();
        await h.StartFormal();
        await h.Play(2);
        await h.ShootHit();
        await h.Ok(Fix, await Change(h, "undo-latest", Id((await h.Overview()).GetProperty("awards")[0])));
        await h.ShootHit();
        var before = Valid(await h.Overview());
        Assert.Equal(3, before.Length);
        string Key(JsonElement a, string name) => $"{a.GetProperty("code").GetString()}|{a.GetProperty(name).GetString()}|{a.GetProperty("prizeNo").GetInt32()}|{a.GetProperty("prizeName").GetString()}|{a.GetProperty("deliveredAt").ValueKind}";

        var result = await h.Ok(Url, await Reset(h, "尾牙前試玩"));
        var backup = result.GetProperty("backup").GetString()!;
        var records = await h.Http.GetFromJsonAsync<JsonElement>("/api/admin/resets");
        var record = Assert.Single(records.EnumerateArray());
        Assert.Equal("尾牙前試玩", record.GetProperty("reason").GetString());
        Assert.Equal("Revealing", record.GetProperty("status").GetString());
        Assert.Equal(4, record.GetProperty("clearedShots").GetInt32());
        Assert.Equal(1, record.GetProperty("voided").GetInt32());
        Assert.Equal(backup, record.GetProperty("backup").GetString());
        Assert.Equal(JsonValueKind.String, record.GetProperty("at").ValueKind);
        Assert.Equal(before.Select(a => Key(a, "winner")).Order(), record.GetProperty("awards").EnumerateArray().Select(a => Key(a, "name")).Order());
        Assert.Equal(2, record.GetProperty("awards").EnumerateArray().Count(a => a.GetProperty("deliveredAt").ValueKind == JsonValueKind.String));
        var audit = (await h.Http.GetFromJsonAsync<JsonElement>("/api/admin/audit"))[0];
        Assert.Equal("reset", audit.GetProperty("operation").GetString());
        var kept = JsonDocument.Parse(audit.GetProperty("before").GetString()!).RootElement.GetProperty("awards").EnumerateArray().Select(a => a.GetProperty("name").GetString());
        Assert.Equal(before.Select(a => a.GetProperty("winner").GetString()).Order(), kept.Order());
        Assert.Equal(200, (int)(await h.Http.GetAsync("/api/admin/backups/" + backup)).StatusCode);

        // 之後再產生三十份以上的備份，重置前的備份不會被輪替清掉。
        await h.Ok("/api/admin/session/start", await h.Command());
        await h.Play(20);
        var files = Directory.GetFiles(Path.Combine(h.Dir, "backups"), "*.zip", SearchOption.AllDirectories);
        Assert.Equal(33, files.Length);
        Assert.Equal(2, files.Count(f => f.EndsWith("-baseline.zip")));
        Assert.Equal(backup, Path.GetFileName(Assert.Single(Archives(h))));
        Assert.Single((await h.Http.GetFromJsonAsync<JsonElement>("/api/admin/resets")).EnumerateArray());

        // 萬一重置錯了，用這份備份可以把得獎紀錄找回來。
        var preview = await h.Ok("/api/admin/restore/preview-local", new { fileName = backup });
        Assert.Equal(3, preview.GetProperty("backup").GetProperty("validAwards").GetInt32());
        await h.Ok("/api/admin/restore/commit", new { token = preview.GetProperty("token").GetString(), confirm = "確認還原" });
        Assert.Equal("Revealing", await Status(h));
        Assert.Equal(before.Select(a => Key(a, "winner")).Order(), Valid(await h.Overview()).Select(a => Key(a, "winner")).Order());
        await h.Advance();
        await h.Play(17);
        Assert.Equal("Completed", await Status(h));
    }

    [Fact]
    public async Task Rejected_resets_change_nothing_and_make_no_backup()
    {
        using var h = new Host();
        Assert.Equal("practice", (await h.Post(Url, await Reset(h))).Body.GetProperty("error").GetString());
        await h.Ok("/api/admin/session/mode", new { mode = "formal" });
        await h.Import("participants", "測試員01\n測試員02\n測試員03");
        await h.Import("prizes", Host.PrizeCsv);
        Assert.Equal("not_started", (await h.Post(Url, await Reset(h))).Body.GetProperty("error").GetString());
        await h.Ok("/api/admin/session/start", await h.Command() with { Flag = true, Reason = "只測三人" });
        await h.Play(2);
        var (state, overview) = ((await h.State()).ToString(), (await h.Overview()).ToString());

        foreach (var text in new[] { "重置", "", null, "確認還原" }) Assert.Equal(400, (await h.Post(Url, await Reset(h, text: text))).Status);
        foreach (var reason in new[] { "", "   ", null, new string('長', 201) }) Assert.Equal(400, (await h.Post(Url, await Reset(h, reason))).Status);
        var good = await Reset(h);
        Assert.Equal("version_conflict", (await h.Post(Url, good with { ExpectedStateVersion = good.ExpectedStateVersion - 1 })).Body.GetProperty("error").GetString());
        Assert.Equal("session_changed", (await h.Post(Url, good with { SessionId = new string('0', 32) })).Body.GetProperty("error").GetString());
        Assert.Equal(400, (await h.Post(Url, good with { CommandId = "short" })).Status);

        Assert.Empty(Archives(h));
        Assert.Equal(state, (await h.State()).ToString());
        Assert.Equal(overview, (await h.Overview()).ToString());
        Assert.Empty((await h.Http.GetFromJsonAsync<JsonElement>("/api/admin/resets")).EnumerateArray());
    }

    [Fact]
    public async Task Reset_does_not_happen_when_its_backup_fails()
    {
        using var h = new Host();
        await h.StartFormal();
        await h.Play(2);
        var state = (await h.State()).ToString();
        var work = Path.Combine(h.Dir, "work");
        Directory.Delete(work, true);
        await File.WriteAllTextAsync(work, "占用路徑，讓備份失敗");
        var failed = await h.Post(Url, await Reset(h));
        Assert.Equal(503, failed.Status);
        Assert.Contains("沒有重置", failed.Body.GetProperty("message").GetString());
        Assert.Equal(state, (await h.State()).ToString());
        Assert.Equal(2, Valid(await h.Overview()).Length);

        File.Delete(work);
        Directory.CreateDirectory(work);
        await h.Ok(Url, await Reset(h));
        Assert.Single(Archives(h));
        Assert.Equal("Configured", await Status(h));
    }

    [Fact]
    public async Task Same_reset_command_replays_without_a_second_backup()
    {
        using var h = new Host();
        await h.StartFormal();
        await h.Play(1);
        var request = await Reset(h);
        var first = await h.Ok(Url, request);
        Assert.Equal(first.ToString(), (await h.Ok(Url, request)).ToString());
        Assert.Single(Archives(h));
        Assert.Equal("command_reused", (await h.Post(Url, request with { Reason = "另一個原因" })).Body.GetProperty("error").GetString());
        Assert.Equal("not_started", (await h.Post(Url, request with { CommandId = Guid.NewGuid().ToString("N") })).Body.GetProperty("error").GetString());
        Assert.Single(Archives(h));
        Assert.Single((await h.Http.GetFromJsonAsync<JsonElement>("/api/admin/resets")).EnumerateArray());
    }

    [Theory]
    [InlineData("aiming")]
    [InlineData("in-flight")]
    [InlineData("revealing")]
    [InlineData("paused")]
    [InlineData("review")]
    [InlineData("completed")]
    public async Task Reset_works_from_every_state(string from)
    {
        using var h = new Host();
        await h.StartFormal(3);
        await h.Play(from == "completed" ? 3 : 1);
        if (from == "in-flight") await h.Ok("/api/game/shots", Host.Shot(await h.State(), hit: false));
        if (from == "revealing") await h.ShootHit();
        if (from == "paused") await h.Ok("/api/admin/pause", await h.Command() with { Flag = true });
        if (from == "review") await h.Ok(Fix, await h.Command("review-open") with { Reason = "核對" });
        var expected = from switch { "revealing" => "Revealing", "completed" => "Completed", _ => "Aiming" };
        Assert.Equal(expected, await Status(h));

        await h.Ok(Url, await Reset(h));
        var session = (await h.Overview()).GetProperty("session");
        Assert.Equal("Configured", session.GetProperty("status").GetString());
        foreach (var flag in new[] { "paused", "reviewLocked", "started" }) Assert.False(session.GetProperty(flag).GetBoolean());
        foreach (var time in new[] { "startedAt", "completedAt" }) Assert.Equal(JsonValueKind.Null, session.GetProperty(time).ValueKind);
        Assert.Equal(expected, (await h.Http.GetFromJsonAsync<JsonElement>("/api/admin/resets"))[0].GetProperty("status").GetString());

        await h.Ok("/api/admin/session/start", await h.Command() with { Flag = true, Reason = "測試缺席" });
        Assert.Equal(JsonValueKind.Null, (await h.Overview()).GetProperty("switchBlocked").ValueKind);
        await h.Play(3);
        Assert.Equal("Completed", await Status(h));
        Assert.Equal(3, Valid(await h.Overview()).Length);
    }

    [Fact]
    public async Task Restart_after_reset_uses_the_current_shot_settings()
    {
        using var h = new Host();
        await h.StartFormal();
        using (var db = SessionDb.Open(await DbPath(h)))
        {
            var s = db.Session();
            s.Config = s.Config with { Version = "phys-old", Speed = 11 };
            db.Save(s);
        }
        PhysicsConfig Physics(JsonElement state) => state.GetProperty("physics").Deserialize<PhysicsConfig>(SessionDb.Json)!;
        Assert.Equal("phys-old", Physics(await h.State()).Version);

        await h.Ok(Url, await Reset(h));
        await h.Ok("/api/admin/session/start", await h.Command());
        Assert.Equal(new PhysicsConfig(), Physics(await h.State()));
        await h.Play(20);
        Assert.Equal("Completed", await Status(h));
    }

    [Fact]
    public async Task Session_started_by_an_older_version_keeps_its_current_order()
    {
        using var h = new Host();
        await h.StartFormal();
        using (var raw = new SqliteConnection($"Data Source={await DbPath(h)};Pooling=False"))
        {
            raw.Open();
            using var command = raw.CreateCommand();
            command.CommandText = "UPDATE AuditLog SET BeforeJson=NULL WHERE Operation='start'";
            Assert.Equal(1, command.ExecuteNonQuery());
        }
        var order = (await Roster(h)).Select(p => p.Id).ToArray();
        await h.Ok(Fix, await Change(h, "select", order[7]));
        await h.Ok(Fix, await Change(h, "absent", order[3]));
        var changed = await Roster(h);

        Assert.False((await h.Ok(Url, await Reset(h))).GetProperty("rosterRestored").GetBoolean());
        Assert.Equal(changed, await Roster(h));
        Assert.Equal("Configured", await Status(h));
    }

    [Fact]
    public async Task Practice_session_with_outdated_shot_settings_is_replaced_on_startup()
    {
        using var h = new Host();
        await h.StartFormal();
        await h.Play(1);
        var formal = (await h.State()).ToString();
        await h.Ok("/api/admin/session/mode", new { mode = "practice" });
        await h.Play(2);
        var old = Id((await h.State()).GetProperty("session"));
        using (var same = new Host(h.Dir)) Assert.Equal(old, Id((await same.State()).GetProperty("session")));

        using (var db = SessionDb.Open(await DbPath(h)))
        {
            var s = db.Session();
            s.Config = s.Config with { Version = "phys-old" };
            db.Save(s);
        }
        using var restarted = new Host(h.Dir);
        var state = await restarted.State();
        Assert.NotEqual(old, Id(state.GetProperty("session")));
        Assert.Equal("practice", state.GetProperty("session").GetProperty("mode").GetString());
        Assert.Equal(new PhysicsConfig(), state.GetProperty("physics").Deserialize<PhysicsConfig>(SessionDb.Json));
        Assert.Equal(20, state.GetProperty("remaining").GetArrayLength());
        Assert.False(Directory.Exists(Path.Combine(h.Dir, "sessions", old)));
        await restarted.Play(1);
        // 正式場次不受影響。
        await restarted.Ok("/api/admin/session/mode", new { mode = "formal" });
        Assert.Equal(formal, (await restarted.State()).ToString());
    }
}
