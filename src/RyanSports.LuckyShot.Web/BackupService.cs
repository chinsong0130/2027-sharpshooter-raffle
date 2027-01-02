using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.Json;
using RyanSports.LuckyShot.Core;

namespace RyanSports.LuckyShot.Web;

public sealed record BackupManifest(string App, int SchemaVersion, string SessionId, string Title, string Mode, string Status, int StateVersion, int ValidAwards, string CreatedAt, string Reason, Dictionary<string, string> Files);
public sealed record BackupStatus(int StateVersion, string CreatedAt, string FileName, string? ExternalError);
public sealed record BackupFile(string FileName, long Size, string ModifiedAt);

/// <summary>建立、列出與驗證 ZIP 備份。呼叫端（GameService）負責鎖定。</summary>
public sealed class BackupService(DataPaths paths, SettingsStore settings)
{
    public const string BaselineReason = "baseline", ResetReason = "before-reset";
    private const int KeepRecent = 30;
    private const long MaxTotal = 200_000_000;

    public BackupStatus Create(string sessionId, string reason)
    {
        var work = Path.Combine(paths.Temp, SessionDb.NewId());
        Directory.CreateDirectory(work);
        try
        {
            var snapshot = Path.Combine(work, "session.db");
            SessionRow session;
            int awards;
            using (var db = SessionDb.Open(paths.Db(sessionId)))
            {
                db.SnapshotTo(snapshot);
                session = db.Session();
                awards = db.Awards().Count(a => a.VoidAt is null);
            }

            var files = new Dictionary<string, string> { ["session.db"] = snapshot };
            if (Directory.Exists(paths.Assets(sessionId)))
                foreach (var image in Directory.GetFiles(paths.Assets(sessionId))) files["assets/" + Path.GetFileName(image)] = image;
            var manifest = new BackupManifest("RyanSports.LuckyShot", SessionDb.SchemaVersion, session.Id, session.Title, session.Mode, session.Status, session.StateVersion, awards,
                SessionDb.Now(), reason, files.ToDictionary(f => f.Key, f => Hash(File.ReadAllBytes(f.Value))));

            var name = $"luckyshot-{session.Id[..8]}-v{session.StateVersion:00000}-{DateTime.UtcNow.AddHours(8):yyyyMMdd-HHmmss-fff}-{reason}.zip";
            var built = Path.Combine(work, name);
            using (var stream = new FileStream(built, FileMode.CreateNew))
            {
                using (var zip = new ZipArchive(stream, ZipArchiveMode.Create, true))
                {
                    foreach (var (entry, path) in files) zip.CreateEntryFromFile(path, entry, CompressionLevel.Fastest);
                    using var m = zip.CreateEntry("manifest.json").Open();
                    JsonSerializer.Serialize(m, manifest, SessionDb.Json);
                }
                stream.Flush(true);
            }

            var dir = paths.BackupDir(sessionId);
            Directory.CreateDirectory(dir);
            var final = Path.Combine(dir, name);
            File.Move(built, final);
            foreach (var old in new DirectoryInfo(dir).GetFiles("*.zip").Where(f => !Permanent(f.Name)).OrderByDescending(f => f.Name[(f.Name.IndexOf("-v", StringComparison.Ordinal) + 7)..]).Skip(KeepRecent))
                old.Delete();

            string? externalError = null;
            if (session.Mode == "formal" && settings.Current.ExternalBackupDir is { Length: > 0 } external)
            {
                try { File.Copy(final, Path.Combine(external, name), true); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException) { externalError = "獨立備份失敗，請檢查 USB：" + e.Message; }
            }
            return new BackupStatus(session.StateVersion, manifest.CreatedAt, name, externalError);
        }
        finally { try { Directory.Delete(work, true); } catch (IOException) { } }
    }

    /// <summary>開場備份與重置前的備份不參與輪替，永久保留。</summary>
    private static bool Permanent(string fileName) => fileName.EndsWith($"-{BaselineReason}.zip") || fileName.EndsWith($"-{ResetReason}.zip");

    public IReadOnlyList<BackupFile> List(string sessionId)
    {
        var dir = new DirectoryInfo(paths.BackupDir(sessionId));
        return !dir.Exists ? [] : dir.GetFiles("*.zip").OrderByDescending(f => f.LastWriteTimeUtc).Select(f => new BackupFile(f.Name, f.Length, f.LastWriteTimeUtc.ToString("O"))).ToArray();
    }

    public string PathOf(string sessionId, string fileName)
    {
        var path = Path.Combine(paths.BackupDir(sessionId), Path.GetFileName(fileName));
        return Path.GetFileName(fileName) == fileName && fileName.EndsWith(".zip") && File.Exists(path) ? path : throw AppException.Invalid("找不到備份檔。");
    }

    /// <summary>解開並完整驗證備份，不會更動任何正式資料。回傳已驗證內容所在的工作目錄。</summary>
    public (BackupManifest Manifest, string Dir) Extract(byte[] content)
    {
        var dir = Path.Combine(paths.Temp, SessionDb.NewId());
        Directory.CreateDirectory(Path.Combine(dir, "assets"));
        try
        {
            using var zip = new ZipArchive(new MemoryStream(content), ZipArchiveMode.Read);
            var manifestEntry = zip.GetEntry("manifest.json") ?? throw Bad("缺少 manifest.json");
            if (zip.Entries.Count > 60 || zip.Entries.Sum(e => e.Length) > MaxTotal || manifestEntry.Length > 100_000) throw Bad("內容大小異常");
            BackupManifest manifest;
            using (var s = manifestEntry.Open()) manifest = JsonSerializer.Deserialize<BackupManifest>(s, SessionDb.Json) ?? throw Bad("manifest 無法讀取");
            if (manifest.App != "RyanSports.LuckyShot" || !DataPaths.IsId(manifest.SessionId) || manifest.Files is null) throw Bad("不是本程式的備份");
            if (manifest.SchemaVersion != SessionDb.SchemaVersion) throw Bad($"備份版本 {manifest.SchemaVersion} 與程式版本 {SessionDb.SchemaVersion} 不相容");
            var names = zip.Entries.Where(e => e != manifestEntry).Select(e => e.FullName).ToArray();
            if (!manifest.Files.ContainsKey("session.db") || !names.Order().SequenceEqual(manifest.Files.Keys.Order())) throw Bad("檔案清單與 manifest 不符");
            foreach (var name in names)
            {
                if (name != "session.db" && !(name.StartsWith("assets/") && ImportValidator.IsSafeImageName(name["assets/".Length..]))) throw Bad("含有不允許的檔案");
                using var buffer = new MemoryStream();
                using (var s = zip.GetEntry(name)!.Open()) s.CopyTo(buffer);
                if (Hash(buffer.ToArray()) != manifest.Files[name]) throw Bad($"{name} 的校驗值不符");
                File.WriteAllBytes(Path.Combine(dir, name), buffer.ToArray());
            }

            using var db = SessionDb.Open(Path.Combine(dir, "session.db"), true);
            var problems = db.IntegrityProblems();
            if (problems.Count > 0) throw Bad(string.Join("、", problems));
            var session = db.Session();
            if (session.Id != manifest.SessionId || session.Mode != manifest.Mode || session.StateVersion != manifest.StateVersion || db.Awards().Count(a => a.VoidAt is null) != manifest.ValidAwards) throw Bad("資料庫與 manifest 不符");
            if (session.Mode != "formal") throw Bad("練習場次的備份不能還原");
            if (GameService.ConsistencyProblem(db, session) is { } problem) throw Bad(problem);
            return (manifest, dir);
        }
        catch (Exception e)
        {
            try { Directory.Delete(dir, true); } catch (IOException) { }
            if (e is AppException) throw;
            throw Bad("檔案損毀或格式不正確");
        }

        static AppException Bad(string why) => AppException.Invalid($"備份驗證失敗：{why}。目前的資料沒有更動。");
    }

    private static string Hash(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
}
