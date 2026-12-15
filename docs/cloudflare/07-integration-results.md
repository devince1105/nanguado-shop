# 整合驗證：安全強化 + Workers（2026-12-15）

分支 `release/sec-cloudflare`，包含 SEC-0～SEC-10 與 Workers 設定。OpenNext 1.20.20、Wrangler 4.171.1（PoC 使用的版本發布未滿 7 天，依供應鏈規則改用較早版本）。

## 結果
同一套端對端測試在 Node 與 Workers 執行環境各跑一次，**兩邊都是 27/27 通過**。CI 的 `e2e-workers` 會持續執行。

| 項目 | 結果 |
|---|---|
| 瀏覽、購物車、結帳、付款通知、貨到付款、選門市回傳 | PASS，綠界頁面以假頁面取代 |
| 會員登入、後台兩步驟驗證 | PASS |
| CSP nonce、安全標頭 | PASS，測試期間沒有違規 |
| CORS | PASS，網域不變 |
| CSRF、Cookie | 不適用：登入憑證以 `Authorization` 傳送，不使用 Cookie |
| 快取隔離 | PASS，兩位會員與訪客的回應互不混雜，個人頁為 `private, no-store` |
| `SSR_API_KEY` 不外洩 | PASS，檢查 HTML、RSC、JS、source map |
| 404／429／503 | PASS，不存在回 404，API 故障回 500 |
| canonical、sitemap、robots | PASS，原本都沒有，這次新增 |

## 修正的問題：腳本載入順序造成整頁重繪
Workers 上約 6% 的載入出現 React #418（Node 約 0.5%）。頁面會重繪一次，資料不受影響。
原因是 Next 15.5 內建的 React 缺少官方修正，並非 Workers 本身的問題，Vercel 上同樣會發生。已收錄官方修正並加入回歸測試，見[套件補丁](../security/supply-chain.md)。

## 上線前仍須實測（BLOCKED）
需要 staging 網域與測試憑證：Google 登入、測試卡完整付款與真實通知、退款、R2 上傳、寄信、正式網域的 TTFB 與記憶體用量。

## 限制與成本
- 免費方案每次請求上限 10 ms CPU，實測一般頁面 10–28 ms，**需要 Workers Paid**（每月 US$5 起，見[成本](03-cost.md)）。
- `production` 環境設定每次請求最多 1,000 ms CPU，避免異常時費用失控。冷啟動實測約 165 ms。
- `production` 環境未綁定網域，也關閉 workers.dev；誤執行部署也不會對外公開。
