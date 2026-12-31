using System.IO.Compression;
using ClosedXML.Excel;
using RyanSports.LuckyShot.Core;

namespace RyanSports.LuckyShot.Web;

public static class Spreadsheet
{
    public static readonly string[] ParticipantHeader = ["ParticipantCode", "DisplayName", "DrawOrder"];
    public static readonly string[] PrizeHeader = ["PrizeNo", "ThemeTitle", "PrizeName", "ImageFile", "Remark"];

    public static IReadOnlyList<ImportRow> Read(byte[] content)
    {
        try
        {
            using (var zip = new ZipArchive(new MemoryStream(content), ZipArchiveMode.Read))
                if (zip.Entries.Count > 200 || zip.Entries.Sum(e => e.Length) > 50_000_000) throw AppException.Invalid("Excel 檔內容過大。");
            using var book = new XLWorkbook(new MemoryStream(content));
            var sheet = book.Worksheets.First();
            var last = sheet.LastRowUsed()?.RowNumber() ?? 0;
            var columns = Math.Min(sheet.LastColumnUsed()?.ColumnNumber() ?? 0, 20);
            if (last > 500) throw AppException.Invalid("Excel 檔超過 500 列，請確認選對檔案。");
            return Enumerable.Range(1, last)
                .Select(r => new ImportRow(r, Enumerable.Range(1, columns).Select(c => sheet.Cell(r, c).GetString()).ToArray()))
                .Where(r => r.Cells.Any(c => !string.IsNullOrWhiteSpace(c))).ToArray();
        }
        catch (Exception e) when (e is not AppException)
        {
            throw AppException.Invalid("無法讀取 Excel 檔，檔案可能損毀或不是 .xlsx 格式。");
        }
    }

    public static string[][] Template(string kind) => kind == "participants"
        ? [ParticipantHeader, ["P001", "<待填球友姓名>", ""]]
        : [PrizeHeader, .. Enumerable.Range(1, 20).Select(i => new[] { i.ToString(), "<球星主題>", "<待填獎品>", "", "" })];

    public static byte[] Write(string[][] rows)
    {
        using var book = new XLWorkbook();
        var sheet = book.AddWorksheet("匯入資料");
        for (var r = 0; r < rows.Length; r++)
            for (var c = 0; c < rows[r].Length; c++)
                sheet.Cell(r + 1, c + 1).SetValue(rows[r][c]);
        sheet.Row(1).Style.Font.Bold = true;
        for (var c = 1; c <= rows[0].Length; c++) sheet.Column(c).Width = 22;
        using var stream = new MemoryStream();
        book.SaveAs(stream);
        return stream.ToArray();
    }
}
