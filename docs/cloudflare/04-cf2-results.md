# CF-2 驗證結果（2026-12-15）

> **歷史紀錄**：以安全強化前的程式量測，不代表目前版本。限流、CSP、超商選店等結果已改變，最新結果見 [08-live-acceptance.md](08-live-acceptance.md) 與 [07-integration-results.md](07-integration-results.md)。
> 下方標為 PASS 但 07 未列出的項目（例如搜尋、電子發票、效能），尚未以整合版本重測。

## 測試環境

- **本機**：Workers runtime（workerd，Wrangler 4.173.1）＋本 repo 的 API ＋本機 PostgreSQL 17 假資料。只用 ECPay 公開測試金鑰。
- 本機 API 有測試用轉接：Neon HTTP 協定轉到本機 PostgreSQL、R2 以本機假物件儲存代替、郵件送到本機收信程式。除標明「限流」的項目外，也替每個請求換 IP 以避開限流。以上都不在 repo 內。
- **線上測試站**：workers.dev，帳密保護加 noindex，只以 SSR 讀取正式 API 的公開商品資料，沒有登入或寫入。測完已刪除。
- 瀏覽器：Chrome，桌面 1280×900 與手機 375×812。

## 結果

| 項目 | 結果 | 依據 |
|---|---|---|
| 首頁、分類、排序、商品頁 | PASS | Workers 與 Node 版的頁面文字一致；首頁因串流分段不同，以瀏覽器確認 |
| 搜尋 | PASS | 搜尋「黑熊」出現對應商品 |
| 購物車、登入後合併 | PASS | 訪客加入 2 件，註冊後會員購物車仍為 2 件 |
| 結帳需登入 | PASS | 未登入導向登入頁，登入後回到結帳 |
| 註冊、登入、登出、重設密碼 | PASS | 驗證碼取自測試信；舊密碼 401、新密碼成功；登出後 token 已清除 |
| Google 登入 | **BLOCKED** | 需要測試用 OAuth Client 與登錄來源 |
| 會員中心、訂單 | PASS | 本人看得到；訪客與其他會員看不到，API 回 404 |
| 後台 10 個頁面 | PASS | 全部載入，API 無錯誤 |
| 後台權限 | PASS | 一般會員被導回首頁且 API 403；無 token 401；管理員降級後舊 token 立即 403 |
| 後台上傳圖片 | PASS（限前台流程） | 上傳後圖片顯示於媒體庫 |
| R2 正式 bucket 上傳 | **BLOCKED** | 需要測試 bucket 與金鑰，未碰正式 bucket |
| R2 圖片讀取 | PASS | 線上測試站桌面與手機都沒有破圖 |
| ECPay 付款頁 | PASS | 結帳與「前往付款」都到達測試收銀台，金額正確 |
| ECPay 刷卡完成、返回商店 | **BLOCKED** | 測試收銀台的刷卡表單未能由自動化完成，需人工做一次 |
| ECPay 付款通知 | PASS（模擬） | 錯誤簽章被拒；正確簽章後訂單轉已付款；重送回 `1\|OK`。ECPay 無法連到本機，所以通知是自行簽章送出 |
| ECPay 電子發票 | PASS | 測試環境開立成功，訂單有發票號碼 |
| 超商選店 | **FAIL（既有問題）** | API 的 `Cross-Origin-Opener-Policy` 擋住回傳，與主機無關。測試中移除該 header 後，實際走完 ECPay 測試地圖並成功帶回 |
| 超商取貨付款建單 | PASS（同上條件） | ECPay 測試物流回傳物流編號 |
| 測試信 | PASS | 註冊、重設密碼、付款成功信都收到。Resend 未測 |
| CORS | PASS | 只允許設定的來源，其他來源沒有 CORS header |
| Cookie / CSRF | NOT APPLICABLE | 前台沒有登入 cookie。若資安分支改用 cookie 需重測 |
| CSP 與安全標頭 | **FAIL（尚未實作）** | 前台目前沒有這些標頭，由 `sec/*` 分支處理。已確認 `next.config.ts` 的 `headers()` 在 Workers 對頁面有效，**對靜態檔無效**，靜態檔要寫在 `public/_headers` |
| SEO：標題、描述 | PASS | 與 Node 版一致 |
| SEO：canonical、sitemap、robots | **FAIL（既有問題）** | 正式站也沒有 |
| 手機與桌面版面 | PASS | 手機 5 頁無水平溢出，選單可開 |
| 測試站保護 | PASS | 未設密鑰 503；無帳密 401（含靜態檔）；都有 noindex |
| API 限流下的 SSR | **FAIL，切換前必修** | 見下節 |
| Vercel build | PASS | `next build` 與型別檢查通過 |

## 快取隔離

**PASS。** 前台主機不會拿到會員資料，也沒有任何共用快取。

- 管理員、兩位會員、訪客交錯請求購物車、結帳、會員、訂單、後台頁面（HTML 與 RSC）共 **240 次**，沒有任何回應含 Email、電話、訂單編號、會員 ID 或 token。
- 240 次都是 `private, no-cache, no-store`，沒有快取命中。
- 修改商品價格後，下一次請求立即看到新價格。
- OpenNext 產物沒有呼叫 Cloudflare Cache API，也沒有設定 incremental cache。
- 唯一可長期快取的是檔名含雜湊的 `/_next/static/*`。

限制：以上在本機 runtime 量測。切到正式網域後，Cloudflare 的 Cache Rules 仍可能另外快取頁面，檢查表已列入。

## 限流問題（切換前必修）

API 每個 IP、每個端點每分鐘 60 次。在 Workers 上，所有訪客的 SSR 都從同一個位址連到 API（實測 `2a06:98c0:3600::103`，[Cloudflare 文件](https://developers.cloudflare.com/fundamentals/reference/http-headers/)亦有說明）。

本機重現：一分鐘內開 75 次商品頁，後 **17 次變成「商品不存在」**，HTTP 仍是 200 並帶 `noindex`；商品列表則顯示「沒有商品」。前台把所有 API 錯誤都當成查無資料，所以不會有錯誤訊息。若搜尋引擎剛好此時來訪，商品可能被移出索引。

建議由 API 端處理，兩項都做：

1. SSR 帶一組只有伺服器知道的密鑰，API 驗證後套用較高的限額。
2. 前台把 429 與 5xx 當成錯誤，不要當成 404。

## 效能

線上測試站每頁 6 次，從台灣連線，TTFB 中位數：

| 頁面 | Vercel 正式站 | Workers 測試站 |
|---|---|---|
| 首頁 | 0.61 秒 | 0.72 秒 |
| 商品列表 | 0.57 秒 | 0.76 秒 |
| 購物車 | 0.60 秒 | 0.70 秒 |
| 後台 | 0.32 秒 | 0.51 秒 |

Workers 慢 0.1–0.2 秒。測試時 workers.dev 的連線進到洛杉磯節點；正式網域可能走不同節點，**要以正式網域重測**，現在不能宣稱會變快。

| 指標 | 數值 |
|---|---|
| Worker 大小 | 5.8 MB，壓縮後 1.1 MB（上限 64 MB） |
| 啟動時間 | 102–137 ms（上限 1 秒） |
| 冷啟動時的請求 CPU | 約 161–168 ms |
| 一般請求 CPU 中位數 | 首頁 28、商品列表 23、購物車 14、後台 10 ms |
| 記憶體 | 線上未量測。本機 workerd 約 420 MB，含開發工具，不能對照 128 MB 上限。本機 200 次、20 併發無錯誤 |
