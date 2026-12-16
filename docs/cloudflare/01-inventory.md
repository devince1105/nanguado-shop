# CF-0 現況盤點（2026-12-15，唯讀）

> 記錄安全強化前的 `main`。文中的既有問題與「Worker 不需要任何密鑰」「沒有 Middleware」已改變，最新結果見 [07-integration-results.md](07-integration-results.md)。

## Git

- `main` 與 `origin/main` 同為 `b80eadf`。沒有分支保護，合併到 `main` 會自動部署 Vercel 正式站。
- 同時進行中：`sec/*` 資安分支（另一個 worktree）。
- 主要 checkout 有站主未提交的檔案，本工作未碰觸。

## 部署現況

| 服務 | 看到的狀態 | 取得方式 |
|---|---|---|
| Vercel | 專案 `nanguado-shop-web`，**Hobby** 方案，root `apps/web`，Node 24，函式在 `iad1`，Fluid 開啟，Speed Insights 開啟，無 cron。網域 `shop.nanguado.com`。預覽網址有 Vercel 登入保護 | Vercel CLI |
| Vercel 正式部署 | 最近一次成功是 `0a93730`。`b80eadf` 顯示 CANCELED；兩者之間 `apps/web` 沒有差異，線上前台內容等同 `main` | Vercel CLI、git diff |
| Render | `nanguado-shop-api.onrender.com` 有回應，區域 GCP us-west1，前面是 Cloudflare | 公開 HTTP、DNS |
| R2 | bucket `nanguado-shop`，APAC，11 個物件、15.8 MB。用 `r2.dev` 公開網址，**沒有自訂網域**，沒有 CORS 規則 | Wrangler |
| DNS | `nanguado.com` 已在 Cloudflare；`shop` 以 CNAME 指向 Vercel | dig |
| Cloudflare | 帳號已登入，**Workers Free** 方案 | Wrangler |

**評估當時看不到的部分**（方案與部署版本後來已確認，見[發布流程](../release/README.md)）：Render 的方案、環境變數、記憶體與部署 commit；Neon 的方案、用量、分支與備份設定（沒有 CLI 登入，也沒有使用本機 `.env` 的連線字串）；Vercel 的實際用量；Google OAuth、ECPay、Resend 後台。

## 環境變數名稱（不含值）

- Vercel production + preview：`NEXT_PUBLIC_API_URL`、`NEXT_PUBLIC_GOOGLE_CLIENT_ID`、`SMTP_HOST`、`SMTP_PORT`、`SMTP_USER`、`SMTP_PASS`、`SMTP_FROM`
- 前台程式只讀前兩個。`SMTP_*` 在 Vercel 上沒有用途，建議站主移除。搬到 Workers 時只需要前兩個，且都是公開值，**Worker 不需要任何密鑰**。
- API 使用的名稱見 `.env.example`。Render 上實際設了哪些，這次看不到。

## Next.js 使用情況

| 項目 | 現況 |
|---|---|
| 渲染 | 24 個路由**全部動態 SSR**。根 layout 以 `no-store` 抓網站設定，所以連 `/cart`、`/admin` 也是動態 |
| SSG / ISR / revalidate | 無 |
| Middleware / Route Handler / Server Action | 無 |
| `next/image` | 有使用，但 `unoptimized: true`，不需要 Cloudflare Images |
| `next/font` | 無，用系統字型 |
| Node API | 無直接使用 |
| Vercel 專用套件、`vercel.json` | 無 |
| 共用套件 | `apps/web` 不依賴 `packages/*` |
| robots / sitemap / canonical / favicon | 都沒有，正式站同樣回 404 |

## 登入與跨網域

- 登入 token 存在 localStorage，以 `Authorization` header 直接送到 API。前台主機看不到 token，也沒有登入 cookie。
- SSR 只抓公開資料（設定、橫幅、分類、商品、內容頁）。會員、訂單、後台資料都由瀏覽器直接向 API 取得。
- CORS 白名單是 `http://localhost:3000` 加上 `WEB_BASE_URL`。
- Google 登入用 Google Identity Services 的彈出視窗，沒有 redirect URI；要在 Google 後台登錄的是**網頁來源**。

## 金流與物流：哪些會碰到前台網址

| 流程 | 目的地 | 換主機的影響 |
|---|---|---|
| ECPay `ReturnURL` | API `/api/v1/ecpay/callback` | 無 |
| ECPay 物流 `ServerReplyURL` | API `/api/v1/ecpay/logistics-status` | 無 |
| ECPay `ClientBackURL` | 前台 `/orders/:id/success`，由 `WEB_BASE_URL` 組成 | 網域不變就無影響 |
| 超商地圖 | 彈出視窗 → ECPay → API 回傳頁 → `postMessage` 給前台，目標為 `WEB_BASE_URL` | 網域不變就無影響 |
| 未來 NewebPay `NotifyURL` | 應指向 API | 無 |
| 未來 NewebPay `ReturnURL` | 瀏覽器會以 **POST** 導回，Next 頁面只接受 GET | 應指向 API，再由 API 302 到前台。換不換主機都一樣 |

**`WEB_BASE_URL` 不能用逗號放兩個網域。** CORS 支援逗號，但 `ClientBackURL` 與 `postMessage` 直接拿整串字使用，放兩個值會同時弄壞付款返回與超商選店。測試網域要先把這兩個用途拆成不同變數。

## 盤點時發現、與搬遷無關的既有問題

1. **超商選店在瀏覽器收不到門市**。API 回應帶 `Cross-Origin-Opener-Policy: same-origin`，彈出視窗因此失去 `window.opener`。本機重現；移除該 header 後正常。正式 API 也帶同一個 header。
2. 前台的超商地圖網址、`MerchantID` 與後端的發票網址寫死為 ECPay **測試環境**。
3. 不存在的商品回 HTTP 200（頁面標 `noindex`），在 Vercel 與 Workers 上相同。
4. R2 使用 `r2.dev`，Cloudflare 說明該網址有限速、不適合正式環境。
