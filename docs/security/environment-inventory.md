# 環境盤點與正式環境必要設定

API 啟動時會驗證設定；訊息只含變數名稱，不含值。

| 服務 | 設定位置 | 必要變數 | 不合格時 |
|---|---|---|---|
| API 核心 | Render | `DATABASE_URL`、`JWT_SECRET`（≥32 亂數字元）、`API_BASE_URL`、`WEB_BASE_URL`（https）、`SSR_API_KEY` | **拒絕啟動** |
| 綠界金流 | Render | `ECPAY_MERCHANT_ID/HASH_KEY/HASH_IV` | 停用線上付款 |
| 藍新金流 | Render | `PAYMENT_PROVIDER=newebpay`、`NEWEBPAY_MODE`、`NEWEBPAY_PRODUCTION_ENABLED`、`NEWEBPAY_MERCHANT_ID/HASH_KEY/HASH_IV`、`NEWEBPAY_METHODS` | 預設停用；任一條件不符即停用，不會改用綠界或測試金鑰 |
| 付款異常通知 | Render | `ADMIN_ALERT_EMAIL` | 只在後台顯示，不寄信；格式錯誤則拒絕啟動 |
| 綠界物流 | Render | `ECPAY_LOGISTICS_*`、`LOGISTICS_SENDER_NAME/PHONE` | 停用超商取貨 |
| 商業規則 | Render | `STOCK_HOLD_MINUTES`、`UNPAID_MAX_OPEN_ORDERS`、`ORDER_MAX_PER_HOUR`、`COD_MAX_AMOUNT`、`COD_MAX_OPEN_ORDERS`、`COD_MAX_UNCOLLECTED` | 使用預設值 30 / 3 / 20 / 3000 / 2 / 2（[說明](../adr/0003-inventory-and-cod-policy.md)）；格式錯誤則拒絕啟動 |
| 保存天數 | Render | `AUDIT_LOG_RETENTION_DAYS`、`ORDER_PII_RETENTION_DAYS` | 預設皆 180，最少 90 |
| 綠界發票 | Render | `INVOICE_ENABLED=true`、`ECPAY_INVOICE_*` | 不開立發票 |
| Google 登入 | Render + Vercel | `GOOGLE_CLIENT_ID`、`NEXT_PUBLIC_GOOGLE_CLIENT_ID` | 停用 Google 登入 |
| 寄信 | Render | `RESEND_API_KEY` 或 `SMTP_*` | 不寄信 |
| 圖片 | Render | `R2_*` | 無法上傳 |
| 前台 | Vercel | `NEXT_PUBLIC_API_URL`、`SSR_API_KEY`（與 Render 相同）；**不可放其他後端機密** | 缺少 `SSR_API_KEY` 時無法部署正式站 |
| 測試站標示 | Vercel（僅測試分支） | `SITE_ENV=staging` | 不顯示橫幅，正式站應留空 |

`ECPAY_ACTION_URL`、`ECPAY_LOGISTICS_ACTION_URL` 已不使用：端點由模式決定，避免正式與測試混用。

網站仍在試營運、需要測試金流時，把 Render 的 `APP_ENV` 設為 `staging`；`production` 一律不接受測試商店。

## 客戶端 IP
頻率限制需要真實 IP。預設採用最外層代理提供的位址。部署後以管理員開啟 `GET /api/v1/admin/environment`，確認 `clientIp` 是自己的公開 IP；
若顯示代理的 IP，設定 `CLIENT_IP_HEADER`（例如 `cf-connecting-ip`）。只能使用會被代理覆寫、外部無法自行指定的標頭。

前台伺服器代所有訪客讀取商品，來源 IP 很少。**設定 `CLIENT_IP_HEADER` 前，先在 Render 與 Vercel 設定相同的 `SSR_API_KEY`**，
否則流量高時商品頁會因限流而無法載入。此金鑰只提高商品、分類、內容頁、橫幅與商店設定的讀取額度，不具其他權限。

`SSR_API_KEY` 輪替（不中斷服務）：
1. Render 設為 `新金鑰,舊金鑰` 並重新部署。
2. 前台（Vercel 或 Workers）改為 `新金鑰` 並重新部署。
3. Render 只留 `新金鑰`。

緊急撤銷：在 Render 直接換成新值並重新部署，舊值立即失效；再更新前台。不可留空，否則 API 拒絕啟動。此金鑰不可與 `JWT_SECRET` 相同。
