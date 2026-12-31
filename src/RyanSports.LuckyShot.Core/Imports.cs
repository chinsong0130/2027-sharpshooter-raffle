using System.Text;

namespace RyanSports.LuckyShot.Core;

public sealed record ImportRow(int Line, IReadOnlyList<string> Cells);
public sealed record ImportIssue(int Line, string Message);
public sealed record ParticipantInput(int Line, string Code, string Name, int? DrawOrder);
public sealed record PrizeInput(int Line, int No, string Theme, string Name, string ImageFile, string Remark);
public sealed record ImportResult<T>(IReadOnlyList<T> Items, IReadOnlyList<ImportIssue> Errors, IReadOnlyList<ImportIssue> Warnings);

public static class Csv
{
    public static IReadOnlyList<ImportRow> Parse(string text)
    {
        var rows = new List<ImportRow>();
        var cells = new List<string>();
        var cell = new StringBuilder();
        var quoted = false;
        int line = 1, start = 1;
        text = text.TrimStart('\uFEFF');
        for (var i = 0; i < text.Length; i++)
        {
            var ch = text[i];
            if (quoted)
            {
                if (ch == '"' && i + 1 < text.Length && text[i + 1] == '"') { cell.Append('"'); i++; }
                else if (ch == '"') quoted = false;
                else { if (ch == '\n') line++; cell.Append(ch); }
            }
            else if (ch == '"' && cell.Length == 0) quoted = true;
            else if (ch == ',') { cells.Add(cell.ToString()); cell.Clear(); }
            else if (ch == '\n') { EndRow(); line++; start = line; }
            else if (ch != '\r') cell.Append(ch);
        }
        if (quoted) throw new FormatException($"第 {start} 行的引號沒有結束。");
        EndRow();
        return rows;

        void EndRow()
        {
            cells.Add(cell.ToString());
            cell.Clear();
            if (cells.Any(c => !string.IsNullOrWhiteSpace(c))) rows.Add(new ImportRow(start, cells.ToArray()));
            cells.Clear();
        }
    }

    /// <summary>輸出儲存格；開頭可能被試算表當成公式的內容會加上單引號。</summary>
    public static string Cell(string? value)
    {
        value ??= "";
        if (value.Length > 0 && "=+-@\t\r".Contains(value[0])) value = "'" + value;
        return value.IndexOfAny([',', '"', '\n', '\r']) >= 0 ? $"\"{value.Replace("\"", "\"\"")}\"" : value;
    }
}

public static class ImportValidator
{
    public const int MaxCount = 20;

    public static ImportResult<ParticipantInput> Participants(IReadOnlyList<ImportRow> rows, bool plainNames)
    {
        var errors = new List<ImportIssue>();
        var warnings = new List<ImportIssue>();
        var items = new List<ParticipantInput>();
        Dictionary<string, int>? map = null;
        if (!plainNames)
        {
            map = Header(rows, ["ParticipantCode", "DisplayName", "DrawOrder"], ["DisplayName"], errors);
            if (map is null) return new([], errors, warnings);
            rows = rows.Skip(1).ToArray();
        }

        foreach (var row in rows)
        {
            string code = "", order = "", name;
            if (map is null)
            {
                name = row.Cells[0].Trim();
                if (row.Cells.Count > 1) { errors.Add(new(row.Line, "每行只能有一個姓名；若要貼上多欄，第一行請放標題列。")); continue; }
            }
            else
            {
                (code, name, order) = (Get(row, map, "ParticipantCode"), Get(row, map, "DisplayName"), Get(row, map, "DrawOrder"));
            }

            CheckText(row.Line, "姓名", name, 30, true, errors);
            CheckText(row.Line, "識別碼", code, 20, false, errors);
            int? drawOrder = null;
            if (order != "")
            {
                if (int.TryParse(order, out var n) && n is >= 1 and <= MaxCount) drawOrder = n;
                else errors.Add(new(row.Line, "DrawOrder 必須是 1 到 20 的整數，或留空。"));
            }
            items.Add(new(row.Line, code, name, drawOrder));
        }

        if (items.Count == 0) errors.Add(new(0, "沒有任何人員資料。"));
        if (items.Count > MaxCount) errors.Add(new(0, $"最多 {MaxCount} 人，目前有 {items.Count} 人。"));
        Duplicates(items.Where(i => i.Code != ""), i => i.Code.ToUpperInvariant(), i => i.Line, "識別碼重複", errors);
        Duplicates(items.Where(i => i.DrawOrder is not null), i => i.DrawOrder!.Value.ToString(), i => i.Line, "出場順序重複", errors);
        Duplicates(items.Where(i => i.Name != ""), i => i.Name, i => i.Line, "姓名相同，請確認是不同的人", warnings);

        var used = items.Select(i => i.Code.ToUpperInvariant()).ToHashSet();
        var next = 1;
        for (var i = 0; i < items.Count; i++)
        {
            if (items[i].Code != "") continue;
            string generated;
            do generated = $"P{next++:000}"; while (!used.Add(generated));
            items[i] = items[i] with { Code = generated };
        }
        return new(items, errors, warnings);
    }

    public static ImportResult<PrizeInput> Prizes(IReadOnlyList<ImportRow> rows)
    {
        var errors = new List<ImportIssue>();
        var items = new List<PrizeInput>();
        var map = Header(rows, ["PrizeNo", "ThemeTitle", "PrizeName", "ImageFile", "Remark"], ["PrizeNo", "PrizeName"], errors);
        if (map is null) return new([], errors, []);
        foreach (var row in rows.Skip(1))
        {
            if (!int.TryParse(Get(row, map, "PrizeNo"), out var no) || no is < 1 or > MaxCount)
                errors.Add(new(row.Line, "PrizeNo 必須是 1 到 20 的整數。"));
            var item = new PrizeInput(row.Line, no, Get(row, map, "ThemeTitle"), Get(row, map, "PrizeName"), Get(row, map, "ImageFile"), Get(row, map, "Remark"));
            CheckText(row.Line, "獎品名稱", item.Name, 60, true, errors);
            CheckText(row.Line, "主題名稱", item.Theme, 40, false, errors);
            CheckText(row.Line, "備註", item.Remark, 200, false, errors);
            if (item.ImageFile != "" && !IsSafeImageName(item.ImageFile))
                errors.Add(new(row.Line, "ImageFile 只能是 jpg、png 或 webp 檔名，不可含路徑或網址。"));
            items.Add(item);
        }
        Duplicates(items.Where(i => i.No is >= 1 and <= MaxCount), i => i.No.ToString(), i => i.Line, "獎項號碼重複", errors);
        var missing = Enumerable.Range(1, MaxCount).Except(items.Select(i => i.No)).ToArray();
        if (missing.Length > 0) errors.Add(new(0, "缺少獎項號碼：" + string.Join("、", missing)));
        return new(items, errors, []);
    }

    public static bool IsPlaceholder(string value) =>
        value.Contains('<') || value.Contains('>') || value.Contains('＜') || value.Contains('＞') || value.Contains("待填");

    public static bool IsSafeImageName(string name) =>
        name.Length <= 80 && !name.StartsWith('.') && !name.Contains("..") &&
        name.All(c => char.IsLetterOrDigit(c) || c is '-' or '_' or '.' or ' ') &&
        Path.GetExtension(name).ToLowerInvariant() is ".jpg" or ".jpeg" or ".png" or ".webp";

    private static Dictionary<string, int>? Header(IReadOnlyList<ImportRow> rows, string[] known, string[] required, List<ImportIssue> errors)
    {
        if (rows.Count == 0) { errors.Add(new(0, "檔案沒有內容。")); return null; }
        var map = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        for (var i = 0; i < rows[0].Cells.Count; i++)
        {
            var title = rows[0].Cells[i].Trim().TrimStart('\uFEFF');
            if (known.Contains(title, StringComparer.OrdinalIgnoreCase) && !map.TryAdd(title, i))
                errors.Add(new(rows[0].Line, $"標題 {title} 重複。"));
        }
        var missing = required.Where(r => !map.ContainsKey(r)).ToArray();
        if (missing.Length > 0) errors.Add(new(rows[0].Line, "缺少標題：" + string.Join("、", missing)));
        return errors.Count == 0 ? map : null;
    }

    private static string Get(ImportRow row, Dictionary<string, int> map, string key) =>
        map.TryGetValue(key, out var i) && i < row.Cells.Count ? row.Cells[i].Trim() : "";

    private static void CheckText(int line, string label, string value, int max, bool required, List<ImportIssue> errors)
    {
        if (value == "") { if (required) errors.Add(new(line, $"{label}必填。")); return; }
        if (IsPlaceholder(value)) errors.Add(new(line, $"{label}仍是範本的占位文字。"));
        if (value.Length > max) errors.Add(new(line, $"{label}最多 {max} 個字。"));
        if (value.Any(char.IsControl)) errors.Add(new(line, $"{label}含有不可顯示的字元。"));
    }

    private static void Duplicates<T>(IEnumerable<T> items, Func<T, string> key, Func<T, int> line, string message, List<ImportIssue> issues)
    {
        foreach (var group in items.GroupBy(key).Where(g => g.Count() > 1))
            issues.Add(new(line(group.Last()), $"{message}：{group.Key}（第 {string.Join("、", group.Select(line))} 行）"));
    }
}
