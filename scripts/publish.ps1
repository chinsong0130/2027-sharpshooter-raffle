# 建立 Windows x64 自包含發布 ZIP。執行的電腦不需安裝 .NET 或 Node.js。
# 只在本機產生檔案，不會上傳或部署。
# 最外層只放使用者需要的東西：啟動檔、現場 SOP、範本。程式檔案都在 app。
param([string]$Version = '1.2.0')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$name = "LuckyShot-$Version-win-x64"
$out = Join-Path $root "artifacts\$name"
if (Test-Path "$out\data") { throw "The folder $out contains a data directory with event records. Move it elsewhere first." }
if (Test-Path $out) { Remove-Item $out -Recurse -Force }
dotnet publish "$root\src\RyanSports.LuckyShot.Web" -c Release -r win-x64 --self-contained true -o "$out\app" "-p:Version=$Version" "-p:DebugType=none" --nologo -v q
if ($LASTEXITCODE -ne 0) { throw 'dotnet publish failed.' }
foreach ($required in 'LuckyShot.exe', 'e_sqlite3.dll', 'wwwroot\vendor\three\three.module.js') {
    if (-not (Test-Path "$out\app\$required")) { throw "Missing $required" }
}

# .NET 啟動檔內有一格 1024 位元組的路徑欄位，改成相對路徑後就能放在外層。
$latin = [Text.Encoding]::GetEncoding(28591)
$bytes = [IO.File]::ReadAllBytes("$out\app\LuckyShot.exe")
$text = $latin.GetString($bytes)
$old = "LuckyShot.dll" + [string][char]0
$at = $text.IndexOf($old, [StringComparison]::Ordinal)
if ($at -lt 0 -or $text.IndexOf($old, $at + 1, [StringComparison]::Ordinal) -ge 0) { throw 'Unexpected apphost layout.' }
$new = $latin.GetBytes('app\LuckyShot.dll')
for ($i = $old.Length; $i -le $new.Length; $i++) { if ($bytes[$at + $i] -ne 0) { throw 'Unexpected apphost layout.' } }
[Array]::Copy($new, 0, $bytes, $at, $new.Length)
[IO.File]::WriteAllBytes("$out\神射摸彩王.exe", $bytes)
Remove-Item "$out\app\LuckyShot.exe"

# SOP 轉成 HTML，雙擊就能用瀏覽器閱讀與列印。只支援 SOP 用到的語法。
function Convert-Inline([string]$s) {
    $s = $s.Replace('&', '&amp;').Replace('<', '&lt;').Replace('>', '&gt;')
    $s = [regex]::Replace($s, '`([^`]+)`', '<code>$1</code>')
    [regex]::Replace($s, '\*\*([^*]+)\*\*', '<b>$1</b>')
}
$html = New-Object Collections.Generic.List[string]
$inTable = $false
foreach ($line in [IO.File]::ReadAllLines("$root\docs\現場SOP.md")) {
    $row = $line -match '^\|(.+)\|$'
    if ($inTable -and -not $row) { $html.Add('</table>'); $inTable = $false }
    if ($row) {
        $cells = $Matches[1]
        if ($cells -match '^[-|]+$') { continue }
        $tag = 'td'
        if (-not $inTable) { $html.Add('<table>'); $inTable = $true; $tag = 'th' }
        $html.Add('<tr>' + (($cells.Split('|') | ForEach-Object { "<$tag>" + (Convert-Inline $_.Trim()) + "</$tag>" }) -join '') + '</tr>')
    }
    elseif ($line -match '^(#+) (.+)$') { $n = $Matches[1].Length; $html.Add("<h$n>" + (Convert-Inline $Matches[2]) + "</h$n>") }
    elseif ($line -match '^- \[ \] (.+)$') { $html.Add('<p class="i">&#9744; ' + (Convert-Inline $Matches[1]) + '</p>') }
    elseif ($line -match '^(\d+\.) (.+)$') { $n = $Matches[1]; $html.Add("<p class=""i"">$n " + (Convert-Inline $Matches[2]) + '</p>') }
    elseif ($line -match '^\s+- (.+)$') { $html.Add('<p class="ii">&bull; ' + (Convert-Inline $Matches[1]) + '</p>') }
    elseif ($line.Trim()) { $html.Add('<p>' + (Convert-Inline $line) + '</p>') }
}
if ($inTable) { $html.Add('</table>') }
$style = 'body{font:16px/1.7 "Microsoft JhengHei UI",sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;color:#24090e}h2{margin-top:2rem;border-bottom:3px solid #b30f2a}p{margin:.4rem 0}.i{padding-left:1.6em;text-indent:-1.6em}.ii{padding-left:3em;text-indent:-1em}table{border-collapse:collapse;width:100%}th,td{border:1px solid #cbb;padding:.4rem .7rem;text-align:left}code{background:#f3e9e4;padding:0 .3em}'
[IO.File]::WriteAllText("$out\現場SOP.html", "<!doctype html><html lang=""zh-Hant""><meta charset=""utf-8""><title>神射摸彩王 現場 SOP</title><style>$style</style><body>" + ($html -join "`n") + '</body></html>', (New-Object Text.UTF8Encoding $true))

New-Item -ItemType Directory "$out\匯入範本" | Out-Null
Copy-Item "$root\templates\*" "$out\匯入範本"
$zip = "$out.zip"
if (Test-Path $zip) { Remove-Item $zip }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($out, $zip, 'Optimal', $true)
Write-Host "Created $zip"
Write-Host ("SHA-256 " + (Get-FileHash $zip -Algorithm SHA256).Hash)
