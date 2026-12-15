# 資料庫：備份、migration、復原

對正式庫的任何步驟都須 owner 核准。連線字串只放在當次終端機的環境變數，不要寫進檔案或貼到對話。

## 待套用的 migration
| 檔案 | 內容 | 對既有資料 |
|---|---|---|
| `0000_baseline` | 現有資料表 | 已存在則略過 |
| `0001_auth_sessions` | Session、驗證碼、限流 | 移除未使用的舊驗證碼 |
| `0002_payment_engine` | 付款引擎、退款、背景作業 | 回填既有付款紀錄 |
| `0003_admin_security` | 兩步驟驗證、操作紀錄 | 只新增 |
| `0004_business_rules` | 庫存保留、未取貨 | 只新增；既有訂單不會被自動取消 |
| `0005_newebpay` | 付款方式、繳費資訊、請退款狀態 | 新增欄位並放寬狀態檢查；既有資料不變。**退回不認得 `submitted` 的舊版前，須先依[操作手冊第 5 節](../newebpay-runbook.md)處理退款，否則可能重複退款** |

每個檔案記錄 checksum。已套用的檔案被修改、遺失，或插入較早的順序時，指令會停止。

## 1. 備份
1. 在 Neon 從正式分支建立一個還原點分支，名稱含日期。
2. 另外匯出一份到本機加密磁碟，避免只依賴單一平台。使用**非 pooler** 的連線字串，`pg_dump` 版本不可低於資料庫：

```bash
pg_dump --format=custom --no-owner --no-privileges --file shop.dump "$DATABASE_URL"
```

備份檔含客人個資，用完即刪，不可放進 repo 或雲端共用資料夾。

## 2. 在還原點分支演練
將 `DATABASE_URL` 指向**演練分支**：

```bash
pnpm --filter @repo/db migrate --dry-run
```
```bash
CONFIRM_DB_HOST=<演練分支主機> pnpm --filter @repo/db migrate
```
```bash
CONFIRM_DB_HOST=<演練分支主機> pnpm --filter @repo/db reconcile
```

確認訂單、商品、會員筆數與訂單總金額前後一致。

## 3. 還原演練
至少完成一次，否則不算有備份：

```bash
pg_restore --no-owner --no-privileges --exit-on-error --dbname "$RESTORE_URL" shop.dump
```

`RESTORE_URL` 為全新的空資料庫。比對筆數後，再執行一次 `migrate --dry-run` 確認狀態正確。

2026-12-15 已在本機以含舊訂單的測試資料演練：migration 前後訂單內容一致、舊版 API 在新結構上冒煙測試 14/14、備份還原後內容相同。

同日以正式 API 的實際版本 `a1609bd` 為起點再演練一次（含 0005）：資料庫沒有 `payment_attempts`，由舊版 API 真正建立訂單，依序升級、回滾到 `a1609bd`、再升級。既有資料不變；每張已付款訂單剛好一筆收款紀錄，庫存各扣一次。

**尚未以正式資料演練。**

## 4. 正式執行
順序見[發布流程](README.md)：先 migration 與 `reconcile`，再部署 API，立刻再跑一次 `reconcile`，最後上線前台。

## 復原策略
| 情況 | 做法 |
|---|---|
| 某個 migration 失敗 | 該檔案整個回滾，其他已套用的保留。修正後重跑 |
| 套用成功但 API 有問題 | 只回滾 API。新增的欄位不影響舊版；**若已使用藍新退款，先執行[操作手冊第 5 節](../newebpay-runbook.md)** |
| 結構需要調整 | 新增下一個編號的 migration，不修改已套用的檔案 |
| 資料毀損 | 停止 API → 保留現況分支作為證據 → 以還原點建立新分支 → 補回備份後的訂單 → 切換 `DATABASE_URL` |

從還原點復原後，須以金流商後台核對該時段的每一筆付款。
