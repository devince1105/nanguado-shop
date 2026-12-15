# 套件與執行環境

## 掃描結果（2026-12-15）
| 範圍 | 升級前 | 升級後 |
|---|---|---|
| 正式環境 | 嚴重 4、高 22、中 30、低 1 | **0** |
| 含開發工具 | 嚴重 6、高 40、中 46、低 3 | 中 5 |

主要升級：Next.js 15.5.29、Nest 11.2、multer 2.5、nodemailer 10、vitest 4，以及 express 相關間接套件。

### 尚未能修復
| 套件 | 原因 | 影響 | 期限 |
|---|---|---|---|
| `glob`、`minimatch`（中等，5 筆） | 由 `@nestjs/cli` 鎖定版本 | 只在建置時處理專案自己的檔案，不處理外部輸入，也不進入正式執行 | 2027-03-15 前重新檢查上游更新 |

## 規則
- 一律以 `pnpm-lock.yaml` 安裝（`--frozen-lockfile`）。
- 只安裝發布滿 7 天的版本（`minimumReleaseAge`）。
- 只允許清單內的套件執行安裝腳本（`onlyBuiltDependencies`）。
- CI 阻擋：正式環境套件中等以上、開發工具高風險以上、提交內容含金鑰。
- GitHub Actions 固定到 commit SHA，權限唯讀。
- 容器以非 root 執行，移除所有額外系統權限；本機連接埠只綁 127.0.0.1。

## 需要 owner 在各平台確認
- [ ] GitHub：開啟 Dependabot alerts、Secret scanning 與 Push protection；main 分支須經 PR 且 CI 通過才能合併
- [ ] Neon：API 改用權限較低的角色，另以管理角色執行 migration；確認備份保留天數，並實際演練一次還原
- [ ] R2：API 金鑰只授權單一 bucket 的讀寫；關閉 bucket 的公開列表
- [ ] Render、Vercel、Neon、Cloudflare、GitHub、Resend：啟用兩步驟驗證，移除不需要的成員
