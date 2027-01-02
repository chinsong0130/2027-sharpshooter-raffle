using System.Security.Cryptography;

namespace RyanSports.LuckyShot.Core;

public static class LayoutGenerator
{
    private const int Columns = 5;
    private const int MaxRows = 4;

    /// <summary>以目前可用獎項產生布局：槽位由數量決定，獎項以無偏洗牌分配到槽位。</summary>
    public static IReadOnlyList<LayoutSlot> Generate(PhysicsConfig config, IEnumerable<int> prizeNumbers, Func<int, int>? nextInt = null)
    {
        var numbers = prizeNumbers.ToArray();
        if (numbers.Length is 0 or > Columns * MaxRows) throw new ArgumentException("籃框數量必須是 1 到 20。", nameof(prizeNumbers));
        Shuffle(numbers, nextInt ?? RandomNumberGenerator.GetInt32);
        var positions = Positions(numbers.Length, config.Version == LegacyVersion);
        var slots = numbers.Select((no, i) => new LayoutSlot(i + 1, no, positions[i].X, positions[i].Y, positions[i].Z)).ToArray();
        var problems = Validate(config, slots, numbers);
        return problems.Count == 0 ? slots : throw new InvalidOperationException("布局未通過檢查：" + string.Join("；", problems));
    }

    public static void Shuffle<T>(IList<T> items, Func<int, int> nextInt)
    {
        for (var i = items.Count - 1; i > 0; i--)
        {
            var j = nextInt(i + 1);
            (items[i], items[j]) = (items[j], items[i]);
        }
    }

    /// <summary>1.4.0 以前的投籃設定。用它開始的場次，籃框沿用當時的排法，才對得上已鎖定的球速與角度。</summary>
    public const string LegacyVersion = "phys-1";

    /// <summary>籃框排成階梯狀扇形，越遠越高。每排比前一排高出一個籃板以上，從球的後方看過去，每個籃框和號碼都看得到。</summary>
    public static IReadOnlyList<(double X, double Y, double Z)> Positions(int count, bool legacy = false)
    {
        // 滿排時相鄰兩框相差 14°，正好是 4 個方向刻度，正中瞄準每一列。
        var (near, deeper, full, loose, low, higher) = legacy ? (7.2, 1.2, 12, 14, 1.2, 1.0) : (6.0, 1.1, 14, 16, 1.5, 1.35);
        var rows = (count + Columns - 1) / Columns;
        var result = new List<(double, double, double)>();
        for (var row = 0; row < rows; row++)
        {
            var inRow = count / rows + (row < count % rows ? 1 : 0);
            var tier = (MaxRows - rows) / 2.0 + row;
            var distance = near + deeper * tier;
            var spacing = inRow == Columns ? full : loose;
            for (var column = 0; column < inRow; column++)
            {
                var angle = (column - (inRow - 1) / 2.0) * spacing * Math.PI / 180;
                result.Add((distance * Math.Sin(angle), low + higher * tier, distance * Math.Cos(angle)));
            }
        }
        return result;
    }

    /// <summary>檢查號碼、重疊，並走訪所有一般刻度，確認每個籃框至少有一組角度可命中。</summary>
    public static IReadOnlyList<string> Validate(PhysicsConfig config, IReadOnlyList<LayoutSlot> slots, IEnumerable<int> expectedNumbers)
    {
        var problems = new List<string>();
        if (!slots.Select(s => s.PrizeNo).Order().SequenceEqual(expectedNumbers.Order())) problems.Add("籃框號碼與可用獎項不一致");
        if (slots.Select(s => s.PrizeNo).Distinct().Count() != slots.Count) problems.Add("籃框號碼重複");
        for (var i = 0; i < slots.Count; i++)
            for (var j = i + 1; j < slots.Count; j++)
                if (Math.Sqrt(Math.Pow(slots[i].X - slots[j].X, 2) + Math.Pow(slots[i].Y - slots[j].Y, 2) + Math.Pow(slots[i].Z - slots[j].Z, 2)) < config.RimRadius * 2)
                    problems.Add($"籃框 {slots[i].PrizeNo} 與 {slots[j].PrizeNo} 重疊");
        var counts = Reachability(config, slots);
        problems.AddRange(slots.Where(s => !counts.ContainsKey(s.PrizeNo)).Select(s => $"籃框 {s.PrizeNo} 沒有可命中的角度"));
        return problems;
    }

    /// <summary>每個號碼在一般刻度下可命中的角度組數。</summary>
    public static IReadOnlyDictionary<int, int> Reachability(PhysicsConfig c, IReadOnlyList<LayoutSlot> slots)
    {
        var counts = new Dictionary<int, int>();
        for (var d = c.DirectionMin; d <= c.DirectionMax; d += c.DirectionStep)
            for (var e = c.ElevationMin; e <= c.ElevationMax; e += c.ElevationStep)
                if (ShotCalculator.FindHit(c, slots, d, e).Hit is { } no)
                    counts[no] = counts.GetValueOrDefault(no) + 1;
        return counts;
    }
}
