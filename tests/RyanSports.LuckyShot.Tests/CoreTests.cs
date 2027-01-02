using RyanSports.LuckyShot.Core;

namespace RyanSports.LuckyShot.Tests;

public class CoreTests
{
    private static readonly PhysicsConfig Config = new();

    [Fact] // T08
    public void Every_hoop_is_reachable_for_every_count_and_many_shuffles()
    {
        for (var n = 1; n <= 20; n++)
            for (var round = 0; round < 10; round++)
            {
                var numbers = Enumerable.Range(1, 20).OrderBy(_ => Random.Shared.Next()).Take(n).ToArray();
                var slots = LayoutGenerator.Generate(Config, numbers); // 不可達時會丟出例外
                var counts = LayoutGenerator.Reachability(Config, slots);
                Assert.All(numbers, no => Assert.True(counts[no] >= 2, $"N={n}，{no} 號只有 {counts[no]} 組角度"));
            }
    }

    [Fact] // 舊版開始、尚未重置的場次：之後產生的布局仍用當時的排法，鎖定的球速與角度才投得進
    public void Session_locked_to_the_old_shot_settings_still_gets_reachable_layouts()
    {
        var old = new PhysicsConfig { Version = LayoutGenerator.LegacyVersion, Speed = 11.5, Tolerance = 0.02, DirectionMin = -28, DirectionMax = 28, DirectionStep = 2, ElevationMin = 50, ElevationMax = 78 };
        for (var n = 1; n <= 20; n++)
        {
            var slots = LayoutGenerator.Generate(old, Enumerable.Range(1, n)); // 不可達時會丟出例外
            var expected = LayoutGenerator.Positions(n, legacy: true);
            Assert.Equal(expected.Select(p => p.Z).Order(), slots.Select(s => s.Z).Order());
            Assert.NotEqual(expected, LayoutGenerator.Positions(n));
        }
    }

    [Fact] // T05：以獨立的小步長模擬核對解析解
    public void Analytic_hits_match_step_simulation()
    {
        var slots = LayoutGenerator.Generate(Config, Enumerable.Range(1, 20));
        for (var d = Config.DirectionMin; d <= Config.DirectionMax; d += Config.DirectionStep)
            for (var e = Config.ElevationMin; e <= Config.ElevationMax; e += Config.ElevationStep)
                Assert.Equal(Simulate(slots, d, e), ShotCalculator.Calculate(Config, slots, d, e).HitPrizeNo);
    }

    private static int? Simulate(IReadOnlyList<LayoutSlot> slots, double d, double e)
    {
        var (vx, vy, vz) = ShotCalculator.Velocity(Config, d, e);
        const double dt = 0.002;
        double PosY(double t) => Config.StartY + vy * t - Config.Gravity * t * t / 2;
        for (var t = 0.0; PosY(t) > 0; t += dt)
            foreach (var s in slots)
            {
                double y0 = PosY(t), y1 = PosY(t + dt);
                if (!(y0 >= s.Y && y1 < s.Y)) continue;
                var hit = t + dt * (y0 - s.Y) / (y0 - y1);
                if (Math.Sqrt(Math.Pow(vx * hit - s.X, 2) + Math.Pow(vz * hit - s.Z, 2)) <= Config.CaptureRadius) return s.PrizeNo;
            }
        return null;
    }

    [Fact]
    public void Earliest_hit_wins_when_ball_crosses_two_hoops()
    {
        var (vx, vy, vz) = ShotCalculator.Velocity(Config, 0, 60);
        LayoutSlot At(int no, double y)
        {
            var t = ShotCalculator.DescendingTime(Config, vy, y)!.Value;
            return new(no, no, vx * t, y, vz * t);
        }
        Assert.Equal(2, ShotCalculator.Calculate(Config, [At(1, 1.0), At(2, 3.0)], 0, 60).HitPrizeNo);
    }

    [Fact]
    public void Result_depends_only_on_layout_and_aim()
    {
        var slots = LayoutGenerator.Generate(Config, Enumerable.Range(1, 20));
        var a = ShotCalculator.Calculate(Config, slots, 4, 63);
        var b = ShotCalculator.Calculate(Config, slots.Reverse().ToArray(), 4, 63);
        Assert.Equal(a.HitPrizeNo, b.HitPrizeNo);
        Assert.Equal(a.Trajectory, b.Trajectory);
    }

    [Theory]
    [InlineData(0, 70, true)]
    [InlineData(3.5, 70, true)]
    [InlineData(0.5, 70.5, true)]
    [InlineData(0.3, 70, false)]
    [InlineData(-32, 70, false)]
    [InlineData(0, 62, false)]
    [InlineData(0, 90, false)]
    [InlineData(double.NaN, 70, false)]
    public void Aim_must_be_on_grid(double d, double e, bool ok) => Assert.Equal(ok, Config.IsValidAim(d, e));

    [Fact]
    public void Shuffle_is_unbiased()
    {
        var random = new Random(42);
        var counts = new int[4, 4];
        for (var i = 0; i < 40000; i++)
        {
            var items = new[] { 0, 1, 2, 3 };
            LayoutGenerator.Shuffle(items, random.Next);
            for (var p = 0; p < 4; p++) counts[p, items[p]]++;
        }
        foreach (var count in counts) Assert.InRange(count, 9600, 10400);
    }

    // 舊範本有 ThemeTitle 欄，匯入時要能忽略。
    private static string PrizeCsv(Func<int, string>? row = null) => "PrizeNo,ThemeTitle,PrizeName,ImageFile,Remark\n" +
        string.Join("\n", Enumerable.Range(1, 20).Select(row ?? (i => $"{i},主題{i},測試獎品{i},,")));

    [Fact] // T02
    public void Valid_prizes_pass()
    {
        var result = ImportValidator.Prizes(Csv.Parse(PrizeCsv()));
        Assert.Empty(result.Errors);
        Assert.Equal(20, result.Items.Count);
    }

    [Theory] // T03
    [InlineData("5,,測試,,", "重複")]
    [InlineData("0,,測試,,", "1 到 20")]
    [InlineData("7,,,,", "必填")]
    [InlineData("7,,<待填獎品>,,", "占位")]
    [InlineData("7,,測試,../a.png,", "ImageFile")]
    [InlineData("7,,測試,http://x/a.png,", "ImageFile")]
    [InlineData("7,,測試,a.exe,", "ImageFile")]
    public void Bad_prizes_are_rejected(string seventh, string expected)
    {
        var result = ImportValidator.Prizes(Csv.Parse(PrizeCsv(i => i == 7 ? seventh : $"{i},,測試{i},,")));
        Assert.Contains(result.Errors, e => e.Message.Contains(expected));
    }

    [Theory] // T03
    [InlineData("ParticipantCode,DisplayName,DrawOrder\nA1,測試一,\na1,測試二,", "識別碼重複")]
    [InlineData("ParticipantCode,DisplayName,DrawOrder\nA1,測試一,1\nA2,測試二,1", "順序重複")]
    [InlineData("ParticipantCode,DisplayName,DrawOrder\nP001,<待填球友姓名>,", "占位")]
    [InlineData("Code,Name\nP001,測試一", "缺少標題")]
    [InlineData("", "沒有內容")]
    public void Bad_participants_are_rejected(string csv, string expected) =>
        Assert.Contains(ImportValidator.Participants(Csv.Parse(csv), false).Errors, e => e.Message.Contains(expected));

    [Fact]
    public void Plain_names_get_codes_and_same_names_warn()
    {
        var result = ImportValidator.Participants(Csv.Parse("測試一\n測試二\n測試一\n"), true);
        Assert.Empty(result.Errors);
        Assert.Single(result.Warnings);
        Assert.Equal(["P001", "P002", "P003"], result.Items.Select(i => i.Code));
    }

    [Fact]
    public void Csv_handles_quotes_and_neutralises_formulas()
    {
        Assert.Equal(["a,b", "c\"d", "e\nf"], Csv.Parse("\"a,b\",\"c\"\"d\",\"e\nf\"")[0].Cells);
        Assert.Throws<FormatException>(() => Csv.Parse("\"abc"));
        Assert.Equal("'=1+1", Csv.Cell("=1+1"));
    }
}
