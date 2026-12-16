# 正式發布

狀態（2026-12-15）：**NO-GO**，依據[上線驗收表](../security/launch-gate.md)。以下步驟涉及正式環境，須由 owner 核准後執行。

| 文件 | 用途 |
|---|---|
| [owner-actions.md](owner-actions.md) | Owner 待辦，依先後排列 |
| [environment-matrix.md](environment-matrix.md) | 環境變數：用途、位置、必要性、設定狀態 |
| [database-runbook.md](database-runbook.md) | 備份、migration、復原 |
| [上線驗收表](../security/launch-gate.md) | Production Launch Gate |
| [Cloudflare 切換](../cloudflare/05-cutover-checklist.md)、[回復](../cloudflare/06-rollback-runbook.md) | 前台換主機 |
| [vercel-retirement.md](vercel-retirement.md) | Vercel 停用計畫 |

## 正式環境現況（2026-12-15，依 owner 提供的後台畫面）
- **API**：Render Starter（不休眠），Node runtime（**不使用 repo 的 Dockerfile**），部署版本為 `a1609bd`（2026-07-20），**不是** `main` 的 `b80eadf`。
- **資料庫**：Neon Launch 方案。`a1609bd` 沒有 `payment_attempts`，正式庫可能也沒有；兩種起點都能套用 migration。
- `main` 為何沒有部署到 API 尚不清楚。確認 Auto-Deploy 設定前，仍視為合併就會觸發部署。

## 合併與上線要分開
目前合併到 `main` 會**立刻**部署 Vercel 正式站，且沒有分支保護。若直接合併，前台會比 API、資料庫與環境變數更早上線。

合併前先完成：
1. **Vercel**：關閉正式網域的自動指派（Project Settings → Environments → Production → Auto-assign Custom Production Domains）。之後合併只會建置，按 Promote 才上線。
2. **Render**：將 Auto-Deploy 設為 Off，改為手動部署指定的 commit。目前設定未知。
3. **GitHub**：`main` 加上分支保護，要求 `verify`、`e2e`、`e2e-workers`、`containers`、`dependencies`、`secrets` 通過。

## 合併方式
將整合分支 `release/sec-cloudflare` 以**一個 PR** 合併到 `main`（使用 merge commit，保留各階段紀錄）。
不建議逐一合併各 SEC PR：每次都會觸發建置，且中間版本沒有一起驗證過。

PR 的 base 改為 `main` 後，**必須重新跑完整 CI**，不可沿用先前的結果。

## 上線順序
| # | 步驟 | 確認 | 失敗時 |
|---|---|---|---|
| 1 | 完成 [owner-actions](owner-actions.md) 的 A、B 兩段 | 逐項勾選 | 停止 |
| 2 | 備份並演練還原 | [database-runbook](database-runbook.md) | 停止 |
| 3 | 合併到 `main`（此時不上線） | CI 全過；Vercel 有建置但正式網域未變 | revert 合併 |
| 4 | 套用 migration 到正式庫 | 舊版 API 仍正常（新增欄位，已演練相容） | 失敗的檔案自動回滾，修正後重跑 |
| 4b | 執行 `reconcile`（第一次） | 輸出處理筆數 | 可重複執行；未完成前不要部署 API |
| 5 | Render 部署 API | 啟動紀錄沒有「拒絕啟動」，`/api/v1/payments/options` 正常 | Render 回到前一版 |
| 5b | **立刻**再執行 `reconcile` | 輸出處理筆數 | 可重複執行 |
| 6 | **緊接著** Vercel Promote 前台 | 首頁、商品、登入 | Vercel Instant Rollback |
| 7 | 驗收（下方） | 全部通過 | 依回滾段落 |

`reconcile` 前後各一次的原因：`a1609bd` 不會留下付款紀錄，沒有紀錄的訂單，新版會忽略其付款通知。第一次處理既有訂單，第二次處理部署期間的新訂單。兩次之間漏掉的通知，新版會在建單 15 分鐘後起向綠界查詢補回；上線當天仍請到綠界後台核對。

步驟 5 到 6 之間，舊前台搭配新 API：所有人需要重新登入，部分操作可能失敗，請選離峰時段並連續完成。

## 上線後驗收
- [ ] 首頁、商品、搜尋、購物車；不存在的商品回 404
- [ ] 註冊收信、登入、Google 登入、重設密碼
- [ ] 管理員登入並設定兩步驟驗證，保存復原碼
- [ ] 後台環境資訊：`appEnv`、金流模式、`clientIp` 是自己的公開 IP
- [ ] 結帳選門市、到達付款頁；取消後等逾期，庫存有回補
- [ ] 後台上傳圖片
- [ ] 30 分鐘內沒有 5xx 或 429 異常

## 回滾
- **前台**：Vercel Instant Rollback，或 Promote 前一個部署。
- **API**：Render 重新部署**目前正式運作的版本 `a1609bd`**（不要用沒有上線過的 `b80eadf`）。資料庫欄位保留，不需還原。
- 回滾期間，客人若重新付款後又在舊付款頁完成付款，舊版對不到訂單，須到綠界後台核對。再次升級時同樣前後各跑一次 `reconcile`。
- 退回目前的正式版前，先設 `STOCK_HOLD_MINUTES=0` 並等 40 分鐘（[原因](../security/README.md)）。
- 前台與 API 要一起退，兩者的登入格式不同。
- 只有資料毀損才還原資料庫：還原會遺失備份後的訂單，且金流商已收的款項不會跟著消失，須逐筆核對。

## 之後才做 Cloudflare 切換
先在 Vercel 上穩定運作，再依[檢查表](../cloudflare/05-cutover-checklist.md)換主機。不要在同一天同時更換程式版本與主機，否則出問題時難以判斷原因。
