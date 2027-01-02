using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using RyanSports.LuckyShot.Core;

namespace RyanSports.LuckyShot.Web;

public sealed record ShotRequest(string SessionId, string CommandId, int ExpectedStateVersion, int LayoutVersion, double Direction, double Elevation, bool ByHost = false);
/// <summary>管理與場次命令的共同欄位；各動作只使用需要的欄位。</summary>
public sealed record CommandRequest(string SessionId, string CommandId, int ExpectedStateVersion, string? Kind = null, string? Reason = null, string? TargetId = null, string? OtherId = null,
    int? PrizeNo = null, string? Text = null, bool Flag = false, string[]? Order = null);

/// <summary>場次的唯一寫入者。所有規則檢查與寫入都在同一把鎖、同一個 SQLite 交易內完成。</summary>
public sealed class GameService
{
    private sealed record AppState(string Mode, string PracticeId, string FormalId);
    private sealed record PendingImport(string Kind, string SessionId, IReadOnlyList<ParticipantInput>? Participants, IReadOnlyList<PrizeInput>? Prizes, bool NeedsAck);
    private sealed record PendingRestore(BackupManifest Manifest, string Dir);

    private const string DefaultTitle = "青年早鳥・神射摸彩王";
    private readonly Lock _gate = new();
    private readonly DataPaths _paths;
    private readonly SettingsStore _settings;
    private readonly BackupService _backups;
    private readonly ILogger<GameService> _log;
    private readonly string _stateFile;
    private readonly Dictionary<string, PendingImport> _imports = [];
    private (string Token, PendingRestore Restore)? _restore;
    private AppState _app;
    private string? _fault;
    private string? _backupError;
    private BackupStatus? _lastBackup;

    /// <summary>僅供測試模擬提交前後中斷。</summary>
    internal Action<string>? TestHook { get; set; }

    /// <summary>沒投進的球在投影上落地前的截止時間（TickCount64）。這段期間不可換人；命中時由「揭曉中」狀態保護。</summary>
    internal long FlightEndsAt { get; set; }
    /// <summary>球落地後，投影還要彈跳並顯示「沒進」約 2.2 秒才回到瞄準；多留一點，忙碌的電腦也不會提早解除。</summary>
    private const int MissAnimationMs = 3000;
    private bool InFlight => Environment.TickCount64 < FlightEndsAt;

    public GameService(DataPaths paths, SettingsStore settings, BackupService backups, ILogger<GameService> log)
    {
        (_paths, _settings, _backups, _log) = (paths, settings, backups, log);
        _stateFile = Path.Combine(paths.Root, "app-state.json");
        foreach (var leftover in Directory.GetDirectories(paths.Temp)) try { Directory.Delete(leftover, true); } catch (IOException) { }
        var saved = DataPaths.Read<AppState>(_stateFile);
        if (saved is not null && File.Exists(paths.Db(saved.PracticeId)) && File.Exists(paths.Db(saved.FormalId))) _app = saved;
        else
        {
            // 指標檔遺失時沿用現有的正式場次，不默默改用空白場次。
            var formal = ListSessions().FirstOrDefault(s => s.Mode == "formal")?.Id ?? CreateFormal();
            _app = new AppState("practice", CreatePractice(), formal);
            SaveApp();
        }
        RenewOutdatedPractice();
        RefreshBackupState();
    }

    private string ActiveId => _app.Mode == "formal" ? _app.FormalId : _app.PracticeId;

    // ───────── 建立場次 ─────────

    private static SessionRow NewSession(string mode, string status) => new()
    {
        Id = SessionDb.NewId(), Title = DefaultTitle, Mode = mode, Status = status, StateVersion = 1, Config = new PhysicsConfig(), CreatedAt = SessionDb.Now(),
    };

    private string CreateFormal()
    {
        var s = NewSession("formal", Status.Draft);
        Directory.CreateDirectory(_paths.Assets(s.Id));
        SessionDb.Create(_paths.Db(s.Id), s);
        return s.Id;
    }

    private string CreatePractice()
    {
        var s = NewSession("practice", Status.Configured);
        Directory.CreateDirectory(_paths.Assets(s.Id));
        SessionDb.Create(_paths.Db(s.Id), s);
        using var db = SessionDb.Open(_paths.Db(s.Id));
        db.Begin();
        db.ReplaceParticipants(Enumerable.Range(1, 20).Select(i => new ParticipantRow(SessionDb.NewId(), $"T{i:000}", $"練習球友{i:00}", i, true)));
        db.ReplacePrizes(Enumerable.Range(1, 20).Select(i => new PrizeRow(SessionDb.NewId(), i, $"練習獎品 {i:00}", "", "")));
        s.StartedAt = SessionDb.Now();
        Recompute(db, s);
        db.Save(s);
        db.Commit();
        return s.Id;
    }

    private void SaveApp() => DataPaths.WriteAtomic(_stateFile, _app);

    /// <summary>練習場次固定使用目前程式的投籃設定；程式更新後設定不同，就換一份新的。</summary>
    private void RenewOutdatedPractice()
    {
        try
        {
            using var db = SessionDb.Open(_paths.Db(_app.PracticeId), true);
            if (db.Session().Config == new PhysicsConfig()) return;
        }
        catch (Exception e) when (e is SqliteException or IOException or UnauthorizedAccessException or AppException) { return; }
        var old = _app.PracticeId;
        _app = _app with { PracticeId = CreatePractice() };
        SaveApp();
        DeletePractice(old);
    }

    /// <summary>練習場次只有模擬資料，舊的可直接清掉。</summary>
    private void DeletePractice(string id)
    {
        try
        {
            Directory.Delete(_paths.SessionDir(id), true);
            if (Directory.Exists(_paths.BackupDir(id))) Directory.Delete(_paths.BackupDir(id), true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    // ───────── 讀取 ─────────

    private T Read<T>(Func<SessionDb, SessionRow, T> read, string? id = null)
    {
        lock (_gate)
        {
            try { using var db = SessionDb.Open(_paths.Db(id ?? ActiveId)); return read(db, db.Session()); }
            catch (Exception e) when (e is SqliteException or IOException or UnauthorizedAccessException) { throw Fault(e); }
        }
    }

    /// <summary>投影畫面使用的狀態。不可加入尚未開出的獎品內容。</summary>
    public object PublicState() => Read((db, s) =>
    {
        var participants = db.Participants();
        var awards = db.Awards().Where(a => a.VoidAt is null).ToList();
        var pending = awards.SingleOrDefault(a => a.Id == s.PendingRevealAwardId);
        var layout = db.Layout(s.CurrentLayoutId);
        var opened = awards.Where(a => a != pending).ToList();
        var openedPrizes = opened.Select(a => a.PrizeId).ToHashSet();
        var prizes = db.Prizes();
        var current = participants.SingleOrDefault(p => p.Id == s.CurrentParticipantId);
        var done = awards.Select(a => a.ParticipantId).ToHashSet();
        var next = participants.FirstOrDefault(p => p.Eligible && !done.Contains(p.Id) && p.Id != s.CurrentParticipantId);
        return new
        {
            session = new { s.Id, s.Title, s.Mode, s.Status, s.Paused, s.ReviewLocked, s.StateVersion },
            physics = s.Config,
            layout = layout is null ? null : new { layout.Id, layout.Version, layout.Slots },
            remaining = s.Started ? prizes.Where(p => !openedPrizes.Contains(p.Id)).Select(p => p.No).ToArray() : [],
            total = prizes.Count,
            participants = new { done = opened.Count, total = participants.Count(p => p.Eligible || done.Contains(p.Id)) },
            current = current is null ? null : new { current.Id, current.Name, misses = db.MissCount(current.Id) },
            next = next is null ? null : new { next.Name },
            pending = pending is null ? null : Reveal(db, pending, participants, prizes),
            results = s.Status == Status.Completed ? opened.Select(a => new
            {
                no = prizes.Single(p => p.Id == a.PrizeId).No,
                prize = prizes.Single(p => p.Id == a.PrizeId).Name, winner = participants.Single(p => p.Id == a.ParticipantId).Name,
            }).OrderBy(r => r.no).ToArray() : null,
            fault = _fault is null ? null : "儲存裝置發生問題，已停止投籃，請主持人處理。",
            settings = new { _settings.Current.Keys, _settings.Current.Renderer, _settings.Current.FineStep, _settings.Current.AimGuide, _settings.Current.Sound, _settings.Current.Volume, _settings.Current.Music },
        };
    });

    private static object Reveal(SessionDb db, AwardRow a, List<ParticipantRow> participants, List<PrizeRow> prizes)
    {
        var prize = prizes.Single(p => p.Id == a.PrizeId);
        var shot = db.Shot(a.ShotId);
        return new
        {
            awardId = a.Id, source = a.Source, prizeNo = prize.No, prizeName = prize.Name, winner = participants.Single(p => p.Id == a.ParticipantId).Name,
            imageUrl = prize.ImageFile == "" ? null : $"/api/session/reveal-image/{a.Id}",
            shot = shot is null ? null : new { shot.Id, shot.Direction, shot.Elevation, shot.Trajectory },
        };
    }

    public object Replay(string awardId) => Read((db, _) =>
    {
        var award = db.Awards().SingleOrDefault(a => a.Id == awardId && a.VoidAt is null) ?? throw AppException.Invalid("找不到這筆有效的得獎紀錄。");
        return new { reveal = Reveal(db, award, db.Participants(), db.Prizes()), layout = db.Layout(award.LayoutId) };
    });

    public string RevealImage(string awardId) => Read((db, s) =>
    {
        var award = db.Awards().SingleOrDefault(a => a.Id == awardId && a.VoidAt is null) ?? throw new AppException(404, "not_found", "找不到圖片。");
        return ImagePath(s.Id, db.Prizes().Single(p => p.Id == award.PrizeId).ImageFile);
    });

    public string PrizeImage(int no) => Read((db, s) => ImagePath(s.Id, db.Prizes().SingleOrDefault(p => p.No == no)?.ImageFile ?? ""));

    private string ImagePath(string sessionId, string file)
    {
        var path = Path.Combine(_paths.Assets(sessionId), file);
        return ImportValidator.IsSafeImageName(file) && File.Exists(path) ? path : throw new AppException(404, "not_found", "找不到圖片。");
    }

    public object AdminOverview() => Read((db, s) =>
    {
        var awards = db.Awards();
        var prizes = db.Prizes();
        var participants = db.Participants();
        var valid = awards.Where(a => a.VoidAt is null).ToList();
        return new
        {
            session = new { s.Id, s.Title, s.Mode, s.Status, s.Paused, s.ReviewLocked, s.StateVersion, s.Started, s.StartedAt, s.CompletedAt },
            participants = participants.Select(p => new { p.Id, p.Code, p.Name, p.DrawOrder, p.Eligible, done = valid.Any(a => a.ParticipantId == p.Id), isCurrent = p.Id == s.CurrentParticipantId, misses = db.MissCount(p.Id) }).ToArray(),
            prizeCount = prizes.Count,
            remaining = prizes.Where(p => valid.All(a => a.PrizeId != p.Id)).Select(p => p.No).ToArray(),
            awards = awards.Select(a => View(a, participants, prizes)).Reverse().ToArray(),
            pendingAwardId = s.PendingRevealAwardId,
            switchBlocked = SwitchProblem(s)?.Message,
            startProblems = s.Started ? [] : StartProblems(db, s),
            backup = new { last = _lastBackup, error = _backupError },
            fault = _fault,
            settings = _settings.Current,
            sessions = ListSessions(),
            unfinishedFormal = _app.Mode == "practice" && ListSessions().Any(x => x.Id == _app.FormalId && x.Started && x.Status != Status.Completed),
        };
    });

    private static AwardView View(AwardRow a, List<ParticipantRow> participants, List<PrizeRow> prizes)
    {
        var p = participants.Single(x => x.Id == a.ParticipantId);
        var z = prizes.Single(x => x.Id == a.PrizeId);
        return new(a.Id, a.Seq, p.Name, p.Code, z.No, z.Name, a.Source, a.CommittedAt, a.DeliveredAt, a.VoidAt, a.VoidReason);
    }

    public sealed record AwardView(string Id, int Seq, string Winner, string Code, int PrizeNo, string PrizeName, string Source, string CommittedAt, string? DeliveredAt, string? VoidAt, string? VoidReason);
    public sealed record SessionSummary(string Id, string Title, string Mode, string Status, bool Started, int StateVersion, string CreatedAt, bool IsActive);

    public object Prizes() => Read((db, s) => new
    {
        s.Title, s.StartedAt, locked = s.Started,
        items = db.Prizes().Select(p => new { p.Id, p.No, p.Name, p.ImageFile, p.Remark, imageReady = p.ImageFile != "" && File.Exists(Path.Combine(_paths.Assets(s.Id), p.ImageFile)) }).ToArray(),
    });

    public object Awards() => Read((db, s) => new { s.Title, s.Mode, items = db.Awards().Select(a => View(a, db.Participants(), db.Prizes())).ToArray() });
    public IReadOnlyList<object> Audit() => Read((db, _) => db.AuditEntries());

    public (string FileName, byte[] Content) ExportCsv() => Read((db, s) =>
    {
        var participants = db.Participants();
        var prizes = db.Prizes();
        var text = new StringBuilder("\uFEFF序號,姓名,獎項號碼,獎品,分配時間,交付狀態,來源\r\n");
        var n = 0;
        var awards = db.Awards().Where(a => a.VoidAt is null).ToList();
        foreach (var a in awards.Select(a => View(a, participants, prizes)))
            text.AppendJoin(',', new[] { (++n).ToString(), a.Winner, a.PrizeNo.ToString(), a.PrizeName, Local(a.CommittedAt), a.DeliveredAt is null ? "尚未交付" : "已交付 " + Local(a.DeliveredAt), SourceName(a.Source) }.Select(Csv.Cell)).Append("\r\n");
        foreach (var p in prizes.Where(p => awards.All(a => a.PrizeId != p.Id)))
            text.AppendJoin(',', new[] { "", "（未開出）", p.No.ToString(), p.Name, "", "", "" }.Select(Csv.Cell)).Append("\r\n");
        return ($"得獎紀錄-{(s.Mode == "practice" ? "練習-" : "")}{DateTime.UtcNow.AddHours(8):yyyyMMdd-HHmm}.csv", Encoding.UTF8.GetBytes(text.ToString()));
    });

    private static string SourceName(string s) => s switch { "Shot" => "投籃命中", "Manual" => "手動備援", _ => "人工更正" };
    private static string Local(string utc) => DateTime.Parse(utc, null, System.Globalization.DateTimeStyles.RoundtripKind).ToUniversalTime().AddHours(8).ToString("yyyy-MM-dd HH:mm:ss");

    private IReadOnlyList<SessionSummary> ListSessions()
    {
        var list = new List<SessionSummary>();
        foreach (var dir in Directory.GetDirectories(_paths.Sessions))
        {
            var id = Path.GetFileName(dir);
            if (!DataPaths.IsId(id) || !File.Exists(_paths.Db(id))) continue;
            try
            {
                using var db = SessionDb.Open(_paths.Db(id), true);
                var s = db.Session();
                list.Add(new(s.Id, s.Title, s.Mode, s.Status, s.Started, s.StateVersion, s.CreatedAt, _app is not null && s.Id == ActiveId));
            }
            catch (Exception e) when (e is SqliteException or AppException) { _log.LogWarning("場次 {Id} 無法讀取：{Error}", id, e.GetType().Name); }
        }
        return [.. list.OrderByDescending(s => s.CreatedAt)];
    }

    // ───────── 命令執行 ─────────

    /// <summary>執行一個可安全重試的命令。相同 CommandId 與內容會得到原本的回應。</summary>
    private string Execute(string sessionId, string commandId, int expectedVersion, string operation, object request, string @operator, string? reason, bool backup,
        Func<SessionDb, SessionRow, (object? Before, object After)> body)
    {
        RequireCommandId(commandId);
        lock (_gate)
        {
            if (_fault is not null) throw AppException.Storage(_fault);
            if (sessionId != ActiveId) throw AppException.Conflict("session_changed", "場次已切換，畫面將重新整理。");
            var hash = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new { operation, request }, SessionDb.Json)));
            string response;
            try
            {
                using var db = SessionDb.Open(_paths.Db(sessionId));
                db.Begin();
                if (db.Receipt(commandId) is { } receipt)
                    return receipt.Hash == hash ? receipt.Response : throw AppException.Conflict("command_reused", "同一個命令識別碼不能用於不同內容。");
                var session = db.Session();
                if (session.StateVersion != expectedVersion) throw AppException.Conflict("version_conflict", "狀態已更新，請以最新畫面為準。");
                session.StateVersion++;
                var (before, after) = body(db, session);
                db.Save(session);
                if (session.Started && ConsistencyProblem(db, session) is { } problem) throw AppException.Conflict("inconsistent", $"為保護得獎資料，已取消這次操作：{problem}。");
                response = JsonSerializer.Serialize(after, SessionDb.Json);
                db.AddReceipt(commandId, operation, hash, response);
                db.Audit(operation, commandId, @operator, before, operation == "shot" ? null : after, reason);
                TestHook?.Invoke("before-commit");
                db.Commit();
            }
            catch (Exception e) when (e is SqliteException or IOException or UnauthorizedAccessException) { throw Fault(e); }
            TestHook?.Invoke("after-commit");
            if (backup) TryBackup(operation);
            return response;
        }
    }

    private static void RequireCommandId(string? commandId)
    {
        if (commandId is not { Length: >= 8 and <= 64 }) throw AppException.Invalid("命令識別碼不正確。");
    }

    private AppException Fault(Exception e)
    {
        _log.LogError(e, "資料庫操作失敗，停止接受投籃");
        _fault = "資料庫無法讀寫，已停止投籃。請檢查磁碟空間與權限，再按「重新檢查儲存裝置」。最後一筆結果以得獎紀錄為準。";
        return AppException.Storage(_fault);
    }

    public void RecheckStorage()
    {
        lock (_gate)
        {
            try
            {
                using var db = SessionDb.Open(_paths.Db(ActiveId));
                if (db.IntegrityProblems() is [var first, ..]) throw AppException.Storage($"資料庫檢查未通過：{first}。請改用最後一份有效備份。");
                db.Begin();
                db.Audit("storage-recheck", null, "主持人", null, null, null);
                db.Commit();
            }
            catch (Exception e) when (e is SqliteException or IOException or UnauthorizedAccessException) { throw Fault(e); }
            _fault = null;
            RefreshBackupState();
        }
    }

    private void TryBackup(string reason)
    {
        try { _lastBackup = _backups.Create(ActiveId, reason); _backupError = null; }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or SqliteException or AppException)
        {
            _log.LogError(e, "備份失敗");
            _backupError = "自動備份失敗，請檢查磁碟空間。得獎結果已存入資料庫，備份成功或確認接受風險後才能進下一輪。";
        }
    }

    /// <summary>啟動或切換場次後，若已有開獎紀錄就補一份備份。</summary>
    private void RefreshBackupState()
    {
        (_lastBackup, _backupError) = (null, null);
        if (_app.Mode != "formal") return;
        try
        {
            using (var db = SessionDb.Open(_paths.Db(ActiveId))) if (!db.Session().Started) return;
        }
        catch (Exception e) when (e is SqliteException or IOException or UnauthorizedAccessException or AppException) { Fault(e); return; }
        TryBackup("startup");
    }

    // ───────── 遊戲規則 ─────────

    private static ParticipantRow? NextParticipant(SessionDb db)
    {
        var done = db.Awards().Where(a => a.VoidAt is null).Select(a => a.ParticipantId).ToHashSet();
        return db.Participants().FirstOrDefault(p => p.Eligible && !done.Contains(p.Id));
    }

    private static List<PrizeRow> AvailablePrizes(SessionDb db)
    {
        var taken = db.Awards().Where(a => a.VoidAt is null).Select(a => a.PrizeId).ToHashSet();
        return db.Prizes().Where(p => !taken.Contains(p.Id)).ToList();
    }

    private static bool Fits(LayoutRow? layout, IEnumerable<PrizeRow> available) =>
        layout is not null && layout.Slots.Select(s => s.PrizeNo).Order().SequenceEqual(available.Select(p => p.No).Order());

    /// <summary>現在不能更換投籃球友的原因；可以更換時為 null。</summary>
    private AppException? SwitchProblem(SessionRow s) =>
        s.Status == Status.Revealing ? AppException.Conflict("revealing", "請先確認目前揭曉的獎項，再更換球友。")
        : s.ReviewLocked ? AppException.Conflict("review_locked", "正在人工核對得獎紀錄，核對完成後才能更換球友。")
        : InFlight ? AppException.Conflict("in_flight", "球還在飛，請等這一球結束再更換球友。")
        : null;

    /// <summary>把球友排到所有等待者的最前面，其餘人的相對順序不變。</summary>
    private static ParticipantRow MoveToFront(SessionDb db, ParticipantRow target)
    {
        var done = db.Awards().Where(a => a.VoidAt is null).Select(a => a.ParticipantId).ToHashSet();
        var order = db.Participants().Where(p => p.Id != target.Id).ToList();
        var at = order.FindIndex(p => p.Eligible && !done.Contains(p.Id));
        order.Insert(at < 0 ? order.Count : at, target);
        for (var i = 0; i < order.Count; i++) if (order[i].DrawOrder != i + 1) db.Save(order[i] with { DrawOrder = i + 1 });
        return target with { DrawOrder = order.IndexOf(target) + 1 };
    }

    /// <summary>由有效得獎紀錄推導目前球友、布局與完成狀態。已有的布局仍適用時不會重新洗牌。</summary>
    private static void Recompute(SessionDb db, SessionRow s, string? preferredLayoutId = null)
    {
        (s.PendingRevealAwardId, s.NextLayoutId) = (null, null);
        var next = NextParticipant(db);
        s.CurrentParticipantId = next?.Id;
        if (next is null)
        {
            (s.Status, s.CurrentLayoutId) = (Status.Completed, null);
            s.CompletedAt ??= SessionDb.Now();
            return;
        }
        (s.Status, s.CompletedAt) = (Status.Aiming, null);
        var available = AvailablePrizes(db);
        foreach (var id in new[] { preferredLayoutId, s.CurrentLayoutId })
            if (Fits(db.Layout(id), available)) { s.CurrentLayoutId = id; return; }
        s.CurrentLayoutId = db.AddLayout(LayoutGenerator.Generate(s.Config, available.Select(p => p.No)), s.Config.Version).Id;
    }

    /// <summary>檢查場次的推導結果是否一致；每次提交前與還原備份時都會執行。</summary>
    internal static string? ConsistencyProblem(SessionDb db, SessionRow s)
    {
        if (!s.Started) return null;
        var participants = db.Participants();
        var awards = db.Awards().Where(a => a.VoidAt is null).ToList();
        if (participants.Count is 0 or > 20 || db.Prizes().Count != 20) return "人員或獎品數量不正確";
        if (awards.Select(a => a.ParticipantId).Distinct().Count() != awards.Count || awards.Select(a => a.PrizeId).Distinct().Count() != awards.Count) return "有重複的有效得獎紀錄";
        var available = AvailablePrizes(db);
        switch (s.Status)
        {
            case Status.Aiming:
                if (s.CurrentParticipantId != NextParticipant(db)?.Id || s.CurrentParticipantId is null) return "目前球友與得獎紀錄不一致";
                return Fits(db.Layout(s.CurrentLayoutId), available) ? null : "籃框與剩餘獎項不一致";
            case Status.Revealing:
                var pending = awards.SingleOrDefault(a => a.Id == s.PendingRevealAwardId);
                if (pending is null || pending.ParticipantId != s.CurrentParticipantId) return "揭曉中的紀錄不一致";
                return s.NextLayoutId is null || Fits(db.Layout(s.NextLayoutId), available) ? null : "下一輪籃框與剩餘獎項不一致";
            case Status.Completed:
                return NextParticipant(db) is null && s.PendingRevealAwardId is null ? null : "尚有球友未完成";
            default:
                return "場次狀態不正確";
        }
    }

    public string Shoot(ShotRequest r) => Execute(r.SessionId, r.CommandId, r.ExpectedStateVersion, "shot", r, r.ByHost ? "主持人代操作" : "球友", null, true, (db, s) =>
    {
        RequirePlayable(s);
        var layout = db.Layout(s.CurrentLayoutId)!;
        if (layout.Version != r.LayoutVersion) throw AppException.Conflict("version_conflict", "籃框布局已更新，請以最新畫面為準。");
        if (!s.Config.IsValidAim(r.Direction, r.Elevation)) throw AppException.Invalid("投籃角度超出範圍。");
        var result = ShotCalculator.Calculate(s.Config, layout.Slots, r.Direction, r.Elevation);
        var prize = result.HitPrizeNo is { } no ? db.Prizes().Single(p => p.No == no) : null;
        var shot = new ShotRow(SessionDb.NewId(), s.CurrentParticipantId!, layout.Id, r.Direction, r.Elevation, prize is null ? "Missed" : "Hit", prize?.Id, result.Trajectory);
        db.AddShot(shot, r.CommandId, s.Config);
        object? reveal = prize is null ? null : CommitAward(db, s, shot.Id, prize, "Shot");
        FlightEndsAt = prize is null ? Environment.TickCount64 + (long)(result.Trajectory[^1].T * 1000) + MissAnimationMs : 0;
        return (null, new
        {
            shotId = shot.Id, outcome = shot.Outcome, trajectory = shot.Trajectory, hitPrizeNo = result.HitPrizeNo,
            nearest = result.HitPrizeNo is null && result.NearestPrizeNo is not null ? new { prizeNo = result.NearestPrizeNo, distance = Math.Round(result.NearestDistance!.Value, 1) } : null,
            reveal, stateVersion = s.StateVersion,
        });
    });

    private static void RequirePlayable(SessionRow s)
    {
        if (s.Status != Status.Aiming) throw AppException.Conflict("not_aiming", "目前不能投籃。");
        if (s.Paused) throw AppException.Conflict("paused", "遊戲已暫停。");
        if (s.ReviewLocked) throw AppException.Conflict("review_locked", "正在人工核對得獎紀錄。");
    }

    private static object CommitAward(SessionDb db, SessionRow s, string? shotId, PrizeRow prize, string source)
    {
        var award = db.AddAward(shotId, s.CurrentParticipantId!, prize.Id, s.CurrentLayoutId, source);
        (s.PendingRevealAwardId, s.Status) = (award.Id, Status.Revealing);
        s.NextLayoutId = NextParticipant(db) is null ? null
            : db.AddLayout(LayoutGenerator.Generate(s.Config, AvailablePrizes(db).Select(p => p.No)), s.Config.Version).Id;
        return Reveal(db, award, db.Participants(), db.Prizes());
    }

    /// <summary>主持人確認獎品已交付（Flag 必須為 true），才進入下一輪。</summary>
    public string Advance(CommandRequest r) => Execute(r.SessionId, r.CommandId, r.ExpectedStateVersion, "advance", r, "主持人", r.Reason, true, (db, s) =>
    {
        if (s.Status != Status.Revealing) throw AppException.Conflict("not_revealing", "目前沒有等待確認的獎項。");
        if (!r.Flag) throw AppException.Conflict("not_delivered", "請先確認獎品已交付，才能進入下一位。");
        if (_backupError is not null)
        {
            if (string.IsNullOrWhiteSpace(r.Reason)) throw AppException.Conflict("backup_failed", _backupError);
            db.Audit("accept-backup-risk", r.CommandId, "主持人", null, null, r.Reason);
        }
        var award = s.PendingRevealAwardId!;
        db.Deliver(award);
        Recompute(db, s, s.NextLayoutId);
        return (null, new { awardId = award, delivered = true, status = s.Status, stateVersion = s.StateVersion });
    });

    public string ManualAward(CommandRequest r) => Execute(r.SessionId, r.CommandId, r.ExpectedStateVersion, "manual-award", r, "主持人", Reason(r), true, (db, s) =>
    {
        RequirePlayable(s);
        var prize = AvailablePrizes(db).SingleOrDefault(p => p.No == r.PrizeNo) ?? throw AppException.Invalid("這個號碼不存在或已經開出。");
        return (null, new { reveal = CommitAward(db, s, null, prize, "Manual"), stateVersion = s.StateVersion });
    });

    public string Pause(CommandRequest r) => Execute(r.SessionId, r.CommandId, r.ExpectedStateVersion, r.Flag ? "pause" : "resume", r, "主持人", r.Reason, false, (_, s) =>
    {
        if (!s.Started || s.Status == Status.Completed) throw AppException.Conflict("not_started", "目前沒有進行中的場次。");
        s.Paused = r.Flag;
        return (null, new { paused = s.Paused, stateVersion = s.StateVersion });
    });

    // ───────── 開始前設定 ─────────

    private static void RequireSetup(SessionRow s)
    {
        if (s.Mode != "formal") throw AppException.Conflict("practice", "練習場次使用固定的模擬資料，請先切換到正式場次。");
        if (s.Started) throw AppException.Conflict("locked", "正式場次已開始，人員、獎品與順序已鎖定。");
    }

    private static void RefreshSetupStatus(SessionDb db, SessionRow s) =>
        s.Status = db.Participants().Count > 0 && db.Prizes().Count == 20 ? Status.Configured : Status.Draft;

    public object PreviewImport(string kind, IReadOnlyList<ImportRow> rows, bool plainNames)
    {
        lock (_gate)
        {
            Read((_, s) => { RequireSetup(s); return 0; });
            var participants = kind == "participants" ? ImportValidator.Participants(rows, plainNames) : null;
            var prizes = kind == "prizes" ? ImportValidator.Prizes(rows) : null;
            if (participants is null && prizes is null) throw AppException.Invalid("匯入類型不正確。");
            var errors = participants?.Errors ?? prizes!.Errors;
            var warnings = participants?.Warnings ?? prizes!.Warnings;
            string? token = null;
            if (errors.Count == 0)
            {
                _imports.Clear();
                token = SessionDb.NewId();
                _imports[token] = new(kind, ActiveId, participants?.Items, prizes?.Items, warnings.Count > 0);
            }
            return new { token, errors, warnings, participants = participants?.Items, prizes = prizes?.Items };
        }
    }

    /// <summary>TargetId 為預覽代碼；Flag 表示主持人已確認警告。</summary>
    public string CommitImport(CommandRequest r) => Execute(r.SessionId, r.CommandId, r.ExpectedStateVersion, "import", r, "主持人", null, false, (db, s) =>
    {
        RequireSetup(s);
        if (r.TargetId is null || !_imports.TryGetValue(r.TargetId, out var import) || import.SessionId != s.Id) throw AppException.Conflict("import_expired", "預覽已失效，請重新匯入。");
        if (import.NeedsAck && !r.Flag) throw AppException.Conflict("needs_ack", "有同名人員，請先確認。");
        object before;
        if (import.Participants is { } people)
        {
            before = new { participants = db.Participants().Count };
            db.ReplaceParticipants(AssignOrder(people));
        }
        else
        {
            before = new { prizes = db.Prizes().Count };
            db.ReplacePrizes(import.Prizes!.Select(p => new PrizeRow(SessionDb.NewId(), p.No, p.Name, p.ImageFile, p.Remark)));
        }
        RefreshSetupStatus(db, s);
        return (before, new { kind = import.Kind, count = import.Participants?.Count ?? import.Prizes!.Count, stateVersion = s.StateVersion });
    });

    /// <summary>已指定的出場順序保留，其餘隨機填入空位。</summary>
    private static IEnumerable<ParticipantRow> AssignOrder(IReadOnlyList<ParticipantInput> people)
    {
        var free = Enumerable.Range(1, 20).Except(people.Where(p => p.DrawOrder is not null).Select(p => p.DrawOrder!.Value)).Take(people.Count(p => p.DrawOrder is null)).ToArray();
        LayoutGenerator.Shuffle(free, RandomNumberGenerator.GetInt32);
        var i = 0;
        return people.Select(p => new ParticipantRow(SessionDb.NewId(), p.Code, p.Name, p.DrawOrder ?? free[i++], true)).ToArray();
    }

    /// <summary>Kind：title、order、shuffle、attendance。</summary>
    public string Setup(CommandRequest r) => Execute(r.SessionId, r.CommandId, r.ExpectedStateVersion, "setup-" + r.Kind, r, "主持人", null, false, (db, s) =>
    {
        RequireSetup(s);
        var people = db.Participants();
        switch (r.Kind)
        {
            case "title":
                s.Title = Text(r.Text, "活動標題", 30);
                break;
            case "order":
                if (r.Order is null || !r.Order.Order().SequenceEqual(people.Select(p => p.Id).Order())) throw AppException.Invalid("出場順序資料不完整，請重新整理。");
                for (var i = 0; i < r.Order.Length; i++) db.Save(people.Single(p => p.Id == r.Order[i]) with { DrawOrder = i + 1 });
                break;
            case "shuffle":
                LayoutGenerator.Shuffle(people, RandomNumberGenerator.GetInt32);
                for (var i = 0; i < people.Count; i++) db.Save(people[i] with { DrawOrder = i + 1 });
                break;
            case "attendance":
                db.Save(Find(people, r.TargetId) with { Eligible = r.Flag });
                break;
            default: throw AppException.Invalid("不支援的設定動作。");
        }
        return (null, new { kind = r.Kind, stateVersion = s.StateVersion });
    });

    public object SetPrizeImage(CommandRequest r, byte[] content)
    {
        var extension = content switch
        {
            [0xFF, 0xD8, 0xFF, ..] => ".jpg",
            [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, ..] => ".png",
            [0x52, 0x49, 0x46, 0x46, _, _, _, _, 0x57, 0x45, 0x42, 0x50, ..] => ".webp",
            _ => throw AppException.Invalid("只接受 JPG、PNG 或 WebP 圖片。"),
        };
        if (r.PrizeNo is not (>= 1 and <= 20)) throw AppException.Invalid("獎項號碼不正確。");
        // 檔名不重複使用，交易失敗時不會影響原本的圖片。
        var name = $"prize-{r.PrizeNo:00}-{SessionDb.NewId()[..8]}{extension}";
        lock (_gate)
        {
            if (r.SessionId != ActiveId) throw AppException.Conflict("session_changed", "場次已切換，畫面將重新整理。");
            var path = Path.Combine(_paths.Assets(ActiveId), name);
            string? old = null;
            try { File.WriteAllBytes(path, content); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { throw Fault(e); }
            try
            {
                var response = Execute(r.SessionId, r.CommandId, r.ExpectedStateVersion, "prize-image", r, "主持人", r.Reason, false, (db, s) =>
                {
                    if (s.Mode != "formal") throw AppException.Conflict("practice", "練習場次不能設定照片。");
                    var prize = db.Prizes().SingleOrDefault(p => p.No == r.PrizeNo) ?? throw AppException.Invalid("請先匯入獎品。");
                    old = prize.ImageFile;
                    db.Save(prize with { ImageFile = name });
                    return (new { prize.ImageFile }, new { imageFile = name, stateVersion = s.StateVersion });
                });
                if (old is { Length: > 0 } && ImportValidator.IsSafeImageName(old)) File.Delete(Path.Combine(_paths.Assets(ActiveId), old));
                return JsonSerializer.Deserialize<JsonElement>(response);
            }
            catch (AppException) { File.Delete(path); throw; }
        }
    }

    private IReadOnlyList<string> StartProblems(SessionDb db, SessionRow s)
    {
        var problems = new List<string>();
        var people = db.Participants();
        var prizes = db.Prizes();
        if (people.Count == 0) problems.Add("尚未匯入人員。");
        else if (!people.Any(p => p.Eligible)) problems.Add("沒有出席的球友。");
        if (prizes.Count != 20) problems.Add($"需要 20 個獎品，目前有 {prizes.Count} 個。");
        if (people.Any(p => ImportValidator.IsPlaceholder(p.Name)) || prizes.Any(p => ImportValidator.IsPlaceholder(p.Name))) problems.Add("資料中仍有範本占位文字。");
        foreach (var p in prizes.Where(p => p.ImageFile != "" && !File.Exists(Path.Combine(_paths.Assets(s.Id), p.ImageFile)))) problems.Add($"{p.No} 號獎品的照片 {p.ImageFile} 尚未上傳。");
        return problems;
    }

    /// <summary>少於 20 人時，必須由主持人確認（Flag）並填寫原因。</summary>
    public string Start(CommandRequest r)
    {
        lock (_gate)
        {
            var response = Execute(r.SessionId, r.CommandId, r.ExpectedStateVersion, "start", r, "主持人", r.Reason, false, (db, s) =>
            {
                RequireSetup(s);
                if (StartProblems(db, s) is [var first, ..]) throw AppException.Conflict("not_ready", first);
                var count = db.Participants().Count(p => p.Eligible);
                if (count < 20 && (!r.Flag || string.IsNullOrWhiteSpace(r.Reason))) throw AppException.Conflict("short_roster", $"目前只有 {count} 位球友出席，請確認並填寫原因。");
                // 未開始的場次一律採用目前程式的投籃設定，開始後才鎖定。
                s.Config = new PhysicsConfig();
                s.StartedAt = SessionDb.Now();
                Recompute(db, s);
                // 記下開始當下的順序與出席狀態，重置場次時還原。
                var roster = db.Participants().Select(p => new RosterEntry(p.Id, p.DrawOrder, p.Eligible)).ToArray();
                return (new StartSnapshot(roster), new { participants = count, stateVersion = s.StateVersion });
            });
            TryBackup(BackupService.BaselineReason);
            return response;
        }
    }

    // ───────── 重置正式場次 ─────────

    private sealed record RosterEntry(string Id, int DrawOrder, bool Eligible);
    private sealed record StartSnapshot(RosterEntry[]? Roster);
    public sealed record ResetAward(int Seq, string Code, string Name, int PrizeNo, string PrizeName, string Source, string CommittedAt, string? DeliveredAt);
    /// <summary>重置當下留存的紀錄，寫在稽核紀錄的「變更前」。</summary>
    public sealed record ResetRecord(string Status, string? StartedAt, string? CompletedAt, string Backup, int ClearedShots, int Voided, ResetAward[] Awards);

    private const string ResetConfirm = "確認重置";

    private static void RequireResettable(SessionRow s, CommandRequest r)
    {
        if (s.Mode != "formal") throw AppException.Conflict("practice", "練習場次請使用「重置練習」。");
        if (!s.Started) throw AppException.Conflict("not_started", "場次還沒開始，不需要重置。");
        if (r.Text?.Trim() != ResetConfirm) throw AppException.Invalid($"請輸入「{ResetConfirm}」。");
        Reason(r);
    }

    /// <summary>
    /// 把已開始的正式場次清回「正式開始」之前，供試玩後使用。Text 必須是「確認重置」，Reason 必填。
    /// 重置前先備份（永久保留），當時的得獎名單另外寫進稽核紀錄。
    /// </summary>
    public string ResetFormal(CommandRequest r)
    {
        RequireCommandId(r.CommandId);
        lock (_gate)
        {
            if (_fault is not null) throw AppException.Storage(_fault);
            if (r.SessionId != ActiveId) throw AppException.Conflict("session_changed", "場次已切換，畫面將重新整理。");
            BackupStatus? archive = null;
            // 同一個命令重送時直接回放原本的回應，不再備份。
            var replay = Read((db, s) =>
            {
                if (db.Receipt(r.CommandId) is not null) return true;
                RequireResettable(s, r);
                return s.StateVersion == r.ExpectedStateVersion ? false : throw AppException.Conflict("version_conflict", "狀態已更新，請以最新畫面為準。");
            });
            if (!replay)
            {
                try { archive = _backups.Create(ActiveId, BackupService.ResetReason); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException or SqliteException or AppException)
                {
                    _log.LogError(e, "重置前的備份失敗");
                    throw AppException.Storage("重置前的備份失敗，沒有重置。請檢查磁碟空間後再試。");
                }
            }
            var response = Execute(r.SessionId, r.CommandId, r.ExpectedStateVersion, "reset", r, "主持人", Reason(r), false, (db, s) =>
            {
                RequireResettable(s, r);
                var (participants, prizes, awards, shots) = (db.Participants(), db.Prizes(), db.Awards(), db.ShotCount());
                var valid = awards.Where(a => a.VoidAt is null).Select(a => View(a, participants, prizes))
                    .Select(a => new ResetAward(a.Seq, a.Code, a.Winner, a.PrizeNo, a.PrizeName, a.Source, a.CommittedAt, a.DeliveredAt)).ToArray();
                var record = new ResetRecord(s.Status, s.StartedAt, s.CompletedAt, archive!.FileName, shots, awards.Count - valid.Length, valid);
                db.ClearPlay();
                var rosterRestored = RestoreRoster(db);
                (s.StartedAt, s.CompletedAt, s.Paused, s.ReviewLocked) = (null, null, false, false);
                (s.CurrentParticipantId, s.CurrentLayoutId, s.NextLayoutId, s.PendingRevealAwardId) = (null, null, null, null);
                RefreshSetupStatus(db, s);
                return (record, new { reset = true, clearedAwards = valid.Length, clearedShots = shots, backup = archive.FileName, rosterRestored, stateVersion = s.StateVersion });
            });
            if (archive is not null)
            {
                (_lastBackup, _backupError) = (archive, null);
                FlightEndsAt = 0;
            }
            return response;
        }
    }

    /// <summary>把出場順序與出席狀態還原到最近一次「正式開始」當下。沒有快照（舊版開始的場次）時維持現況並回傳 false。</summary>
    private static bool RestoreRoster(SessionDb db)
    {
        var json = db.AuditOf("start").FirstOrDefault().Before;
        var roster = json is null ? null : JsonSerializer.Deserialize<StartSnapshot>(json, SessionDb.Json)?.Roster;
        var people = db.Participants();
        if (roster is null || !roster.Select(x => x.Id).Order().SequenceEqual(people.Select(p => p.Id).Order())) return false;
        foreach (var p in people)
        {
            var was = roster.Single(x => x.Id == p.Id);
            if (was.DrawOrder != p.DrawOrder || was.Eligible != p.Eligible) db.Save(p with { DrawOrder = was.DrawOrder, Eligible = was.Eligible });
        }
        return true;
    }

    /// <summary>目前場次的重置紀錄，新的在前。</summary>
    public IReadOnlyList<object> Resets() => Read((db, _) => db.AuditOf("reset").Where(x => x.Before is not null).Select(x =>
    {
        var record = JsonSerializer.Deserialize<ResetRecord>(x.Before!, SessionDb.Json)!;
        return (object)new { at = x.At, reason = x.Reason, record.Status, record.ClearedShots, record.Voided, record.Backup, record.Awards };
    }).ToList());

    // ───────── 進行中調整與更正 ─────────

    public string Correct(CommandRequest r) => Execute(r.SessionId, r.CommandId, r.ExpectedStateVersion, "correct-" + r.Kind, r, "主持人", Reason(r), true, (db, s) =>
    {
        if (!s.Started) throw AppException.Conflict("not_started", "場次尚未開始，請直接修改匯入資料。");
        object before, after;
        switch (r.Kind)
        {
            case "rename":
            {
                var p = Find(db.Participants(), r.TargetId);
                var name = Text(r.Text, "姓名", 30);
                db.Save(p with { Name = name });
                (before, after) = (new { p.Code, p.Name }, new { p.Code, name });
                break;
            }
            case "prize-text": // 只允許備註；獎品名稱已鎖定
            {
                var p = db.Prizes().SingleOrDefault(x => x.No == r.PrizeNo) ?? throw AppException.Invalid("找不到獎項。");
                var changed = p with { Remark = Text(r.Text, "備註", 200, false) };
                db.Save(changed);
                (before, after) = (new { p.No, p.Remark }, new { changed.No, changed.Remark });
                break;
            }
            case "defer" or "absent" or "present":
            {
                if (SwitchProblem(s) is { } problem) throw problem;
                var people = db.Participants();
                var p = Find(people, r.TargetId);
                if (db.Awards().Any(a => a.VoidAt is null && a.ParticipantId == p.Id)) throw AppException.Conflict("done", "這位球友已完成摸彩。");
                if (r.Kind == "defer" && !p.Eligible) throw AppException.Conflict("absent", "這位球友目前缺席，請先恢復出席。");
                var changed = r.Kind == "absent" ? p with { Eligible = false } : p with { Eligible = true, DrawOrder = people.Max(x => x.DrawOrder) + 1 };
                db.Save(changed);
                Recompute(db, s, s.CurrentLayoutId);
                (before, after) = (new { p.Code, p.DrawOrder, p.Eligible }, new { changed.Code, changed.DrawOrder, changed.Eligible });
                break;
            }
            case "select": // 指定為目前投籃者；籃框布局不變
            {
                if (SwitchProblem(s) is { } problem) throw problem;
                var people = db.Participants();
                var p = Find(people, r.TargetId);
                if (db.Awards().Any(a => a.VoidAt is null && a.ParticipantId == p.Id)) throw AppException.Conflict("done", "這位球友已完成摸彩，不能再投籃。");
                if (!p.Eligible) throw AppException.Conflict("absent", "這位球友目前缺席，請先恢復出席。");
                if (p.Id == s.CurrentParticipantId) throw AppException.Conflict("already_current", "這位就是目前投籃的球友。");
                var previous = people.Single(x => x.Id == s.CurrentParticipantId);
                var moved = MoveToFront(db, p);
                Recompute(db, s, s.CurrentLayoutId);
                (before, after) = (new { current = previous.Code, p.Code, p.DrawOrder }, new { current = p.Code, p.Code, moved.DrawOrder });
                break;
            }
            case "deliver":
            {
                var a = FindAward(db, r.TargetId);
                db.Deliver(a.Id);
                (before, after) = (new { a.Id, a.DeliveredAt }, new { a.Id, delivered = true });
                break;
            }
            case "undo-latest":
            {
                if (s.ReviewLocked) throw AppException.Conflict("review_locked", "人工核對期間請使用核對區的功能。");
                var a = FindAward(db, r.TargetId);
                if (a.DeliveredAt is not null || a.Seq != db.Awards().Where(x => x.VoidAt is null).Max(x => x.Seq))
                    throw AppException.Conflict("needs_review", "這筆已交付或不是最近一筆，不能直接撤銷，請改用人工核對。");
                db.Void(a.Id, r.Reason!.Trim());
                // 恢復該球友與原本的籃框布局。
                var target = db.Participants().Single(p => p.Id == a.ParticipantId);
                if (NextParticipant(db)?.Id != target.Id) MoveToFront(db, target);
                Recompute(db, s, a.LayoutId);
                (before, after) = (new { a.Id, a.ParticipantId, a.PrizeId }, new { voided = true, restoredLayout = s.CurrentLayoutId == a.LayoutId });
                break;
            }
            case "review-open":
                if (s.Status == Status.Revealing) throw AppException.Conflict("revealing", "請先確認目前揭曉的獎項，再開始人工核對。");
                (before, after) = (new { s.ReviewLocked }, new { reviewLocked = true });
                s.ReviewLocked = true;
                break;
            case "review-close":
                RequireReview(s);
                Recompute(db, s, s.CurrentLayoutId);
                (before, after) = (new { s.ReviewLocked }, new { reviewLocked = false });
                s.ReviewLocked = false;
                break;
            case "review-void":
            {
                RequireReview(s);
                var a = FindAward(db, r.TargetId);
                db.Void(a.Id, r.Reason!.Trim());
                Recompute(db, s, s.CurrentLayoutId);
                (before, after) = (new { a.Id, a.ParticipantId, a.PrizeId, a.DeliveredAt }, new { voided = true });
                break;
            }
            case "review-reassign":
            {
                RequireReview(s);
                var a = FindAward(db, r.TargetId);
                var prize = AvailablePrizes(db).SingleOrDefault(p => p.No == r.PrizeNo) ?? throw AppException.Invalid("只能改為尚未開出的號碼；若要對調，請使用對調功能。");
                db.Void(a.Id, r.Reason!.Trim());
                var fixedAward = db.AddAward(null, a.ParticipantId, prize.Id, null, "Correction", r.Flag ? SessionDb.Now() : null);
                Recompute(db, s, s.CurrentLayoutId);
                (before, after) = (new { a.Id, a.PrizeId }, new { fixedAward.Id, fixedAward.PrizeId });
                break;
            }
            case "review-swap":
            {
                RequireReview(s);
                var (a, b) = (FindAward(db, r.TargetId), FindAward(db, r.OtherId));
                if (a.Id == b.Id) throw AppException.Invalid("請選擇兩筆不同的紀錄。");
                db.Void(a.Id, r.Reason!.Trim());
                db.Void(b.Id, r.Reason!.Trim());
                var x = db.AddAward(null, a.ParticipantId, b.PrizeId, null, "Correction", r.Flag ? SessionDb.Now() : null);
                var y = db.AddAward(null, b.ParticipantId, a.PrizeId, null, "Correction", r.Flag ? SessionDb.Now() : null);
                (before, after) = (new[] { new { a.Id, a.PrizeId }, new { b.Id, b.PrizeId } }, new[] { new { x.Id, x.PrizeId }, new { y.Id, y.PrizeId } });
                break;
            }
            default: throw AppException.Invalid("不支援的更正動作。");
        }
        return (before, after);
    });

    private static void RequireReview(SessionRow s) { if (!s.ReviewLocked) throw AppException.Conflict("review_required", "請先開始人工核對。"); }
    private static string Reason(CommandRequest r) => Text(r.Reason, "原因", 200);

    private static string Text(string? value, string label, int max, bool required = true)
    {
        value = value?.Trim() ?? "";
        if (required && value == "") throw AppException.Invalid($"{label}必填。");
        if (value.Length > max || value.Any(char.IsControl)) throw AppException.Invalid($"{label}最多 {max} 個字，且不可含特殊控制字元。");
        return value;
    }

    private static ParticipantRow Find(List<ParticipantRow> people, string? id) => people.SingleOrDefault(p => p.Id == id) ?? throw AppException.Invalid("找不到這位球友。");
    private static AwardRow FindAward(SessionDb db, string? id) => db.Awards().SingleOrDefault(a => a.Id == id && a.VoidAt is null) ?? throw AppException.Invalid("找不到這筆有效的得獎紀錄。");

    // ───────── 場次切換 ─────────

    public void SwitchMode(string mode)
    {
        if (mode is not ("practice" or "formal")) throw AppException.Invalid("模式不正確。");
        lock (_gate) Activate(_app with { Mode = mode });
    }

    public void OpenFormal(string id)
    {
        lock (_gate)
        {
            if (ListSessions().All(s => s.Id != id || s.Mode != "formal")) throw AppException.Invalid("找不到這個正式場次。");
            Activate(new AppState("formal", _app.PracticeId, id));
        }
    }

    public void ResetPractice()
    {
        lock (_gate)
        {
            var old = _app.PracticeId;
            Activate(_app with { PracticeId = CreatePractice() });
            DeletePractice(old);
        }
    }

    /// <summary>建立新的正式場次。原場次先備份並完整保留。</summary>
    public void NewFormal(bool copySetup)
    {
        lock (_gate)
        {
            var old = _app.FormalId;
            List<ParticipantRow> people;
            List<PrizeRow> prizes;
            string title;
            try
            {
                _backups.Create(old, "before-new-session");
                using var source = SessionDb.Open(_paths.Db(old), true);
                (people, prizes, title) = (source.Participants(), source.Prizes(), source.Session().Title);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or SqliteException) { throw AppException.Storage("原場次備份失敗，沒有建立新場次。請檢查磁碟空間。"); }
            var id = CreateFormal();
            if (copySetup)
            {
                foreach (var image in Directory.GetFiles(_paths.Assets(old))) File.Copy(image, Path.Combine(_paths.Assets(id), Path.GetFileName(image)));
                using var db = SessionDb.Open(_paths.Db(id));
                db.Begin();
                var s = db.Session();
                db.ReplaceParticipants(people.Select((p, i) => p with { Id = SessionDb.NewId(), DrawOrder = i + 1 }));
                db.ReplacePrizes(prizes.Select(p => p with { Id = SessionDb.NewId() }));
                s.Title = title;
                RefreshSetupStatus(db, s);
                db.Save(s);
                db.Commit();
            }
            Activate(new AppState("formal", _app.PracticeId, id));
        }
    }

    private void Activate(AppState next)
    {
        _app = next;
        _fault = null;
        FlightEndsAt = 0;
        SaveApp();
        RefreshBackupState();
    }

    // ───────── 備份與還原 ─────────

    public object BackupNow()
    {
        lock (_gate)
        {
            TryBackup("manual");
            return _backupError is null ? _lastBackup! : throw AppException.Storage(_backupError);
        }
    }

    public IReadOnlyList<BackupFile> ListBackups() { lock (_gate) return _backups.List(ActiveId); }
    public string BackupPath(string name) { lock (_gate) return _backups.PathOf(ActiveId, name); }

    public object PreviewRestore(byte[] content)
    {
        lock (_gate)
        {
            DropRestore();
            var (manifest, dir) = _backups.Extract(content);
            var token = SessionDb.NewId();
            _restore = (token, new(manifest, dir));
            object? current = null;
            var warnings = new List<string>();
            if (File.Exists(_paths.Db(manifest.SessionId)))
            {
                using var db = SessionDb.Open(_paths.Db(manifest.SessionId), true);
                var s = db.Session();
                var count = db.Awards().Count(a => a.VoidAt is null);
                current = new { s.Title, s.Status, s.StateVersion, validAwards = count };
                if (s.StateVersion > manifest.StateVersion) warnings.Add($"備份比目前資料舊：會從 {count} 筆得獎回到 {manifest.ValidAwards} 筆。");
            }
            else warnings.Add("這台電腦沒有這個場次，還原後會新增並切換過去。");
            if (manifest.SessionId != _app.FormalId) warnings.Add("備份的場次與目前的正式場次不同。目前的正式場次會保留，不會被覆寫。");
            return new { token, backup = new { manifest.SessionId, manifest.Title, manifest.Status, manifest.StateVersion, manifest.ValidAwards, manifest.CreatedAt }, current, warnings };
        }
    }

    /// <summary>先備份目前狀態，再以改名方式替換；失敗會換回原本的檔案。</summary>
    public void CommitRestore(string token, string confirm)
    {
        lock (_gate)
        {
            if (_restore is not { } pending || pending.Token != token) throw AppException.Conflict("restore_expired", "預覽已失效，請重新選擇備份檔。");
            if (confirm != "確認還原") throw AppException.Invalid("請輸入「確認還原」。");
            var (manifest, dir) = pending.Restore;
            var id = manifest.SessionId;
            var target = _paths.SessionDir(id);
            var version = manifest.StateVersion;
            string? aside = null;
            try
            {
                if (File.Exists(_paths.Db(id)))
                {
                    using (var db = SessionDb.Open(_paths.Db(id))) version = Math.Max(version, db.Session().StateVersion);
                    _backups.Create(id, "before-restore");
                    aside = Path.Combine(_paths.Temp, "replaced-" + id);
                }
                using (var db = SessionDb.Open(Path.Combine(dir, "session.db")))
                {
                    db.Begin();
                    var s = db.Session();
                    s.StateVersion = version + 1; // 避免舊畫面的命令誤用到還原後的狀態
                    db.Save(s);
                    db.Audit("restore", null, "主持人", null, new { from = manifest.StateVersion, manifest.ValidAwards, manifest.CreatedAt }, null);
                    db.Commit();
                }
                if (aside is not null) Directory.Move(target, aside);
                try { Directory.Move(dir, target); }
                catch when (aside is not null) { Directory.Move(aside, target); throw; }
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or SqliteException)
            {
                _log.LogError(e, "還原失敗");
                throw AppException.Storage("還原失敗，原本的資料沒有更動。");
            }
            _restore = null;
            if (aside is not null) try { Directory.Delete(aside, true); } catch (IOException) { }
            Activate(new AppState("formal", _app.PracticeId, id));
        }
    }

    private void DropRestore()
    {
        if (_restore is { } r) try { Directory.Delete(r.Restore.Dir, true); } catch (IOException) { }
        _restore = null;
    }
}
