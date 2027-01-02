using System.Text;
using RyanSports.LuckyShot.Core;

namespace RyanSports.LuckyShot.Web;

public static class Limits
{
    public const int Import = 5_000_000, Image = 5_000_000, Backup = 100_000_000;
}

public static class Endpoints
{
    private sealed record PinRequest(string Pin, string? NewPin);
    private sealed record PasteRequest(string Kind, string Text);
    private sealed record ModeRequest(string Mode, string? Id, bool Copy, string? Confirm);
    private sealed record RestoreRequest(string Token, string Confirm);
    private sealed record RestoreLocalRequest(string FileName);

    public static void MapEndpoints(this WebApplication app)
    {
        app.MapGet("/", () => Results.Redirect("/stage.html"));
        app.MapGet("/api/session/state", (GameService g) => g.PublicState());
        app.MapGet("/api/session/reveal-image/{awardId}", (string awardId, GameService g) => Image(g.RevealImage(awardId)));
        app.MapPost("/api/game/shots", (ShotRequest r, GameService g) => Json(g.Shoot(r)));
        // 確認交付屬於主持人動作，路徑依規格書放在 game 下，另外檢查登入。
        app.MapPost("/api/game/advance", (CommandRequest r, GameService g, HostAuth auth, HttpContext c) =>
            auth.IsValid(c.Request.Cookies[HostAuth.Cookie]) ? Json(g.Advance(r)) : throw new AppException(401, "sign_in", "請先輸入主持人 PIN。"));

        app.MapGet("/api/host/status", (HostAuth auth, HttpContext c) => new { configured = auth.IsConfigured, signedIn = auth.IsValid(c.Request.Cookies[HostAuth.Cookie]) });
        app.MapPost("/api/host/setup", (PinRequest r, HostAuth auth, HttpContext c) => SignedIn(c, auth.SetUp(r.Pin)));
        app.MapPost("/api/host/sign-in", (PinRequest r, HostAuth auth, HttpContext c) => SignedIn(c, auth.SignIn(r.Pin)));
        app.MapPost("/api/host/sign-out", (HostAuth auth, HttpContext c) =>
        {
            auth.SignOut(c.Request.Cookies[HostAuth.Cookie]);
            c.Response.Cookies.Delete(HostAuth.Cookie);
            return Results.Ok();
        });

        var admin = app.MapGroup("/api/admin");
        admin.MapPost("/pin", (PinRequest r, HostAuth auth, HttpContext c) => SignedIn(c, auth.Change(r.Pin, r.NewPin ?? "")));
        admin.MapPost("/pin/remove", (PinRequest r, HostAuth auth, HttpContext c) =>
        {
            auth.Remove(r.Pin);
            c.Response.Cookies.Delete(HostAuth.Cookie);
            return Results.Ok();
        });
        admin.MapGet("/overview", (GameService g) => g.AdminOverview());
        admin.MapGet("/prizes", (GameService g) => g.Prizes());
        admin.MapGet("/prizes/{no:int}/image", (int no, GameService g) => Image(g.PrizeImage(no)));
        admin.MapGet("/awards", (GameService g) => g.Awards());
        admin.MapGet("/awards/{id}/replay", (string id, GameService g) => g.Replay(id));
        admin.MapGet("/audit", (GameService g) => g.Audit());
        admin.MapGet("/export", (GameService g) => { var (name, content) = g.ExportCsv(); return Results.File(content, "text/csv; charset=utf-8", name); });

        admin.MapGet("/template/{kind}.{format}", (string kind, string format) =>
        {
            if (kind is not ("participants" or "prizes") || format is not ("csv" or "xlsx")) return Results.NotFound();
            var rows = Spreadsheet.Template(kind);
            var name = (kind == "participants" ? "人員範本" : "獎品範本") + "." + format;
            return format == "xlsx"
                ? Results.File(Spreadsheet.Write(rows), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name)
                : Results.File(Encoding.UTF8.GetBytes("\uFEFF" + string.Join("\r\n", rows.Select(r => string.Join(',', r.Select(Csv.Cell)))) + "\r\n"), "text/csv; charset=utf-8", name);
        });
        admin.MapPost("/import/paste", (PasteRequest r, GameService g) =>
        {
            var plain = r.Kind == "participants" && !r.Text.Contains("DisplayName", StringComparison.OrdinalIgnoreCase);
            // 從試算表複製的內容以 Tab 分隔。
            return g.PreviewImport(r.Kind, ParseText(r.Text.Contains('\t') ? r.Text.Replace('\t', ',') : r.Text), plain);
        });
        admin.MapPost("/import/preview/{kind}", async (string kind, HttpRequest request, GameService g) =>
        {
            var (name, content) = await Upload(request, Limits.Import);
            return Path.GetExtension(name).ToLowerInvariant() switch
            {
                ".xlsx" => g.PreviewImport(kind, Spreadsheet.Read(content), false),
                ".csv" => g.PreviewImport(kind, ParseText(Utf8(content)), false),
                _ => throw AppException.Invalid("只接受 .xlsx 或 .csv 檔案。"),
            };
        });
        admin.MapPost("/import/commit", (CommandRequest r, GameService g) => Json(g.CommitImport(r)));
        admin.MapPost("/setup", (CommandRequest r, GameService g) => Json(g.Setup(r)));
        admin.MapPost("/prizes/{no:int}/image", async (int no, HttpRequest request, GameService g) =>
        {
            var (_, content) = await Upload(request, Limits.Image);
            var form = request.Form;
            if (!int.TryParse(form["expectedStateVersion"], out var version)) throw AppException.Invalid("請求格式不正確。");
            return g.SetPrizeImage(new CommandRequest(form["sessionId"].ToString(), form["commandId"].ToString(), version, PrizeNo: no), content);
        });
        admin.MapPost("/session/start", (CommandRequest r, GameService g) => Json(g.Start(r)));
        admin.MapPost("/pause", (CommandRequest r, GameService g) => Json(g.Pause(r)));
        admin.MapPost("/manual-award", (CommandRequest r, GameService g) => Json(g.ManualAward(r)));
        admin.MapPost("/correction", (CommandRequest r, GameService g) => Json(g.Correct(r)));
        admin.MapPost("/storage/recheck", (GameService g) => { g.RecheckStorage(); return Results.Ok(); });

        admin.MapPost("/session/mode", (ModeRequest r, GameService g) => { g.SwitchMode(r.Mode); return Results.Ok(); });
        admin.MapPost("/session/open", (ModeRequest r, GameService g) => { g.OpenFormal(r.Id ?? ""); return Results.Ok(); });
        admin.MapPost("/session/reset-practice", (GameService g) => { g.ResetPractice(); return Results.Ok(); });
        admin.MapPost("/session/reset", (CommandRequest r, GameService g) => Json(g.ResetFormal(r)));
        admin.MapGet("/resets", (GameService g) => g.Resets());
        admin.MapPost("/session/new", (ModeRequest r, GameService g) =>
        {
            if (r.Confirm != "建立新場次") throw AppException.Invalid("請輸入「建立新場次」。");
            g.NewFormal(r.Copy);
            return Results.Ok();
        });

        admin.MapPost("/settings", (AppSettings s, SettingsStore store) => { store.Save(s); return Results.Ok(); });

        admin.MapPost("/backup", (GameService g) => g.BackupNow());
        admin.MapGet("/backups", (GameService g) => g.ListBackups());
        admin.MapGet("/backups/{name}", (string name, GameService g) => Results.File(g.BackupPath(name), "application/zip", name));
        admin.MapPost("/restore/preview", async (HttpRequest request, GameService g) => g.PreviewRestore((await Upload(request, Limits.Backup)).Content))
            .WithMetadata(new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(Limits.Backup + 100_000));
        admin.MapPost("/restore/preview-local", (RestoreLocalRequest r, GameService g) => g.PreviewRestore(File.ReadAllBytes(g.BackupPath(r.FileName))));
        admin.MapPost("/restore/commit", (RestoreRequest r, GameService g) => { g.CommitRestore(r.Token, r.Confirm); return Results.Ok(); });
    }

    private static IResult Json(string json) => Results.Text(json, "application/json", Encoding.UTF8);

    private static IResult Image(string path) => Results.File(path, Path.GetExtension(path).ToLowerInvariant() switch { ".png" => "image/png", ".webp" => "image/webp", _ => "image/jpeg" });

    private static IResult SignedIn(HttpContext c, string token)
    {
        c.Response.Cookies.Append(HostAuth.Cookie, token, new CookieOptions { HttpOnly = true, SameSite = SameSiteMode.Strict, Path = "/" });
        return Results.Ok();
    }

    private static async Task<(string Name, byte[] Content)> Upload(HttpRequest request, int limit)
    {
        if (!request.HasFormContentType) throw AppException.Invalid("請選擇檔案。");
        var file = (await request.ReadFormAsync()).Files.FirstOrDefault() ?? throw AppException.Invalid("請選擇檔案。");
        if (file.Length > limit) throw AppException.Invalid($"檔案超過 {limit / 1_000_000} MB。");
        using var buffer = new MemoryStream();
        await file.CopyToAsync(buffer);
        return (file.FileName, buffer.ToArray());
    }

    private static string Utf8(byte[] content)
    {
        try { return new UTF8Encoding(false, true).GetString(content); }
        catch (DecoderFallbackException) { throw AppException.Invalid("CSV 不是 UTF-8 編碼。請在 Excel 另存為「CSV UTF-8（逗號分隔）」，或直接上傳 .xlsx。"); }
    }

    private static IReadOnlyList<ImportRow> ParseText(string text)
    {
        try { return Csv.Parse(text); }
        catch (FormatException e) { throw AppException.Invalid(e.Message); }
    }
}
