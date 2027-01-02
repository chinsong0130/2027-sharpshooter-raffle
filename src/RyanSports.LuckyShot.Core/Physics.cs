namespace RyanSports.LuckyShot.Core;

/// <summary>場景與投籃設定。距離單位為公尺（場景比例），角度為度。正式開始後隨場次鎖定。</summary>
public sealed record PhysicsConfig
{
    public string Version { get; init; } = "phys-2";
    public double Gravity { get; init; } = 9.81;
    public double Speed { get; init; } = 12;
    public double StartX { get; init; }
    public double StartY { get; init; } = 2.0;
    public double StartZ { get; init; }
    public double BallRadius { get; init; } = 0.24;
    public double RimRadius { get; init; } = 0.60;
    /// <summary>額外容錯，所有籃框一致。球心落在籃框邊緣附近也算進，畫面上會是擦框入網。</summary>
    public double Tolerance { get; init; } = 0.30;
    public double DirectionMin { get; init; } = -31.5;
    public double DirectionMax { get; init; } = 31.5;
    public double DirectionStep { get; init; } = 3.5;
    public double ElevationMin { get; init; } = 63;
    public double ElevationMax { get; init; } = 80;
    public double ElevationStep { get; init; } = 1;
    /// <summary>主持人可開啟的細步長，也是伺服器接受的最小刻度。</summary>
    public double FineStep { get; init; } = 0.5;

    public double CaptureRadius => RimRadius - BallRadius + Tolerance;

    public bool IsValidAim(double direction, double elevation) =>
        OnGrid(direction, DirectionMin, DirectionMax) && OnGrid(elevation, ElevationMin, ElevationMax);

    private bool OnGrid(double value, double min, double max)
    {
        if (!double.IsFinite(value) || value < min || value > max) return false;
        var steps = (value - min) / FineStep;
        return Math.Abs(steps - Math.Round(steps)) < 1e-9;
    }
}

public sealed record LayoutSlot(int SlotId, int PrizeNo, double X, double Y, double Z);

public sealed record TrajectoryPoint(double T, double X, double Y, double Z);

public sealed record ShotResult(
    int? HitPrizeNo,
    double EndTime,
    IReadOnlyList<TrajectoryPoint> Trajectory,
    int? NearestPrizeNo,
    double? NearestDistance);

/// <summary>以解析解計算彈道與命中，沒有任何隨機成分。</summary>
public static class ShotCalculator
{
    private const double SampleInterval = 1.0 / 60;

    public static ShotResult Calculate(PhysicsConfig c, IReadOnlyList<LayoutSlot> slots, double direction, double elevation)
    {
        var (vx, vy, vz) = Velocity(c, direction, elevation);
        var (hit, hitTime, nearest, nearestDistance) = FindHit(c, slots, direction, elevation);
        var end = hit is null ? DescendingTime(c, vy, c.BallRadius) ?? 0 : hitTime;
        var points = new List<TrajectoryPoint>();
        for (var i = 0; i * SampleInterval < end; i++) points.Add(At(i * SampleInterval));
        points.Add(At(end));
        return new ShotResult(hit, end, points, nearest, nearest is null ? null : nearestDistance);

        TrajectoryPoint At(double t) => new(t, c.StartX + vx * t, c.StartY + vy * t - c.Gravity * t * t / 2, c.StartZ + vz * t);
    }

    /// <summary>只判定命中，不產生軌跡；同一球可能穿過多框時，以最早命中為準。</summary>
    public static (int? Hit, double Time, int? Nearest, double NearestDistance) FindHit(PhysicsConfig c, IReadOnlyList<LayoutSlot> slots, double direction, double elevation)
    {
        var (vx, vy, vz) = Velocity(c, direction, elevation);
        int? hit = null, nearest = null;
        var hitTime = double.MaxValue;
        var nearestDistance = double.MaxValue;
        foreach (var slot in slots)
        {
            if (DescendingTime(c, vy, slot.Y) is not { } t) continue;
            var dx = c.StartX + vx * t - slot.X;
            var dz = c.StartZ + vz * t - slot.Z;
            var distance = Math.Sqrt(dx * dx + dz * dz);
            if (distance < nearestDistance) (nearest, nearestDistance) = (slot.PrizeNo, distance);
            if (distance <= c.CaptureRadius && t < hitTime) (hit, hitTime) = (slot.PrizeNo, t);
        }
        return (hit, hitTime, nearest, nearestDistance);
    }

    public static (double X, double Y, double Z) Velocity(PhysicsConfig c, double direction, double elevation)
    {
        var theta = direction * Math.PI / 180;
        var phi = elevation * Math.PI / 180;
        return (c.Speed * Math.Cos(phi) * Math.Sin(theta), c.Speed * Math.Sin(phi), c.Speed * Math.Cos(phi) * Math.Cos(theta));
    }

    /// <summary>球心向下穿越指定高度的時間；到不了該高度時為 null。</summary>
    public static double? DescendingTime(PhysicsConfig c, double vy, double height)
    {
        var d = vy * vy - 2 * c.Gravity * (height - c.StartY);
        return d <= 0 ? null : (vy + Math.Sqrt(d)) / c.Gravity;
    }
}
