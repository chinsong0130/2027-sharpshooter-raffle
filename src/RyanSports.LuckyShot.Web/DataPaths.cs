using System.Text.Json;

namespace RyanSports.LuckyShot.Web;

/// <summary>持久資料目錄。預設為程式旁的 data，不接受暫存資料夾。</summary>
public sealed class DataPaths
{
    public string Root { get; }
    public string Sessions => Path.Combine(Root, "sessions");
    public string Backups => Path.Combine(Root, "backups");
    public string Temp => Path.Combine(Root, "work");

    /// <summary>發布版的程式檔放在 app 子資料夾，資料固定放在外層、啟動檔旁邊；開發時放在執行檔旁。</summary>
    public static string DefaultRoot(string baseDirectory)
    {
        var dir = new DirectoryInfo(Path.TrimEndingDirectorySeparator(Path.GetFullPath(baseDirectory)));
        return Path.Combine(dir.Name.Equals("app", StringComparison.OrdinalIgnoreCase) && dir.Parent is { } parent ? parent.FullName : dir.FullName, "data");
    }

    public DataPaths(string root, bool allowTemp = false)
    {
        Root = Path.GetFullPath(root);
        if (!allowTemp && Root.StartsWith(Path.GetFullPath(Path.GetTempPath()), StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("程式目前在暫存資料夾內執行，資料可能被系統刪除。請先把 ZIP 完整解壓到桌面或 D 槽等固定位置再啟動。");
        foreach (var d in new[] { Root, Sessions, Backups, Temp }) Directory.CreateDirectory(d);
    }

    public string SessionDir(string id) => Path.Combine(Sessions, Safe(id));
    public string Db(string id) => Path.Combine(SessionDir(id), "session.db");
    public string Assets(string id) => Path.Combine(SessionDir(id), "assets");
    public string BackupDir(string id) => Path.Combine(Backups, Safe(id));

    public static bool IsId(string? id) => id is { Length: 32 } && id.All(char.IsAsciiHexDigitLower);
    private static string Safe(string id) => IsId(id) ? id : throw AppException.Invalid("場次代碼格式不正確。");

    /// <summary>先寫暫存檔再替換，斷電時不會留下半份檔案。</summary>
    public static void WriteAtomic<T>(string path, T value)
    {
        var temp = path + ".new";
        using (var stream = new FileStream(temp, FileMode.Create, FileAccess.Write))
        {
            JsonSerializer.Serialize(stream, value, SessionDb.Json);
            stream.Flush(true);
        }
        File.Move(temp, path, true);
    }

    public static T? Read<T>(string path) where T : class
    {
        if (!File.Exists(path)) return null;
        using var stream = File.OpenRead(path);
        return JsonSerializer.Deserialize<T>(stream, SessionDb.Json);
    }
}
