# 環境變數表

只列名稱，不含任何值。設定錯誤時 API 的行為見[環境盤點](../security/environment-inventory.md)。
狀態：已設定／未設定＝2026-12-15 唯讀確認；**待確認**＝無法從外部看到，請 owner 核對。

## 前台
`NEXT_PUBLIC_*` 在建置時寫入程式，改值後必須重新建置。

| 變數 | 用途 | 必要 | Vercel | Workers |
|---|---|---|---|---|
| `NEXT_PUBLIC_API_URL` | API 網址 | 是 | 已設定 | 建置環境，未設定 |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | Google 登入（公開值） | 使用時 | 已設定 | 建置環境，未設定 |
| `NEXT_PUBLIC_SITE_URL` | canonical 與 sitemap 網域 | 否，預設正式網域 | 不需要 | 測試網域才需要 |
| `SITE_ENV` | 測試站設 `staging`：顯示橫幅並禁止收錄 | 正式站**不可設定** | 未設定 | 不需要（測試站本身即不收錄） |
| `SSR_API_KEY` | 商品讀取的較高額度 | **是**，缺少時無法部署正式站 | **未設定** | Worker secret，未設定 |
| `SMTP_*` | 前台不使用 | — | 已設定，**請移除** | 不可設定 |

**Vercel 的 Preview 與 Production 目前共用同一個 `NEXT_PUBLIC_API_URL`**，所以每個 PR 的預覽站都會讀取正式 API。
瀏覽器端的登入與下單會被 CORS 擋下，但頁面的商品讀取仍會打到正式站。staging API 已建立，但只有藍新分支的 Preview 已改指向它，其他分支仍待設定；`SSR_API_KEY` 的正式值只設在 Production。

## API（Render）
| 變數 | 用途 | 必要 | 狀態 |
|---|---|---|---|
| `NODE_ENV` | 須為 `production` | 是 | 待確認 |
| `APP_ENV` | 正式站設 `production`，staging 設 `staging` | **是**：Render 使用 Node runtime，不會套用 Dockerfile 的設定；兩者都沒設時會當成開發環境並使用沙箱金流 | 待確認 |
| `DATABASE_URL` | Neon | 是 | 待確認 |
| `DATABASE_POOL_MAX` | 連線數上限 | 否 | 選用 |
| `JWT_SECRET` | 32 字元以上亂數 | 是 | 待確認 |
| `API_BASE_URL` | 金流與物流通知網址，https | 是 | 待確認 |
| `WEB_BASE_URL` | CORS、付款返回、選門市，https，只能填一個 | 是 | 待確認 |
| `SSR_API_KEY` | 與前台相同；輪替時可填新舊兩把 | **是**，缺少時拒絕啟動 | 未設定（新變數） |
| `CLIENT_IP_HEADER` | 真實 IP 標頭 | 視部署後檢查結果 | 未設定（新變數） |
| `AUTH_CODE_GLOBAL_HOURLY_LIMIT` | 每小時驗證信總量 | 否 | 選用 |
| `GOOGLE_CLIENT_ID` | Google 登入 | 使用時 | 待確認 |
| `RESEND_API_KEY`、`SMTP_FROM` | 寄信 | 是 | 待確認 |
| `SMTP_HOST/PORT/USER/PASS` | Resend 以外的寄信方式 | 擇一 | 待確認 |
| `R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`、`R2_BUCKET`、`R2_PUBLIC_URL` | 圖片 | 上傳時 | 待確認 |

### 金流、物流、發票（各自獨立）
| 變數 | 用途 | 必要 | 狀態 |
|---|---|---|---|
| `PAYMENT_PROVIDER` | 新訂單使用的金流；既有交易仍用原供應商 | 否，預設綠界 | 選用 |
| `ECPAY_MODE`、`ECPAY_MERCHANT_ID`、`ECPAY_HASH_KEY`、`ECPAY_HASH_IV` | 綠界金流 | 線上付款 | 待確認 |
| `ECPAY_LOGISTICS_MODE/MERCHANT_ID/HASH_KEY/HASH_IV` | 綠界物流 | 超商取貨 | 待確認 |
| `LOGISTICS_SENDER_NAME`、`LOGISTICS_SENDER_PHONE` | 寄件人 | 超商取貨 | 未設定（新變數） |
| `INVOICE_ENABLED`、`ECPAY_INVOICE_*` | 電子發票 | 目前停用 | 不設定 |
| `NEWEBPAY_*` | 藍新，各項定義見[操作手冊](../newebpay-runbook.md) | 正式收款核准前不需要 | 不設定；`NEWEBPAY_PRODUCTION_ENABLED` 須 owner 核准 |
| `ADMIN_ALERT_EMAIL` | 付款異常通知收件人 | 建議 | 待確認；未設定時只在後台顯示 |
| `ECPAY_ACTION_URL`、`ECPAY_LOGISTICS_ACTION_URL` | 已停用 | — | 如有請移除 |

### 商業規則與保存期限
有預設值，不設定也可運作：`STOCK_HOLD_MINUTES`、`UNPAID_MAX_OPEN_ORDERS`、`ORDER_MAX_PER_HOUR`、`COD_MAX_AMOUNT`、`COD_MAX_OPEN_ORDERS`、`COD_MAX_UNCOLLECTED`、`AUDIT_LOG_RETENTION_DAYS`、`ORDER_PII_RETENTION_DAYS`。說明見 [ADR 0003](../adr/0003-inventory-and-cod-policy.md)。

## 只在執行指令時使用（不可放在 Render 或 Vercel）
`CONFIRM_DB_HOST`、`ADMIN_EMAIL`、`ADMIN_PASSWORD`、`ALLOW_PROD_SEED`。

## 設定順序
先設 `SSR_API_KEY`（兩邊相同），再設 `CLIENT_IP_HEADER`。順序相反時，所有訪客會共用前台伺服器的額度，流量高時商品頁會載入失敗。
