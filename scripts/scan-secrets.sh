#!/bin/sh
# 掃描即將 commit 或 push 的內容，找出密鑰、個資與不該提交的檔案。
#   scan-secrets.sh staged            檢查暫存區
#   scan-secrets.sh range <rev-args>  檢查指定範圍內每個 commit 的新增內容
# 只顯示檔名與規則名稱，不顯示命中的內容，避免密鑰出現在終端機紀錄。
# 確定是誤判時，在該行加上 secret-scan:allow（請先確認真的不是密鑰）。
set -u
export LC_ALL=C
mode="${1:-staged}"
[ $# -gt 0 ] && shift
root=$(git rev-parse --show-toplevel) || exit 2
cd "$root" || exit 2
tmp=$(mktemp -d) || exit 2
trap 'rm -rf "$tmp"' EXIT
found="$tmp/found"
: > "$found"

check_path() {
  case "$1" in
    templates/*.csv|templates/*.xlsx|.env.example|*/.env.example) return ;;
  esac
  lower=$(printf '%s' "$1" | tr 'A-Z' 'a-z')
  case "$lower" in
    data/*|*/data/*|*.db|*.db-shm|*.db-wal|*.db-journal|*.sqlite|*.sqlite3|*.xlsx|*.xls|*.xlsm|*.csv|*.zip|*.bak|*.log)
      echo "$1：名單、資料庫、備份或記錄檔不可提交" >> "$found" ;;
    .env|.env.*|*/.env|*/.env.*|*secrets.json|*.local.json|*.pfx|*.p12|*.key|*.pem|*.pubxml|*.publishsettings|*id_rsa*|*id_ed25519*|*host-auth.json)
      echo "$1：密鑰或本機設定檔不可提交" >> "$found" ;;
  esac
}

rule() { # 名稱、選項、樣式；輸入為「檔名<TAB>新增內容」
  grep -v 'secret-scan:allow' "$tmp/added" | grep $2 -e "$3" | cut -f1 | sort -u |
    while IFS= read -r f; do echo "$f：$1"; done >> "$found"
}

scan_diff() {
  # 第三方套件為壓縮檔，內容樣式容易誤判；仍由 gitleaks 檢查。
  awk '
    /^diff --git / { inhunk=0; next }
    !inhunk && /^\+\+\+ / { f=substr($0,5); sub(/^b\//,"",f); sub(/\t$/,"",f); next }
    /^@@ / { inhunk=1; next }
    inhunk && /^\+/ { if (f !~ /\/wwwroot\/vendor\//) print f "\t" substr($0,2) }
  ' "$tmp/diff" > "$tmp/added"
  rule '私鑰' -E '-----BEGIN [A-Z ]*PRIVATE KEY'
  rule 'GitHub token' -E 'gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}'
  rule '雲端或 API 金鑰' -E '(AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|sk-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(sk|rk)_live_[A-Za-z0-9]{16,}'
  rule 'JWT' -E 'eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.'
  rule '含密碼的連線字串' -iE '(password|pwd|accountkey|sharedaccesskey)[[:space:]]*=[[:space:]]*[^;"<>{}$[:space:]]{4,};|[a-z][a-z0-9+.-]*://[^/:@[:space:]"<>{}$]+:[^/@[:space:]"<>{}$]{3,}@'
  rule '寫死的密碼或密鑰' -iE "(password|passwd|secret|api_?key|access_?key|access_?token|auth_?token|client_?secret)[\"']?[[:space:]]*[:=][[:space:]]*[\"'][^\"'<>{}\$[:space:]]{8,}[\"']"
  rule '台灣手機號碼' -E '(^|[^0-9A-Za-z.])(09[0-9]{2}[- ]?[0-9]{3}[- ]?[0-9]{3}|\+8869[0-9]{8})([^0-9A-Za-z]|$)'
  rule 'LINE 使用者 ID' -E '(^|[^0-9A-Za-z])U[0-9a-f]{32}([^0-9A-Za-z]|$)'
}

if [ "$mode" = staged ]; then
  git -c core.quotepath=false diff --cached --name-only --diff-filter=ACMR > "$tmp/paths" || exit 2
  git -c core.quotepath=false diff --cached --no-color --no-ext-diff --no-renames -U0 > "$tmp/diff" || exit 2
else
  git -c core.quotepath=false log -m --format= --name-only --diff-filter=ACMR "$@" > "$tmp/paths" || exit 2
  git -c core.quotepath=false log -m --format= -p --no-color --no-ext-diff --no-renames -U0 "$@" > "$tmp/diff" || exit 2
fi
sort -u "$tmp/paths" > "$tmp/paths.sorted"
while IFS= read -r p; do [ -n "$p" ] && check_path "$p"; done < "$tmp/paths.sorted"
scan_diff

gl=""
if [ -x "$root/.tools/gitleaks/gitleaks.exe" ]; then gl="$root/.tools/gitleaks/gitleaks.exe"
elif command -v gitleaks >/dev/null 2>&1; then gl=gitleaks; fi
if [ -n "$gl" ]; then
  if [ "$mode" = staged ]; then
    "$gl" git --staged --redact --no-banner --log-level error . >/dev/null 2>&1
  else
    "$gl" git --redact --no-banner --log-level error --log-opts="$*" . >/dev/null 2>&1
  fi
  [ $? -eq 0 ] || echo "gitleaks：偵測到疑似密鑰，或 gitleaks 執行失敗" >> "$found"
else
  echo "提醒：找不到 gitleaks，只執行內建規則。可執行 scripts/setup-dev.ps1 安裝。" >&2
fi

if [ -s "$found" ]; then
  echo "已阻擋：發現疑似密鑰、個資或不該提交的檔案。" >&2
  sort -u "$found" | sed 's/^/  - /' >&2
  echo "若密鑰曾經推送出去，只刪檔不夠，請立刻更換該密鑰。" >&2
  exit 1
fi
echo "密鑰與個資掃描通過（$mode）。" >&2
