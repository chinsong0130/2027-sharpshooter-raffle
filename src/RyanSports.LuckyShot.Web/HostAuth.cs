using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;

namespace RyanSports.LuckyShot.Web;

/// <summary>主持人 PIN（選用）。沒有設定時，本機可直接使用主持人頁。只在本機 data 目錄保存加鹽雜湊，不寫入記錄與備份。</summary>
public sealed class HostAuth(DataPaths paths)
{
    private sealed record Stored(string Salt, string Hash, int Iterations);

    public const string Cookie = "luckyshot_host";
    private const int Iterations = 300_000;
    private const int MaxFailures = 5;
    private readonly string _file = Path.Combine(paths.Root, "host-auth.json");
    private readonly ConcurrentDictionary<string, byte> _sessions = new();
    private readonly Lock _gate = new();
    private int _failures;
    private DateTime _lockedUntil;

    public bool IsConfigured => File.Exists(_file);
    public bool IsValid(string? token) => !IsConfigured || token is not null && _sessions.ContainsKey(token);
    public void SignOut(string? token) { if (token is not null) _sessions.TryRemove(token, out _); }

    public string SetUp(string pin)
    {
        lock (_gate)
        {
            if (IsConfigured) throw AppException.Conflict("pin_exists", "PIN 已經設定過。");
            Write(pin);
            return NewSession();
        }
    }

    public string SignIn(string pin)
    {
        lock (_gate) { Verify(pin); return NewSession(); }
    }

    public string Change(string oldPin, string newPin)
    {
        lock (_gate)
        {
            Verify(oldPin);
            Write(newPin);
            _sessions.Clear();
            return NewSession();
        }
    }

    public void Remove(string pin)
    {
        lock (_gate)
        {
            Verify(pin);
            File.Delete(_file);
            _sessions.Clear();
        }
    }

    private void Verify(string pin)
    {
        if (DateTime.UtcNow < _lockedUntil) throw new AppException(429, "locked", $"錯誤次數過多，請等 {(int)Math.Ceiling((_lockedUntil - DateTime.UtcNow).TotalSeconds)} 秒再試。");
        var stored = DataPaths.Read<Stored>(_file) ?? throw AppException.Conflict("pin_missing", "尚未設定 PIN。");
        if (CryptographicOperations.FixedTimeEquals(Derive(pin, Convert.FromBase64String(stored.Salt), stored.Iterations), Convert.FromBase64String(stored.Hash)))
        {
            _failures = 0;
            return;
        }
        if (++_failures >= MaxFailures) { _failures = 0; _lockedUntil = DateTime.UtcNow.AddSeconds(30); }
        throw new AppException(401, "wrong_pin", "PIN 不正確。");
    }

    private void Write(string pin)
    {
        if (pin.Length is < 4 or > 32) throw AppException.Invalid("PIN 需要 4 到 32 個字元。");
        var salt = RandomNumberGenerator.GetBytes(16);
        DataPaths.WriteAtomic(_file, new Stored(Convert.ToBase64String(salt), Convert.ToBase64String(Derive(pin, salt, Iterations)), Iterations));
    }

    private static byte[] Derive(string pin, byte[] salt, int iterations) =>
        Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes(pin), salt, iterations, HashAlgorithmName.SHA256, 32);

    private string NewSession()
    {
        var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        _sessions[token] = 0;
        return token;
    }
}
