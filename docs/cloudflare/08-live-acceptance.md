# 真實 Workers 驗收（2026-12-16）

整合版本（SEC-0～SEC-10、藍新、Workers）部署到受帳密保護的 `workers.dev` 測試站，以真實 Chrome 執行。

**方法**：頁面、標頭與 CSP 來自真實 Workers。瀏覽器呼叫的 API 全部改送本機測試 API 與假資料，金流與地圖頁以假頁面取代。測試站只讀取正式 API 的公開商品，沒有寫入任何線上環境。

## CF-2 重新驗證
| 項目 | 結果 |
|---|---|
| 沒有或錯誤的帳密 | PASS：頁面、`robots.txt`、靜態檔都回 401 與 `noindex` |
| 每次請求的 nonce 不同 | PASS：同時請求 6 種頁面共 60 次，沒有重複 |
| CSP 標頭與 HTML 的 nonce 一致 | PASS：60 次的所有腳本都相符 |
| SSR 快取重複使用 nonce | PASS：沒有設定任何頁面快取，回應皆為 `no-store`，沒有快取命中 |
| 靜態檔安全標頭 | PASS：`nosniff`、HSTS；沒有 source map |
| CSP 沒有放寬 | PASS：`script-src` 不含 `unsafe-inline`、`unsafe-eval` |
| 登入、購物車、結帳、選門市彈窗 | PASS，沒有 CSP 違規 |
| 藍新：跨站付款表單、ReturnURL、偽造與重複通知 | PASS：返回不等於付款；偽造簽章回 400；重送只入帳一次 |
| 綠界：跨站付款表單 | PASS |
| Google 登入按鈕 | PASS：官方腳本與按鈕可載入，沒有 CSP 違規。**實際登入仍為 BLOCKED** |
| 金鑰外洩 | PASS：檢查 37 個 HTML、RSC、JS 回應 |
| 缺少 `SSR_API_KEY` | PASS：Wrangler 拒絕部署 |
| 金鑰未被 API 接受 | PASS：正式 API 尚未更新，Worker 紀錄出現明確錯誤 |
| 穩定性 | PASS：374 次請求沒有例外或超限 |
| Worker 回滾 | PASS：部署第二版後回滾，約 2 秒恢復原版本，密鑰保留 |

併入藍新沙箱修正（`d156e8a`）後已重新部署，藍新與綠界各 6 項再次全部通過。下方效能數據來自併入前的版本。

## 效能
各頁連續 12 次，從台灣量測，已扣除連線時間。Vercel 為**目前的正式版**，不含安全強化，因此只供參考。

| 頁面 | Workers 中位數 | Vercel 中位數 |
|---|---|---|
| 首頁 | 408 ms | 590 ms |
| 商品列表 | 448 ms | 533 ms |
| 商品頁 | 601 ms | 530 ms |
| 內容頁 | 444 ms | 560 ms |
| 購物車 | 386 ms | 531 ms |

CPU（249 次頁面請求，含冷啟動）：中位數 22 ms、平均 51 ms、第 90 百分位 144 ms、最高 356 ms。80% 超過免費方案的 10 ms 上限；少量測試沒有被擋，但正式環境**必須使用 Workers Paid**。
「狀態碼與站內瀏覽」測試有一次花了 35.7 秒，其他兩次約 9–10 秒。Worker 紀錄中單一請求最長 1.7 秒，所以時間不是花在 Worker；**原因未查明**，正式切換前的驗收須再觀察。

`production` 設定的 `limits.cpu_ms` 在免費方案無法部署，須先升級。

## 藍新驗收項目
| 要求 | 狀態 | 依據 |
|---|---|---|
| MPG 付款、NotifyURL、ReturnURL | PASS（模擬） | `newebpay.test.ts`、`e2e/newebpay`、`e2e/live` |
| 交易查詢、查詢額度與鎖定 | PASS（模擬） | `newebpay.test.ts`「查詢與額度」 |
| 通知簽章 | PASS | 官方向量；簽章或商店不符回 400 |
| 重複通知與冪等 | PASS | 重送、並行、同編號第二筆收款 |
| 失敗、逾期、取消、退款 | PASS（模擬） | 同上「訂單頁付款狀態」「信用卡退款」 |
| CSP 與跨站表單 | PASS | 真實 Workers |
| 測試與正式金鑰隔離 | PASS | 測試環境不可連正式端點；正式收款須兩個開關 |
| 沙箱：刷卡、ATM 取號與入帳、當天全額退款、兩台裝置付同一訂單 | PASS（沙箱） | 2026-12-16，由藍新開發 session 執行，[紀錄](../newebpay-staging.md) |
| 沙箱：請款後部分退款、ATM 逾期取消 | **待驗證** | 最快 12-17、12-18 |
| 沙箱：通知遺失後補入帳、退款中斷 | **未驗證** | 目前只有模擬測試 |
| 沙箱：授權失敗後重新付款 | **無法測試** | 沙箱無法產生授權失敗，是否接受由 owner 決定 |

沙箱驗收使用藍新分支 `d156e8a` 與 Vercel 預覽站，**不是整合版本，也不是 Workers**。整合版本部署到 staging 後，須再做一次刷卡、ATM 與退款。

**金流啟用狀態**：程式保留綠界與藍新兩個 adapter。新訂單由 `PAYMENT_PROVIDER` 決定，未設定時為綠界；藍新預設停用。舊交易一律回到原供應商查詢與退款，因此兩者都納入回歸測試。超商物流仍使用綠界。

## 重新執行
```bash
cd apps/web
NEXT_PUBLIC_API_URL=<API 網址> NEXT_PUBLIC_GOOGLE_CLIENT_ID=<測試用> pnpm cf:build
npx wrangler deploy --env poc --secrets-file <檔案>   # 內含 SSR_API_KEY 與 POC_BASIC_AUTH，不可放進 repo
cd ../..
LIVE_URL=https://<測試站> LIVE_AUTH=<帳號:密碼> pnpm --filter @repo/e2e live
LIVE_PROVIDER=ecpay LIVE_URL=https://<測試站> LIVE_AUTH=<帳號:密碼> pnpm --filter @repo/e2e live
```
需要本機 PostgreSQL 與已建置的 API。建置的 API 不是正式網址時，另設 `LIVE_API`。
