namespace RyanSports.LuckyShot.Web;

public sealed record KeyMap
{
    public string[] Direction { get; init; } = ["PageUp"];
    public string[] Elevation { get; init; } = ["PageDown"];
    public string[] Shoot { get; init; } = ["Space"];
    public string[] Admin { get; init; } = ["KeyH"];
}

/// <summary>電腦層級的偏好，不屬於場次資料，也不影響得獎結果。</summary>
public sealed record AppSettings
{
    public KeyMap Keys { get; init; } = new();
    public string Renderer { get; init; } = "3d";
    public bool FineStep { get; init; }
    public string AimGuide { get; init; } = "full";
    public bool Sound { get; init; } = true;
    public double Volume { get; init; } = 0.6;
    /// <summary>瞄準時的背景節奏。</summary>
    public bool Music { get; init; } = true;
    public string ExternalBackupDir { get; init; } = "";
}

public sealed class SettingsStore(DataPaths paths)
{
    // 保留給系統或另有固定用途的按鍵，不可綁定。
    private static readonly string[] Reserved = ["Escape", "F5", "F11", "F12", "Tab", "Enter", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Unidentified", ""];
    private readonly string _file = Path.Combine(paths.Root, "settings.json");
    private AppSettings? _current;

    public AppSettings Current => _current ??= DataPaths.Read<AppSettings>(_file) ?? new AppSettings();

    public void Save(AppSettings s)
    {
        var all = s.Keys.Direction.Concat(s.Keys.Elevation).Concat(s.Keys.Shoot).Concat(s.Keys.Admin).ToArray();
        if (new[] { s.Keys.Direction, s.Keys.Elevation, s.Keys.Shoot, s.Keys.Admin }.Any(k => k.Length is 0 or > 4)) throw AppException.Invalid("每個動作要有 1 到 4 個按鍵。");
        if (all.Distinct().Count() != all.Length) throw AppException.Invalid("同一個按鍵不能指定給兩個動作。");
        if (all.FirstOrDefault(k => Reserved.Contains(k) || k.Length > 40) is { } bad) throw AppException.Invalid($"按鍵「{bad}」無法使用，請改用其他按鍵、空白鍵或滑鼠。");
        if (s.Renderer is not ("3d" or "2d") || s.AimGuide is not ("full" or "partial") || s.Volume is not (>= 0 and <= 1)) throw AppException.Invalid("設定值不正確。");
        if (s.ExternalBackupDir != "" && !(Path.IsPathFullyQualified(s.ExternalBackupDir) && Directory.Exists(s.ExternalBackupDir)))
            throw AppException.Invalid("找不到獨立備份資料夾，請確認 USB 已插上，並輸入完整路徑。");
        DataPaths.WriteAtomic(_file, s);
        _current = s;
    }
}
