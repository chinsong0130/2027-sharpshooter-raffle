# 開發環境設定：啟用本 repo 的 git hook，並下載 gitleaks 到 .tools（不進 repo）。
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
git -C $root config core.hooksPath .githooks
$version = '8.30.1'
$name = "gitleaks_${version}_windows_x64.zip"
$base = "https://github.com/gitleaks/gitleaks/releases/download/v$version"
$dir = Join-Path $root '.tools\gitleaks'
if (Test-Path "$dir\gitleaks.exe") { Write-Host 'gitleaks already installed.'; exit 0 }
New-Item -ItemType Directory -Force $dir | Out-Null
$ProgressPreference = 'SilentlyContinue'
Invoke-WebRequest "$base/$name" -OutFile "$dir\$name" -UseBasicParsing
$sums = (Invoke-WebRequest "$base/gitleaks_${version}_checksums.txt" -UseBasicParsing).Content
if ($sums -is [byte[]]) { $sums = [Text.Encoding]::ASCII.GetString($sums) }
$line = $sums -split "`n" | Where-Object { $_ -match [regex]::Escape($name) } | Select-Object -First 1
$actual = (Get-FileHash "$dir\$name" -Algorithm SHA256).Hash
if (-not $line -or ($line.Trim() -split '\s+')[0] -ne $actual) { Remove-Item "$dir\$name"; throw 'gitleaks checksum mismatch.' }
Expand-Archive "$dir\$name" $dir -Force
Remove-Item "$dir\$name"
Write-Host 'Git hooks enabled and gitleaks installed.'
