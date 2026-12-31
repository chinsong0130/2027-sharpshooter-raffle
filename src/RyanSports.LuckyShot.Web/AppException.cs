namespace RyanSports.LuckyShot.Web;

/// <summary>可直接顯示給主持人的錯誤。</summary>
public sealed class AppException(int status, string code, string message) : Exception(message)
{
    public int Status { get; } = status;
    public string Code { get; } = code;

    public static AppException Invalid(string message) => new(400, "invalid", message);
    public static AppException Conflict(string code, string message) => new(409, code, message);
    public static AppException Storage(string message) => new(503, "storage_fault", message);
}
