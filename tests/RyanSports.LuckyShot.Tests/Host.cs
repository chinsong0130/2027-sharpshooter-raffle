using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using RyanSports.LuckyShot.Core;
using RyanSports.LuckyShot.Web;

namespace RyanSports.LuckyShot.Tests;

/// <summary>以獨立資料目錄啟動完整服務。所有人名與獎品都是測試代碼。</summary>
public sealed class Host : IDisposable
{
    private readonly bool _ownsDir;
    private readonly WebApplicationFactory<Program> _factory;
    public string Dir { get; }
    public HttpClient Http { get; }
    public GameService Game => _factory.Services.GetRequiredService<GameService>();

    public Host(string? dir = null, bool signIn = true)
    {
        _ownsDir = dir is null;
        Dir = dir ?? Path.Combine(Path.GetTempPath(), "luckyshot-test-" + Guid.NewGuid().ToString("N"));
        _factory = new WebApplicationFactory<Program>().WithWebHostBuilder(b => b.UseEnvironment("Testing").UseSetting("LuckyShot:DataDir", Dir));
        Http = Client();
        if (signIn)
        {
            var pin = new { pin = "test-pin-123" };
            var path = File.Exists(Path.Combine(Dir, "host-auth.json")) ? "/api/host/sign-in" : "/api/host/setup";
            Http.PostAsJsonAsync(path, pin).Result.EnsureSuccessStatusCode();
        }
    }

    public HttpClient Client()
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("Origin", "http://localhost");
        client.DefaultRequestHeaders.Add("X-LuckyShot", "1");
        return client;
    }

    public async Task<JsonElement> State() => await Http.GetFromJsonAsync<JsonElement>("/api/session/state");
    public async Task<JsonElement> Overview() => await Http.GetFromJsonAsync<JsonElement>("/api/admin/overview");

    public async Task<(int Status, JsonElement Body)> Post(string path, object body)
    {
        var response = await Http.PostAsJsonAsync(path, body);
        var text = await response.Content.ReadAsStringAsync();
        return ((int)response.StatusCode, text == "" ? default : JsonSerializer.Deserialize<JsonElement>(text));
    }

    public async Task<JsonElement> Ok(string path, object body)
    {
        var (status, result) = await Post(path, body);
        Assert.True(status == 200, $"{path} → {status} {result}");
        return result;
    }

    public async Task<CommandRequest> Command(string? kind = null)
    {
        var s = (await State()).GetProperty("session");
        return new(s.GetProperty("id").GetString()!, Guid.NewGuid().ToString("N"), s.GetProperty("stateVersion").GetInt32(), kind);
    }

    public static string PrizeCsv => "PrizeNo,PrizeName,ImageFile,Remark\n" + string.Join("\n", Enumerable.Range(1, 20).Select(i => $"{i},機密獎品{i:00},,"));

    public async Task Import(string kind, string text)
    {
        var preview = await Ok("/api/admin/import/paste", new { kind, text });
        Assert.Empty(preview.GetProperty("errors").EnumerateArray());
        await Ok("/api/admin/import/commit", await Command() with { TargetId = preview.GetProperty("token").GetString() });
    }

    public async Task StartFormal(int people = 20)
    {
        await Ok("/api/admin/session/mode", new { mode = "formal" });
        await Import("participants", string.Join("\n", Enumerable.Range(1, people).Select(i => $"測試員{i:00}")));
        await Import("prizes", PrizeCsv);
        await Ok("/api/admin/session/start", await Command() with { Flag = people < 20, Reason = people < 20 ? "測試缺席" : null });
    }

    /// <summary>以一般刻度找出可命中（或必定落空）的角度。</summary>
    public static (double D, double E) Aim(JsonElement state, bool hit = true)
    {
        var physics = state.GetProperty("physics").Deserialize<PhysicsConfig>(SessionDb.Json)!;
        var slots = state.GetProperty("layout").GetProperty("slots").Deserialize<LayoutSlot[]>(SessionDb.Json)!;
        var options = from i in Enumerable.Range(0, (int)Math.Round((physics.DirectionMax - physics.DirectionMin) / physics.DirectionStep) + 1)
                      from j in Enumerable.Range(0, (int)Math.Round((physics.ElevationMax - physics.ElevationMin) / physics.ElevationStep) + 1)
                      let d = physics.DirectionMin + i * physics.DirectionStep
                      let e = physics.ElevationMin + j * physics.ElevationStep
                      where ShotCalculator.Calculate(physics, slots, d, e).HitPrizeNo is not null == hit select (d, e);
        return options.OrderBy(_ => Random.Shared.Next()).First();
    }

    public static ShotRequest Shot(JsonElement state, bool hit = true)
    {
        var (d, e) = Aim(state, hit);
        var s = state.GetProperty("session");
        return new(s.GetProperty("id").GetString()!, Guid.NewGuid().ToString("N"), s.GetProperty("stateVersion").GetInt32(), state.GetProperty("layout").GetProperty("version").GetInt32(), d, e);
    }

    public async Task<JsonElement> ShootHit() => await Ok("/api/game/shots", Shot(await State()));
    public async Task Advance(bool delivered = true) => await Ok("/api/game/advance", await Command() with { Flag = delivered });
    public async Task Play(int rounds) { for (var i = 0; i < rounds; i++) { await ShootHit(); await Advance(); } }

    public void Dispose()
    {
        _factory.Dispose();
        if (_ownsDir) Directory.Delete(Dir, true);
    }
}
