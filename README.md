# 2027 神射摸彩王

RyanSports 的 3D 籃球摸彩遊戲：球友用簡報筆調整方向與仰角投籃，實際命中的籃框號碼決定所得獎項。在 Windows 電腦上完全離線執行。

**目前狀態：** 1.5.0，功能與自動化測試完成，尚待實體簡報筆、投影機與乾淨 Windows 電腦的現場驗收。

- [開發規格書 v1.0](docs/RyanSports_2027神射摸彩王_開發規格書_v1.0.md)
- [決策紀錄](docs/決策紀錄.md)：與規格書不同或補充的地方
- [現場 SOP](docs/現場SOP.md)
- [測試報告](docs/測試報告.md)

## 開發

需要 .NET 10 SDK。Node.js 只用於瀏覽器測試。

```powershell
powershell -ExecutionPolicy Bypass -File scripts/setup-dev.ps1   # 第一次必做：啟用 git hook、下載 gitleaks
cd src/RyanSports.LuckyShot.Web; dotnet run                      # 啟動，資料放在 bin 內的 data
dotnet test                                                      # 規則、交易、備份、安全測試
cd tests/browser; npm ci; npm test                               # 瀏覽器與強制終止測試（先 dotnet build）
powershell -ExecutionPolicy Bypass -File scripts/publish.ps1     # 產生 artifacts/ 內的發布 ZIP
```

| 位置 | 內容 |
|---|---|
| `src/RyanSports.LuckyShot.Core` | 投籃計算、布局與可達性、匯入驗證 |
| `src/RyanSports.LuckyShot.Web` | API、場次規則、SQLite、備份、網頁 |
| `tests` | .NET 測試與瀏覽器測試 |

設定可用環境變數或參數覆寫：`LuckyShot__Port`、`LuckyShot__DataDir`、`LuckyShot__NoBrowser`。程式不需要任何外部服務的金鑰。

## 公開 repo 注意事項

- 人員名單、得獎結果、資料庫與備份含個資，只放在程式的 `data/`，不可提交。測試只用「測試員01」這類代碼。
- 主持人 PIN 為選用，由現場人員設定，只在 `data/host-auth.json` 保存加鹽雜湊，不進 repo 與備份。
- `scripts/setup-dev.ps1` 會啟用 commit 前與 push 前的檢查，擋下密鑰、手機號碼、LINE ID、名單與資料庫。git 不會自動啟用 hook，每台開發電腦都要執行一次。
- 若密鑰曾經推送出去，刪除檔案不夠，要立刻更換該密鑰。
