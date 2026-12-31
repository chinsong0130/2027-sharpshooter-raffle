# 建立 Windows x64 自包含發布 ZIP。執行的電腦不需安裝 .NET 或 Node.js。
# 只在本機產生檔案，不會上傳或部署。
param([string]$Version = '1.0.0')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$name = "LuckyShot-$Version-win-x64"
$out = Join-Path $root "artifacts\$name"
if (Test-Path "$out\data") { throw "The folder $out contains a data directory with event records. Move it elsewhere first." }
if (Test-Path $out) { Remove-Item $out -Recurse -Force }
dotnet publish "$root\src\RyanSports.LuckyShot.Web" -c Release -r win-x64 --self-contained true -o $out "-p:Version=$Version" "-p:DebugType=none" --nologo -v q
if ($LASTEXITCODE -ne 0) { throw 'dotnet publish failed.' }
foreach ($required in 'LuckyShot.exe', 'e_sqlite3.dll', 'wwwroot\vendor\three\three.module.js') {
    if (-not (Test-Path "$out\$required")) { throw "Missing $required" }
}
Copy-Item "$root\docs\*SOP.md" $out
Copy-Item "$root\templates" $out -Recurse
$zip = "$out.zip"
if (Test-Path $zip) { Remove-Item $zip }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($out, $zip, 'Optimal', $true)
Write-Host "Created $zip"
Write-Host ("SHA-256 " + (Get-FileHash $zip -Algorithm SHA256).Hash)
