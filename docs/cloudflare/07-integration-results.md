# 整合驗證：安全強化 + Workers（2026-12-15）

分支 `release/sec-cloudflare`，包含 SEC-0～SEC-10、藍新與 Workers 設定。真實 Workers 的驗收見 [08-live-acceptance.md](08-live-acceptance.md)。OpenNext 1.20.20、Wrangler 4.171.1（PoC 使用的版本發布未滿 7 天，依供應鏈規則改用較早版本）。

## 結果
同一套端對端測試在 Node 與 Workers 執行環境各跑一次，**兩邊都是 31/31 通過**。CI 的 `e2e-workers` 會持續執行。

| 項目 | 結果 |
|---|---|
| 瀏覽、購物車、結帳、付款通知、貨到付款、選門市回傳 | PASS，綠界頁面以假頁面取代 |
| 會員登入、後台兩步驟驗證 | PASS |
| CSP nonce、安全標頭 | PASS：nonce 每次不同且與所有腳本相符；選門市彈窗與付款表單送出沒有違規。Google 登入按鈕已在真實 Workers 確認可載入 |
| CORS | PASS，網域不變 |
| CSRF、Cookie | 不適用：登入憑證以 `Authorization` 傳送，不使用 Cookie |
| 快取隔離 | PASS，兩位會員與訪客的回應互不混雜，個人頁為 `private, no-store` |
| `SSR_API_KEY` 生效 | PASS，一分鐘內 320 次商品頁請求都正常（一般額度為 300 次） |
| `SSR_API_KEY` 不外洩 | PASS，檢查 HTML、RSC、JS、source map |
| 404／429／503 | PASS，不存在回 404，API 故障回 500 |
| canonical、sitemap、robots | PASS，原本都沒有，這次新增 |

## 修正的問題：腳本載入順序造成整頁重繪
Workers 上約 6% 的載入出現 React #418（Node 約 0.5%）。頁面會重繪一次，資料不受影響。
原因是 Next 15.5 內建的 React 缺少官方修正，並非 Workers 本身的問題，Vercel 上同樣會發生。已收錄官方修正並加入回歸測試，見[套件補丁](../security/supply-chain.md)。

## 上線前仍須實測（BLOCKED）
需要 staging 網域與測試憑證：Google 登入、整合版本的測試卡付款與退款複測（第一輪[沙箱紀錄](../newebpay-staging.md)）、R2 上傳、寄信、正式網域的 TTFB 與記憶體用量。

## `SSR_API_KEY` 設定方式
必須是 Worker 執行期 secret（每個環境各設一次），不可放在建置變數或 `NEXT_PUBLIC_*`。本機預覽放在 `apps/web/.dev.vars`（已被 git 忽略）。

| 情況 | 結果 |
|---|---|
| Workers 缺少 | Wrangler 拒絕部署；執行時缺少則全站回 503 並記錄原因 |
| Vercel 正式部署缺少 | 建置失敗，原本的網站不受影響 |
| 正式 API 缺少 | 拒絕啟動 |
| 兩邊的值不同，或 API 是舊版 | 網站可瀏覽，前台每分鐘記錄一次 `SSR_API_KEY 未被 API 接受` |

部署後請確認前台紀錄沒有這項錯誤。

## 限制與成本
- 免費方案每次請求上限 10 ms CPU，真實 Workers 中位數 22 ms，**需要 Workers Paid**（每月 US$5 起，見[成本](03-cost.md)）。
- `production` 環境設定每次請求最多 1,000 ms CPU，避免異常時費用失控。冷啟動實測約 165 ms。
- `production` 環境未綁定網域，也關閉 workers.dev；誤執行部署也不會對外公開。
