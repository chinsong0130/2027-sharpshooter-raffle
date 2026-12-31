using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Features;
using RyanSports.LuckyShot.Core;
using RyanSports.LuckyShot.Web;

try { Console.OutputEncoding = Encoding.UTF8; } catch (IOException) { }
var builder = WebApplication.CreateBuilder(new WebApplicationOptions { Args = args, ContentRootPath = ContentRoot() });
var config = builder.Configuration.GetSection("LuckyShot");
var testing = builder.Environment.IsEnvironment("Testing");

DataPaths? paths = null;
FileStream? instanceLock = null;
try
{
    paths = new DataPaths(config["DataDir"] is { Length: > 0 } d ? d : DataPaths.DefaultRoot(AppContext.BaseDirectory), testing);
    if (!testing) instanceLock = new FileStream(Path.Combine(paths.Root, "instance.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
}
catch (IOException) when (paths is not null && RunningUrl(paths) is { } running)
{
    // 再按一次啟動檔時，直接回到正在執行的主持人頁。
    Console.WriteLine($"神射摸彩王已經在執行：{running}");
    if (!config.GetValue("NoBrowser", false)) OpenBrowser(running);
    return 0;
}
catch (Exception e) when (e is InvalidOperationException or IOException or UnauthorizedAccessException)
{
    Console.Error.WriteLine(e is IOException ? "神射摸彩王已經在執行，請使用原本開啟的視窗。若確定沒有執行，請重新開機後再試。" : e.Message);
    if (!Console.IsInputRedirected) { Console.Error.WriteLine("按 Enter 關閉。"); Console.ReadLine(); }
    return 1;
}

var port = config.GetValue("Port", 5000);
if (!testing)
{
    var wanted = port;
    port = Enumerable.Range(wanted, 11).FirstOrDefault(IsFree);
    if (port == 0) { Console.Error.WriteLine($"連接埠 {wanted} 到 {wanted + 10} 都被占用，無法啟動。"); return 1; }
    if (port != wanted) Console.WriteLine($"連接埠 {wanted} 已被其他程式使用，改用 {port}。");
    builder.WebHost.ConfigureKestrel(k => k.Listen(IPAddress.Loopback, port));
}

builder.Services.AddSingleton(paths).AddSingleton<SettingsStore>().AddSingleton<BackupService>().AddSingleton<HostAuth>().AddSingleton<GameService>();
builder.Services.Configure<FormOptions>(o => o.MultipartBodyLengthLimit = Limits.Backup);
var app = builder.Build();
app.Lifetime.ApplicationStopped.Register(() => instanceLock?.Dispose());

app.Use(async (context, next) =>
{
    var (request, response) = (context.Request, context.Response);
    response.Headers.ContentSecurityPolicy = "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
    response.Headers.XContentTypeOptions = "nosniff";
    response.Headers["Referrer-Policy"] = "no-referrer";
    response.Headers.CacheControl = "no-store";
    try
    {
        // 只接受本機、正確的 Host；寫入動作另外要求同源與自訂標頭，阻擋其他網站代送請求。
        var local = context.Connection.LocalPort;
        if (request.Host.Host is not ("127.0.0.1" or "localhost") || (local != 0 && request.Host.Port != local) || context.Connection.RemoteIpAddress is { } ip && !IPAddress.IsLoopback(ip))
            throw new AppException(403, "forbidden_host", "只能從本機使用。");
        var origin = request.Headers.Origin.ToString();
        if (origin != "" && origin != $"{request.Scheme}://{request.Host}") throw new AppException(403, "forbidden_origin", "不接受其他網站的請求。");
        if (!HttpMethods.IsGet(request.Method) && !HttpMethods.IsHead(request.Method) && (origin == "" || request.Headers["X-LuckyShot"] != "1"))
            throw new AppException(403, "forbidden_origin", "不接受其他網站的請求。");
        if (request.Path.StartsWithSegments("/api/admin") && !context.RequestServices.GetRequiredService<HostAuth>().IsValid(request.Cookies[HostAuth.Cookie]))
            throw new AppException(401, "sign_in", "請先輸入主持人 PIN。");
        await next();
    }
    catch (Exception e) when (!response.HasStarted)
    {
        var error = e switch
        {
            AppException a => a,
            BadHttpRequestException or JsonException or InvalidDataException => AppException.Invalid("請求格式不正確。"),
            _ => null,
        };
        if (error is null)
        {
            app.Logger.LogError(e, "未預期的錯誤");
            error = new AppException(500, "error", "發生未預期的錯誤，這次操作沒有完成。");
        }
        response.StatusCode = error.Status;
        await response.WriteAsJsonAsync(new { error = error.Code, message = error.Message });
    }
});
app.UseStaticFiles();
app.MapEndpoints();
app.MapFallback(() => Results.NotFound());

app.Services.GetRequiredService<GameService>();
if (!testing)
{
    var url = $"http://127.0.0.1:{port}/admin.html";
    app.Lifetime.ApplicationStarted.Register(() =>
    {
        try { File.WriteAllText(UrlFile(paths), url); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        Console.WriteLine($"神射摸彩王已啟動：{url}");
        if (!app.Services.GetRequiredService<HostAuth>().IsConfigured) Console.WriteLine("第一次使用：請在自動開啟的網頁設定主持人 PIN。");
        Console.WriteLine("不小心關掉網頁時，再執行一次程式就會重新開啟。");
        Console.WriteLine($"資料位置：{paths.Root}");
        Console.WriteLine("活動期間請勿關閉這個視窗。");
        if (!config.GetValue("NoBrowser", false)) OpenBrowser(url);
    });
}
app.Run();
return 0;

// 發布後以程式所在位置為準，避免從其他資料夾啟動時找不到網頁檔案。
static string ContentRoot() => Directory.Exists(Path.Combine(AppContext.BaseDirectory, "wwwroot")) ? AppContext.BaseDirectory : Directory.GetCurrentDirectory();

static string UrlFile(DataPaths paths) => Path.Combine(paths.Root, "running-url.txt");

static string? RunningUrl(DataPaths paths)
{
    try { return Uri.TryCreate(File.ReadAllText(UrlFile(paths)), UriKind.Absolute, out var u) && u is { Scheme: "http", Host: "127.0.0.1" } ? u.ToString() : null; }
    catch (IOException) { return null; }
}

static void OpenBrowser(string url)
{
    try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
    catch (Exception) { Console.WriteLine($"無法自動開啟瀏覽器，請手動輸入網址：{url}"); }
}

static bool IsFree(int port)
{
    try { using var l = new TcpListener(IPAddress.Loopback, port) { ExclusiveAddressUse = true }; l.Start(); return true; }
    catch (SocketException) { return false; }
}

public partial class Program;
