# 前台伺服器金鑰（SSR_API_KEY）

前台伺服器代所有訪客讀取商品，來源 IP 很少，容易觸發 API 的 IP 限流。此金鑰讓 API 辨識自家前台並給較高的讀取額度。

| 要求 | 驗證 |
|---|---|
| 只提高公開資料端點的額度：商品、分類、內容頁、橫幅、商店設定 | `storefront-limit.test.ts`；端點以 `@StorefrontRead()` 逐一標記 |
| 認證、訂單、金流、後台端點不受影響 | 同上 |
| 金鑰錯誤、缺少、重複，或請求帶有登入資訊時，與一般訪客相同 | 同上 |
| HTML、RSC、瀏覽器 JS 不含金鑰，且不提供 source map | `e2e/tests/shop.spec.ts` |
| 缺少時阻擋部署；API 不接受時前台留下錯誤紀錄 | `config.test.ts`、`handler.test.mjs`、`api.test.ts` |
| log 不含金鑰 | `storefront-limit.test.ts` |
| 前台不跟隨轉址，不會把金鑰送到其他網域；未加密的連線不送金鑰 | `e2e/api-errors` |
| 使用者自填的 IP 標頭不影響限流 | `storefront-limit.test.ts`；`CLIENT_IP_HEADER` 拒絕已知不可信的標頭 |

分類、內容頁、橫幅與商店設定也列入，因為每個商品頁都需要這些資料，否則店名與選單仍會失效。

## 各環境的訪客 IP
| 環境 | 前台伺服器 → API | 瀏覽器 → API |
|---|---|---|
| Vercel | 共用出口 IP，需要金鑰 | 訪客真實 IP |
| Cloudflare Workers | 所有 Workers 客戶共用同一位址，**不可把該位址加入白名單**，需要金鑰 | 訪客真實 IP |
| Render | — | 依 `trust proxy` 或 `CLIENT_IP_HEADER`；部署後須以後台環境資訊確認 |

## 頁面狀態碼
| API 回應 | 頁面 |
|---|---|
| 404 / 400 | 404，`noindex`，顯示「找不到這個頁面」 |
| 429 / 5xx / 無法連線 | 500，顯示「頁面暫時無法載入」；搜尋引擎會稍後再來，不會移除商品 |
| 首頁的單一區塊失敗 | 200，只有該區塊顯示提示 |

Next.js 頁面無法自行回傳 503，因此以 500 表示暫時性錯誤。為了回傳正確狀態碼，商品與分類頁不再使用載入骨架。

輪替與撤銷步驟見[環境清單](environment-inventory.md)。
