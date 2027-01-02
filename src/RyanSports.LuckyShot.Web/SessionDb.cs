using System.Globalization;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using RyanSports.LuckyShot.Core;

namespace RyanSports.LuckyShot.Web;

public static class Status
{
    public const string Draft = "Draft", Configured = "Configured", Aiming = "Aiming", Revealing = "Revealing", Completed = "Completed";
}

public sealed class SessionRow
{
    public required string Id { get; init; }
    public required string Title { get; set; }
    public required string Mode { get; init; }
    public required string Status { get; set; }
    public int StateVersion { get; set; }
    public bool Paused { get; set; }
    public bool ReviewLocked { get; set; }
    public string? CurrentParticipantId { get; set; }
    public string? CurrentLayoutId { get; set; }
    public string? NextLayoutId { get; set; }
    public string? PendingRevealAwardId { get; set; }
    public required PhysicsConfig Config { get; set; }
    public required string CreatedAt { get; init; }
    public string? StartedAt { get; set; }
    public string? CompletedAt { get; set; }
    public bool Started => StartedAt is not null;
}

public sealed record ParticipantRow(string Id, string Code, string Name, int DrawOrder, bool Eligible);
public sealed record PrizeRow(string Id, int No, string Name, string ImageFile, string Remark);
public sealed record LayoutRow(string Id, int Version, IReadOnlyList<LayoutSlot> Slots);
public sealed record ShotRow(string Id, string ParticipantId, string LayoutId, double Direction, double Elevation, string Outcome, string? HitPrizeId, IReadOnlyList<TrajectoryPoint> Trajectory);
public sealed record AwardRow(string Id, int Seq, string? ShotId, string ParticipantId, string PrizeId, string? LayoutId, string Source,
    string CommittedAt, string? DeliveredAt, string? VoidAt, string? VoidReason);

/// <summary>單一場次的資料庫連線。每個場次使用獨立的檔案，練習與正式資料不會互相影響。</summary>
public sealed class SessionDb : IDisposable
{
    public const int SchemaVersion = 1;
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    // 還原時會逐字比對這份定義。Prize.ThemeTitle 已停用，保留欄位讓舊場次與舊備份能繼續使用。
    private const string Schema = """
        CREATE TABLE EventSession (Id TEXT PRIMARY KEY, Title TEXT NOT NULL, Mode TEXT NOT NULL CHECK (Mode IN ('practice','formal')), Status TEXT NOT NULL, StateVersion INTEGER NOT NULL, Paused INTEGER NOT NULL, ReviewLocked INTEGER NOT NULL, CurrentParticipantId TEXT, CurrentLayoutId TEXT, NextLayoutId TEXT, PendingRevealAwardId TEXT, ConfigSnapshot TEXT NOT NULL, CreatedAt TEXT NOT NULL, StartedAt TEXT, CompletedAt TEXT);
        CREATE TABLE Participant (Id TEXT PRIMARY KEY, SessionId TEXT NOT NULL REFERENCES EventSession(Id), ParticipantCode TEXT NOT NULL COLLATE NOCASE, DisplayName TEXT NOT NULL, DrawOrder INTEGER NOT NULL, EligibilityStatus TEXT NOT NULL CHECK (EligibilityStatus IN ('Eligible','Absent')));
        CREATE UNIQUE INDEX UX_Participant_Code ON Participant(SessionId, ParticipantCode);
        CREATE TABLE Prize (Id TEXT PRIMARY KEY, SessionId TEXT NOT NULL REFERENCES EventSession(Id), PrizeNo INTEGER NOT NULL CHECK (PrizeNo BETWEEN 1 AND 20), ThemeTitle TEXT NOT NULL, PrizeName TEXT NOT NULL, ImageFile TEXT NOT NULL, Remark TEXT NOT NULL);
        CREATE UNIQUE INDEX UX_Prize_No ON Prize(SessionId, PrizeNo);
        CREATE TABLE Layout (Id TEXT PRIMARY KEY, SessionId TEXT NOT NULL REFERENCES EventSession(Id), LayoutVersion INTEGER NOT NULL, SlotsJson TEXT NOT NULL, PhysicsConfigVersion TEXT NOT NULL, CreatedAt TEXT NOT NULL);
        CREATE UNIQUE INDEX UX_Layout_Version ON Layout(SessionId, LayoutVersion);
        CREATE TABLE Shot (Id TEXT PRIMARY KEY, SessionId TEXT NOT NULL REFERENCES EventSession(Id), CommandId TEXT NOT NULL, ParticipantId TEXT NOT NULL REFERENCES Participant(Id), LayoutId TEXT NOT NULL REFERENCES Layout(Id), Direction REAL NOT NULL, Elevation REAL NOT NULL, InitialSpeed REAL NOT NULL, PhysicsVersion TEXT NOT NULL, Outcome TEXT NOT NULL CHECK (Outcome IN ('Hit','Missed')), HitPrizeId TEXT REFERENCES Prize(Id), TrajectoryJson TEXT NOT NULL, CreatedAt TEXT NOT NULL);
        CREATE UNIQUE INDEX UX_Shot_Command ON Shot(SessionId, CommandId);
        CREATE TABLE Award (Id TEXT PRIMARY KEY, SessionId TEXT NOT NULL REFERENCES EventSession(Id), Seq INTEGER NOT NULL, ShotId TEXT REFERENCES Shot(Id), ParticipantId TEXT NOT NULL REFERENCES Participant(Id), PrizeId TEXT NOT NULL REFERENCES Prize(Id), LayoutId TEXT REFERENCES Layout(Id), AwardSource TEXT NOT NULL CHECK (AwardSource IN ('Shot','Manual','Correction')), CommittedAt TEXT NOT NULL, DeliveredAt TEXT, VoidAt TEXT, VoidReason TEXT);
        CREATE UNIQUE INDEX UX_Award_Seq ON Award(SessionId, Seq);
        CREATE UNIQUE INDEX UX_Award_Participant ON Award(SessionId, ParticipantId) WHERE VoidAt IS NULL;
        CREATE UNIQUE INDEX UX_Award_Prize ON Award(SessionId, PrizeId) WHERE VoidAt IS NULL;
        CREATE TABLE AuditLog (Id INTEGER PRIMARY KEY, SessionId TEXT NOT NULL REFERENCES EventSession(Id), Operation TEXT NOT NULL, CommandId TEXT, Operator TEXT NOT NULL, BeforeJson TEXT, AfterJson TEXT, Reason TEXT, CreatedAt TEXT NOT NULL);
        CREATE TABLE CommandReceipt (CommandId TEXT PRIMARY KEY, SessionId TEXT NOT NULL REFERENCES EventSession(Id), Operation TEXT NOT NULL, RequestHash TEXT NOT NULL, ResponseJson TEXT NOT NULL, CreatedAt TEXT NOT NULL);
        """;

    private readonly SqliteConnection _connection;
    private SqliteTransaction? _transaction;

    public string SessionId { get; private set; } = "";

    private SessionDb(string path, SqliteOpenMode mode)
    {
        _connection = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Mode = mode, Pooling = false, ForeignKeys = true, DefaultTimeout = 5 }.ToString());
        try
        {
            _connection.Open();
            if (mode != SqliteOpenMode.ReadOnly) Run("PRAGMA journal_mode=DELETE; PRAGMA synchronous=EXTRA;");
        }
        catch { _connection.Dispose(); throw; }
    }

    public static SessionDb Open(string path, bool readOnly = false)
    {
        var db = new SessionDb(path, readOnly ? SqliteOpenMode.ReadOnly : SqliteOpenMode.ReadWrite);
        try
        {
            if (Convert.ToInt32(db.Scalar("PRAGMA user_version")) is var v && v != SchemaVersion)
                throw AppException.Conflict("schema", $"資料庫版本 {v} 與程式版本 {SchemaVersion} 不相容。");
            db.SessionId = db.Scalar("SELECT Id FROM EventSession") as string ?? throw AppException.Conflict("schema", "資料庫內沒有場次。");
            return db;
        }
        catch { db.Dispose(); throw; }
    }

    public static void Create(string path, SessionRow session)
    {
        using var db = new SessionDb(path, SqliteOpenMode.ReadWriteCreate);
        db.SessionId = session.Id;
        db.Begin();
        db.Run(Schema);
        db.Run($"PRAGMA user_version={SchemaVersion}");
        db.Run("INSERT INTO EventSession (Id,Title,Mode,Status,StateVersion,Paused,ReviewLocked,ConfigSnapshot,CreatedAt) VALUES ($id,$t,$m,$s,1,0,0,$c,$at)",
            ("$id", session.Id), ("$t", session.Title), ("$m", session.Mode), ("$s", session.Status), ("$c", JsonSerializer.Serialize(session.Config, Json)), ("$at", session.CreatedAt));
        db.Commit();
    }

    public static string Now() => DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture);
    public static string NewId() => Guid.NewGuid().ToString("N");

    public void Begin() => _transaction = _connection.BeginTransaction(deferred: false);
    public void Commit() { _transaction!.Commit(); _transaction.Dispose(); _transaction = null; }

    /// <summary>以 SQLite 備份機制產生一致快照。</summary>
    public void SnapshotTo(string path)
    {
        using var target = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Pooling = false }.ToString());
        target.Open();
        _connection.BackupDatabase(target);
    }

    /// <summary>檢查檔案完整性，並確認結構與本程式建立的完全相同（含唯一索引、沒有外加的 trigger）。</summary>
    public IReadOnlyList<string> IntegrityProblems()
    {
        var problems = new List<string>();
        if (Scalar("PRAGMA integrity_check") as string != "ok") problems.Add("資料庫檔案損毀");
        if (Query("PRAGMA foreign_key_check", _ => 1).Count > 0) problems.Add("資料關聯不完整");
        var actual = Query("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL", r => r.GetString(0)).Order(StringComparer.Ordinal);
        var expected = Schema.ReplaceLineEndings("\n").Split(";\n", StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries).Select(s => s.TrimEnd(';')).Order(StringComparer.Ordinal);
        if (!actual.SequenceEqual(expected)) problems.Add("資料庫結構不符");
        if (Convert.ToInt32(Scalar("SELECT COUNT(*) FROM EventSession")) != 1) problems.Add("必須剛好有一個場次");
        return problems;
    }

    public SessionRow Session() => Query("SELECT * FROM EventSession", r => new SessionRow
    {
        Id = Str(r, "Id"), Title = Str(r, "Title"), Mode = Str(r, "Mode"), Status = Str(r, "Status"),
        StateVersion = Int(r, "StateVersion"), Paused = Int(r, "Paused") == 1, ReviewLocked = Int(r, "ReviewLocked") == 1,
        CurrentParticipantId = Opt(r, "CurrentParticipantId"), CurrentLayoutId = Opt(r, "CurrentLayoutId"), NextLayoutId = Opt(r, "NextLayoutId"),
        PendingRevealAwardId = Opt(r, "PendingRevealAwardId"), Config = JsonSerializer.Deserialize<PhysicsConfig>(Str(r, "ConfigSnapshot"), Json)!,
        CreatedAt = Str(r, "CreatedAt"), StartedAt = Opt(r, "StartedAt"), CompletedAt = Opt(r, "CompletedAt"),
    }).Single();

    public void Save(SessionRow s) => Run("""
        UPDATE EventSession SET Title=$t,Status=$s,StateVersion=$v,Paused=$p,ReviewLocked=$r,CurrentParticipantId=$cp,CurrentLayoutId=$cl,NextLayoutId=$nl,
        PendingRevealAwardId=$pa,ConfigSnapshot=$c,StartedAt=$sa,CompletedAt=$ca WHERE Id=$id
        """, ("$t", s.Title), ("$s", s.Status), ("$v", s.StateVersion), ("$p", s.Paused ? 1 : 0), ("$r", s.ReviewLocked ? 1 : 0), ("$cp", s.CurrentParticipantId),
        ("$cl", s.CurrentLayoutId), ("$nl", s.NextLayoutId), ("$pa", s.PendingRevealAwardId), ("$c", JsonSerializer.Serialize(s.Config, Json)),
        ("$sa", s.StartedAt), ("$ca", s.CompletedAt), ("$id", s.Id));

    public List<ParticipantRow> Participants() => Query("SELECT * FROM Participant ORDER BY DrawOrder", r =>
        new ParticipantRow(Str(r, "Id"), Str(r, "ParticipantCode"), Str(r, "DisplayName"), Int(r, "DrawOrder"), Str(r, "EligibilityStatus") == "Eligible"));

    public void ReplaceParticipants(IEnumerable<ParticipantRow> rows)
    {
        Run("DELETE FROM Participant");
        foreach (var p in rows)
            Run("INSERT INTO Participant VALUES ($id,$s,$c,$n,$o,$e)", ("$id", p.Id), ("$s", SessionId), ("$c", p.Code), ("$n", p.Name), ("$o", p.DrawOrder), ("$e", p.Eligible ? "Eligible" : "Absent"));
    }

    public void Save(ParticipantRow p) => Run("UPDATE Participant SET DisplayName=$n,DrawOrder=$o,EligibilityStatus=$e WHERE Id=$id",
        ("$n", p.Name), ("$o", p.DrawOrder), ("$e", p.Eligible ? "Eligible" : "Absent"), ("$id", p.Id));

    public List<PrizeRow> Prizes() => Query("SELECT * FROM Prize ORDER BY PrizeNo", r =>
        new PrizeRow(Str(r, "Id"), Int(r, "PrizeNo"), Str(r, "PrizeName"), Str(r, "ImageFile"), Str(r, "Remark")));

    public void ReplacePrizes(IEnumerable<PrizeRow> rows)
    {
        Run("DELETE FROM Prize");
        foreach (var p in rows)
            Run("INSERT INTO Prize VALUES ($id,$s,$no,'',$n,$i,$r)", ("$id", p.Id), ("$s", SessionId), ("$no", p.No), ("$n", p.Name), ("$i", p.ImageFile), ("$r", p.Remark));
    }

    public void Save(PrizeRow p) => Run("UPDATE Prize SET PrizeName=$n,ImageFile=$i,Remark=$r WHERE Id=$id",
        ("$n", p.Name), ("$i", p.ImageFile), ("$r", p.Remark), ("$id", p.Id));

    public LayoutRow? Layout(string? id) => id is null ? null : Query("SELECT * FROM Layout WHERE Id=$id", r =>
        new LayoutRow(Str(r, "Id"), Int(r, "LayoutVersion"), JsonSerializer.Deserialize<LayoutSlot[]>(Str(r, "SlotsJson"), Json)!), ("$id", id)).SingleOrDefault();

    public LayoutRow AddLayout(IReadOnlyList<LayoutSlot> slots, string physicsVersion)
    {
        var row = new LayoutRow(NewId(), Convert.ToInt32(Scalar("SELECT COALESCE(MAX(LayoutVersion),0)+1 FROM Layout")), slots);
        Run("INSERT INTO Layout VALUES ($id,$s,$v,$j,$p,$at)", ("$id", row.Id), ("$s", SessionId), ("$v", row.Version), ("$j", JsonSerializer.Serialize(slots, Json)), ("$p", physicsVersion), ("$at", Now()));
        return row;
    }

    public ShotRow? Shot(string? id) => id is null ? null : Query("SELECT * FROM Shot WHERE Id=$id", r =>
        new ShotRow(Str(r, "Id"), Str(r, "ParticipantId"), Str(r, "LayoutId"), r.GetDouble(r.GetOrdinal("Direction")), r.GetDouble(r.GetOrdinal("Elevation")),
            Str(r, "Outcome"), Opt(r, "HitPrizeId"), JsonSerializer.Deserialize<TrajectoryPoint[]>(Str(r, "TrajectoryJson"), Json)!), ("$id", id)).SingleOrDefault();

    public void AddShot(ShotRow s, string commandId, PhysicsConfig c) => Run("INSERT INTO Shot VALUES ($id,$s,$cmd,$p,$l,$d,$e,$v,$pv,$o,$h,$t,$at)",
        ("$id", s.Id), ("$s", SessionId), ("$cmd", commandId), ("$p", s.ParticipantId), ("$l", s.LayoutId), ("$d", s.Direction), ("$e", s.Elevation), ("$v", c.Speed),
        ("$pv", c.Version), ("$o", s.Outcome), ("$h", s.HitPrizeId), ("$t", JsonSerializer.Serialize(s.Trajectory, Json)), ("$at", Now()));

    public int ShotCount() => Convert.ToInt32(Scalar("SELECT COUNT(*) FROM Shot"));

    /// <summary>清除得獎、投籃與籃框布局，只供重置場次使用。稽核紀錄與命令收據保留。</summary>
    public void ClearPlay() => Run("DELETE FROM Award; DELETE FROM Shot; DELETE FROM Layout;");

    public int MissCount(string participantId) => Convert.ToInt32(Scalar("SELECT COUNT(*) FROM Shot WHERE Outcome='Missed' AND ParticipantId=$p", ("$p", participantId)));

    public List<AwardRow> Awards() => Query("SELECT * FROM Award ORDER BY Seq", r => new AwardRow(Str(r, "Id"), Int(r, "Seq"), Opt(r, "ShotId"), Str(r, "ParticipantId"), Str(r, "PrizeId"),
        Opt(r, "LayoutId"), Str(r, "AwardSource"), Str(r, "CommittedAt"), Opt(r, "DeliveredAt"), Opt(r, "VoidAt"), Opt(r, "VoidReason")));

    public AwardRow AddAward(string? shotId, string participantId, string prizeId, string? layoutId, string source, string? deliveredAt = null)
    {
        var row = new AwardRow(NewId(), Convert.ToInt32(Scalar("SELECT COALESCE(MAX(Seq),0)+1 FROM Award")), shotId, participantId, prizeId, layoutId, source, Now(), deliveredAt, null, null);
        Run("INSERT INTO Award VALUES ($id,$s,$q,$sh,$p,$z,$l,$src,$at,$d,NULL,NULL)", ("$id", row.Id), ("$s", SessionId), ("$q", row.Seq), ("$sh", shotId), ("$p", participantId),
            ("$z", prizeId), ("$l", layoutId), ("$src", source), ("$at", row.CommittedAt), ("$d", deliveredAt));
        return row;
    }

    public void Deliver(string awardId) => Run("UPDATE Award SET DeliveredAt=$at WHERE Id=$id AND DeliveredAt IS NULL", ("$at", Now()), ("$id", awardId));
    public void Void(string awardId, string reason) => Run("UPDATE Award SET VoidAt=$at,VoidReason=$r WHERE Id=$id AND VoidAt IS NULL", ("$at", Now()), ("$r", reason), ("$id", awardId));

    public void Audit(string operation, string? commandId, string @operator, object? before, object? after, string? reason) =>
        Run("INSERT INTO AuditLog (SessionId,Operation,CommandId,Operator,BeforeJson,AfterJson,Reason,CreatedAt) VALUES ($s,$o,$c,$op,$b,$a,$r,$at)",
            ("$s", SessionId), ("$o", operation), ("$c", commandId), ("$op", @operator), ("$b", before is null ? null : JsonSerializer.Serialize(before, Json)),
            ("$a", after is null ? null : JsonSerializer.Serialize(after, Json)), ("$r", reason), ("$at", Now()));

    public List<object> AuditEntries() => Query("SELECT * FROM AuditLog ORDER BY Id DESC LIMIT 300", r => (object)new
    {
        at = Str(r, "CreatedAt"), operation = Str(r, "Operation"), @operator = Str(r, "Operator"), before = Opt(r, "BeforeJson"), after = Opt(r, "AfterJson"), reason = Opt(r, "Reason"),
    });

    /// <summary>指定動作的稽核紀錄，新的在前。</summary>
    public List<(string At, string? Before, string? Reason)> AuditOf(string operation) => Query("SELECT CreatedAt,BeforeJson,Reason FROM AuditLog WHERE Operation=$o ORDER BY Id DESC",
        r => (Str(r, "CreatedAt"), Opt(r, "BeforeJson"), Opt(r, "Reason")), ("$o", operation));

    public (string Hash, string Response)? Receipt(string commandId) =>
        Query("SELECT RequestHash,ResponseJson FROM CommandReceipt WHERE CommandId=$c", r => (r.GetString(0), r.GetString(1)), ("$c", commandId)) is [var x] ? x : null;

    public void AddReceipt(string commandId, string operation, string hash, string response) => Run("INSERT INTO CommandReceipt VALUES ($c,$s,$o,$h,$r,$at)",
        ("$c", commandId), ("$s", SessionId), ("$o", operation), ("$h", hash), ("$r", response), ("$at", Now()));

    private SqliteCommand Command(string sql, (string, object?)[] args)
    {
        var command = _connection.CreateCommand();
        command.CommandText = sql;
        command.Transaction = _transaction;
        foreach (var (name, value) in args) command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        return command;
    }

    private void Run(string sql, params (string, object?)[] args) { using var c = Command(sql, args); c.ExecuteNonQuery(); }
    private object? Scalar(string sql, params (string, object?)[] args) { using var c = Command(sql, args); return c.ExecuteScalar(); }

    private List<T> Query<T>(string sql, Func<SqliteDataReader, T> map, params (string, object?)[] args)
    {
        using var c = Command(sql, args);
        using var reader = c.ExecuteReader();
        var list = new List<T>();
        while (reader.Read()) list.Add(map(reader));
        return list;
    }

    private static string Str(SqliteDataReader r, string n) => r.GetString(r.GetOrdinal(n));
    private static string? Opt(SqliteDataReader r, string n) => r.IsDBNull(r.GetOrdinal(n)) ? null : r.GetString(r.GetOrdinal(n));
    private static int Int(SqliteDataReader r, string n) => r.GetInt32(r.GetOrdinal(n));

    public void Dispose() { _transaction?.Dispose(); _connection.Dispose(); }
}
