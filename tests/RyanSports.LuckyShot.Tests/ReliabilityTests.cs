using System.IO.Compression;
using System.Net.Http.Json;
using System.Text.Json;
using RyanSports.LuckyShot.Web;

namespace RyanSports.LuckyShot.Tests;

public class RecoveryTests
{
    private sealed class PowerLoss : Exception;

    [Fact] // T11、T12
    public async Task Interruption_before_commit_rolls_back_and_after_commit_recovers()
    {
        using var h = new Host();
        await h.StartFormal();
        var before = await h.State();
        var request = Host.Shot(before);

        h.Game.TestHook = stage => { if (stage == "before-commit") throw new PowerLoss(); };
        Assert.Equal(500, (await h.Post("/api/game/shots", request)).Status);
        using (var restarted = new Host(h.Dir)) Assert.Equal(before.ToString(), (await restarted.State()).ToString());

        h.Game.TestHook = stage => { if (stage == "after-commit") throw new PowerLoss(); };
        Assert.Equal(500, (await h.Post("/api/game/shots", request)).Status);
        using (var restarted = new Host(h.Dir))
        {
            var state = await restarted.State();
            Assert.Equal("Revealing", state.GetProperty("session").GetProperty("status").GetString());
            var pending = state.GetProperty("pending");
            Assert.NotEmpty(pending.GetProperty("shot").GetProperty("trajectory").EnumerateArray());
            // 前端逾時後以同一個 ID 重試，得到原本的結果。
            var retry = await restarted.Ok("/api/game/shots", request);
            Assert.Equal(pending.GetProperty("prizeNo").GetInt32(), retry.GetProperty("hitPrizeNo").GetInt32());
            Assert.Single((await restarted.Overview()).GetProperty("awards").EnumerateArray());
            await restarted.Advance();
            var next = await restarted.State();
            using var again = new Host(h.Dir);
            Assert.Equal(next.ToString(), (await again.State()).ToString());
        }
    }

    [Fact] // T15
    public async Task Write_failure_stops_the_game_without_fake_success()
    {
        using var h = new Host();
        await h.StartFormal();
        await h.Play(1);
        var state = await h.State();
        var db = Path.Combine(h.Dir, "sessions", state.GetProperty("session").GetProperty("id").GetString()!, "session.db");
        File.SetAttributes(db, FileAttributes.ReadOnly);
        try
        {
            Assert.Equal(503, (await h.Post("/api/game/shots", Host.Shot(state))).Status);
            File.SetAttributes(db, FileAttributes.Normal);
            // 恢復可寫後仍維持停用，直到主持人重新檢查。
            Assert.Equal(503, (await h.Post("/api/game/shots", Host.Shot(state))).Status);
            Assert.NotEqual(JsonValueKind.Null, (await h.State()).GetProperty("fault").ValueKind);
        }
        finally { File.SetAttributes(db, FileAttributes.Normal); }
        await h.Ok("/api/admin/storage/recheck", new { });
        Assert.Single((await h.Overview()).GetProperty("awards").EnumerateArray());
        await h.Play(1);
    }

    [Fact]
    public async Task Backup_failure_blocks_next_round_until_risk_is_accepted()
    {
        using var h = new Host();
        await h.StartFormal();
        var work = Path.Combine(h.Dir, "work");
        Directory.Delete(work, true);
        await File.WriteAllTextAsync(work, "占用路徑，讓備份失敗");
        await h.ShootHit();
        Assert.Equal("backup_failed", (await h.Post("/api/game/advance", await h.Command() with { Flag = true })).Body.GetProperty("error").GetString());
        await h.Ok("/api/game/advance", await h.Command() with { Flag = true, Reason = "接受風險" });
        File.Delete(work);
        await h.Ok("/api/admin/backup", new { });
        await h.Play(1);
    }
}

public class BackupTests
{
    private static async Task<byte[]> LatestBackup(Host h)
    {
        await h.Ok("/api/admin/backup", new { });
        var list = await h.Http.GetFromJsonAsync<JsonElement>("/api/admin/backups");
        return await h.Http.GetByteArrayAsync("/api/admin/backups/" + list[0].GetProperty("fileName").GetString());
    }

    private static async Task<(int Status, JsonElement Body)> Preview(Host h, byte[] zip)
    {
        using var form = new MultipartFormDataContent { { new ByteArrayContent(zip), "file", "b.zip" } };
        var response = await h.Http.PostAsync("/api/admin/restore/preview", form);
        return ((int)response.StatusCode, await response.Content.ReadFromJsonAsync<JsonElement>());
    }

    private static string Essence(JsonElement s) => string.Join("|", new[] { "layout", "remaining", "current", "next", "participants" }.Select(k => s.GetProperty(k).ToString()));

    [Theory] // T13
    [InlineData(7)]
    [InlineData(19)]
    public async Task Restore_on_another_computer(int rounds)
    {
        using var source = new Host();
        await source.StartFormal();
        await source.Play(rounds);
        var zip = await LatestBackup(source);
        using var target = new Host();
        var preview = await Preview(target, zip);
        Assert.Equal(200, preview.Status);
        var token = preview.Body.GetProperty("token").GetString();
        Assert.Equal(400, (await target.Post("/api/admin/restore/commit", new { token, confirm = "" })).Status);
        await target.Ok("/api/admin/restore/commit", new { token, confirm = "確認還原" });
        Assert.Equal(Essence(await source.State()), Essence(await target.State()));
        Assert.Equal((await source.Overview()).GetProperty("awards").ToString(), (await target.Overview()).GetProperty("awards").ToString());
        await target.Play(20 - rounds);
        Assert.Equal("Completed", (await target.State()).GetProperty("session").GetProperty("status").GetString());
    }

    [Fact]
    public async Task Older_backup_warns_and_restore_invalidates_old_commands()
    {
        using var h = new Host();
        await h.StartFormal();
        await h.Play(1);
        var zip = await LatestBackup(h);
        await h.Play(2);
        var stale = Host.Shot(await h.State());
        var preview = await Preview(h, zip);
        Assert.Contains("從 3 筆得獎回到 1 筆", preview.Body.GetProperty("warnings")[0].GetString());
        await h.Ok("/api/admin/restore/commit", new { token = preview.Body.GetProperty("token").GetString(), confirm = "確認還原" });
        Assert.Equal(19, (await h.State()).GetProperty("remaining").GetArrayLength());
        Assert.Equal(409, (await h.Post("/api/game/shots", stale)).Status);
        var files = Directory.GetFiles(Path.Combine(h.Dir, "backups"), "*before-restore.zip", SearchOption.AllDirectories);
        Assert.Single(files);
    }

    [Fact] // T14
    public async Task Tampered_backups_are_rejected()
    {
        using var h = new Host();
        await h.StartFormal();
        await h.Play(1);
        var zip = await LatestBackup(h);
        var before = await h.State();

        byte[] Edit(Action<ZipArchive> edit)
        {
            var stream = new MemoryStream();
            stream.Write(zip);
            using (var archive = new ZipArchive(stream, ZipArchiveMode.Update, true)) edit(archive);
            return stream.ToArray();
        }
        static void Replace(ZipArchive z, string name, Func<string, string> change)
        {
            string text;
            using (var r = new StreamReader(z.GetEntry(name)!.Open())) text = r.ReadToEnd();
            z.GetEntry(name)!.Delete();
            using var w = new StreamWriter(z.CreateEntry(name).Open());
            w.Write(change(text));
        }

        var cases = new Dictionary<string, byte[]>
        {
            ["損毀"] = zip[..(zip.Length / 2)],
            ["校驗值"] = Edit(z => { using var s = z.GetEntry("session.db")!.Open(); s.Seek(5000, SeekOrigin.Begin); s.WriteByte(0xAA); }),
            ["不相容"] = Edit(z => Replace(z, "manifest.json", t => t.Replace("\"schemaVersion\":1", "\"schemaVersion\":0"))),
            ["不符"] = Edit(z => Replace(z, "manifest.json", t => t.Replace(before.GetProperty("session").GetProperty("id").GetString()!, new string('a', 32)))),
            ["檔案清單"] = Edit(z => z.CreateEntry("../evil.txt")),
        };
        foreach (var (expected, bytes) in cases)
        {
            var (status, body) = await Preview(h, bytes);
            Assert.Equal(400, status);
            Assert.Contains(expected, body.GetProperty("message").GetString());
        }
        Assert.Equal(before.ToString(), (await h.State()).ToString());
    }

    [Fact]
    public async Task Keeps_baseline_and_thirty_recent_and_copies_to_external()
    {
        using var h = new Host();
        var usb = Path.Combine(h.Dir, "usb");
        Directory.CreateDirectory(usb);
        await h.Ok("/api/admin/settings", new AppSettings { ExternalBackupDir = usb });
        await h.StartFormal();
        await h.Play(17);
        var files = Directory.GetFiles(Path.Combine(h.Dir, "backups"), "*.zip", SearchOption.AllDirectories);
        Assert.Equal(31, files.Length);
        Assert.Single(files, f => f.EndsWith("-baseline.zip"));
        Assert.Equal(35, Directory.GetFiles(usb).Length);
    }
}

public class SecurityTests
{
    [Fact] // T22
    public async Task Unopened_prizes_never_reach_the_public_state()
    {
        using var h = new Host();
        await h.StartFormal();
        Assert.DoesNotContain("機密獎品", await h.Http.GetStringAsync("/api/session/state"));
        await h.ShootHit();
        var text = await h.Http.GetStringAsync("/api/session/state");
        Assert.Single(System.Text.RegularExpressions.Regex.Matches(text, "機密獎品").DistinctBy(m => m.Index));
    }

    [Fact]
    public async Task Admin_requires_pin_and_same_origin()
    {
        using var h = new Host();
        await h.StartFormal();
        var guest = h.Client();
        foreach (var path in new[] { "overview", "prizes", "awards", "export", "backups", "audit", "resets" })
            Assert.Equal(401, (int)(await guest.GetAsync("/api/admin/" + path)).StatusCode);
        Assert.Equal(401, (int)(await guest.PostAsJsonAsync("/api/game/advance", await h.Command())).StatusCode);
        Assert.Equal(401, (int)(await guest.PostAsJsonAsync("/api/admin/session/reset", await h.Command() with { Text = "確認重置", Reason = "測試" })).StatusCode);
        Assert.Equal(409, (int)(await guest.PostAsJsonAsync("/api/host/setup", new { pin = "another-pin" })).StatusCode);

        async Task<int> Send(Action<HttpRequestMessage> change)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, "/api/host/sign-in") { Content = JsonContent.Create(new { pin = "test-pin-123" }) };
            var plain = h.Client();
            plain.DefaultRequestHeaders.Clear();
            request.Headers.Add("Origin", "http://localhost");
            request.Headers.Add("X-LuckyShot", "1");
            change(request);
            return (int)(await plain.SendAsync(request)).StatusCode;
        }
        Assert.Equal(200, await Send(_ => { }));
        Assert.Equal(403, await Send(r => { r.Headers.Remove("Origin"); r.Headers.Add("Origin", "http://evil.example"); }));
        Assert.Equal(403, await Send(r => r.Headers.Remove("Origin")));
        Assert.Equal(403, await Send(r => r.Headers.Remove("X-LuckyShot")));
        Assert.Equal(403, await Send(r => r.Headers.Host = "evil.example"));
    }

    [Fact]
    public async Task Pin_is_hashed_and_guessing_is_throttled()
    {
        using var h = new Host();
        Assert.DoesNotContain("test-pin-123", await File.ReadAllTextAsync(Path.Combine(h.Dir, "host-auth.json")));
        for (var i = 0; i < 5; i++) Assert.Equal(401, (await h.Post("/api/host/sign-in", new { pin = "wrong-pin" })).Status);
        Assert.Equal(429, (await h.Post("/api/host/sign-in", new { pin = "test-pin-123" })).Status);
    }

    [Fact]
    public async Task Pin_is_optional_and_can_be_removed()
    {
        using var h = new Host();
        using var guest = h.Client();
        Assert.Equal(401, (int)(await guest.GetAsync("/api/admin/overview")).StatusCode);
        Assert.Equal(401, (int)(await guest.PostAsJsonAsync("/api/admin/pin/remove", new { pin = "test-pin-123" })).StatusCode);
        Assert.Equal(401, (await h.Post("/api/admin/pin/remove", new { pin = "wrong-pin" })).Status);
        Assert.Equal(200, (await h.Post("/api/admin/pin/remove", new { pin = "test-pin-123" })).Status);
        Assert.Equal(200, (int)(await guest.GetAsync("/api/admin/overview")).StatusCode);
        // 沒有 PIN 時，仍然拒絕其他網站代送的請求。
        guest.DefaultRequestHeaders.Remove("Origin");
        guest.DefaultRequestHeaders.Add("Origin", "http://evil.example");
        Assert.Equal(403, (int)(await guest.GetAsync("/api/admin/overview")).StatusCode);
        Assert.Equal(400, (await h.Post("/api/host/setup", new { pin = "123" })).Status);
        Assert.Equal(200, (await h.Post("/api/host/setup", new { pin = "1111" })).Status);
    }

    [Fact]
    public void Temp_folder_is_refused() =>
        Assert.Throws<InvalidOperationException>(() => new DataPaths(Path.Combine(Path.GetTempPath(), "x")));

    [Theory] // 發布版的資料在啟動檔旁，不在 app 裡面
    [InlineData(@"D:\摸彩\app\")]
    [InlineData(@"D:\摸彩\")]
    public void Data_lives_beside_the_launcher(string programDir) => Assert.Equal(@"D:\摸彩\data", DataPaths.DefaultRoot(programDir));

    [Fact]
    public async Task Prize_image_is_checked_and_only_public_after_award()
    {
        using var h = new Host();
        await h.Ok("/api/admin/session/mode", new { mode = "formal" });
        await h.Import("participants", "測試員01");
        await h.Import("prizes", Host.PrizeCsv);
        async Task<int> Upload(int no, byte[] content)
        {
            var c = await h.Command();
            using var form = new MultipartFormDataContent { { new ByteArrayContent(content), "file", "a.png" }, { new StringContent(c.SessionId), "sessionId" }, { new StringContent(c.CommandId), "commandId" }, { new StringContent(c.ExpectedStateVersion.ToString()), "expectedStateVersion" } };
            return (int)(await h.Http.PostAsync($"/api/admin/prizes/{no}/image", form)).StatusCode;
        }
        Assert.Equal(400, await Upload(1, "MZ not an image"u8.ToArray()));
        for (var no = 1; no <= 20; no++) Assert.Equal(200, await Upload(no, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, (byte)no]));
        await h.Ok("/api/admin/session/start", await h.Command() with { Flag = true, Reason = "測試" });
        Assert.DoesNotContain("prize-", await h.Http.GetStringAsync("/api/session/state"));
        var url = (await h.ShootHit()).GetProperty("reveal").GetProperty("imageUrl").GetString();
        Assert.Equal(200, (int)(await h.Client().GetAsync(url)).StatusCode);
        Assert.Equal(404, (int)(await h.Client().GetAsync("/api/session/reveal-image/" + new string('0', 32))).StatusCode);
    }
}
