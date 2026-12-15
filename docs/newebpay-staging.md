# 藍新沙箱 Staging

狀態（2026-12-15）：**尚未建立**。需要 owner 建立免費資源並輸入測試商店金鑰；完成前不會有實際交易證據。

## 1. 資源盤點
| 服務 | 現況 | 可否重用 |
|---|---|---|
| Render | 正式 API 為 Starter 付費方案，不會休眠，部署版本為 `a1609bd`（2026-07-20，落後 `main`） | 不可：正式 API 連接正式資料庫 |
| Vercel | 每個分支已有預覽站，須登入 Vercel 才能開啟 | **可以**，但須先改 API 網址（見下） |
| Neon | 正式專案 `nanguado-shop` 為 Launch 方案，依用量計費 | 不可重用資料庫：在同一帳號另建專案 |
| Cloudflare | Workers 測試站只有前台 | 不需要 |

**注意：Vercel 的 Preview 與 Production 共用同一個 `NEXT_PUBLIC_API_URL`，預覽站目前會連到正式 API。** 必須先為 staging 分支設定專用值。

## 2. 方案與費用
| 方案 | 月費 | 說明 |
|---|---|---|
| **A. 同一個 Render workspace 的免費服務 + 同一個 Neon 帳號的新專案 + Vercel 預覽站（owner 選定）** | 依 Neon 用量，運算每小時約 $0.03 | 閒置 15 分鐘休眠，喚醒約 1 分鐘；驗收前先開啟一次 API |
| B. Render 付費服務 | 約 $7 | 不休眠；可測試真實的通知時間 |
| C. 本機 API + 臨時通道 | $0 | 會把本機服務公開到網路，只適合短時間除錯 |

- staging 可與正式 API 放在同一個 workspace：每月 750 小時用完時只會暫停免費服務，正式 API 是付費方案，不受影響。
- Neon 運算以 0.25 CU、每 CU 小時 $0.106 估算，啟用 20 小時約 $0.5，儲存另計。上限設為 0.25 CU 並保留閒置自動暫停；驗收結束後暫停 Render 測試服務，避免持續喚醒資料庫。
- 不要從正式庫建立 Neon 分支：分支會複製真實客人資料。
- Render 免費服務不能使用 SMTP 的 25、465、587 port，寄信請用 `RESEND_API_KEY`。

來源：[Render 免費方案](https://render.com/docs/free)、[Neon 免費方案](https://neon.com/faqs/free-plan-limits-and-quotas)、[Vercel 部署保護](https://vercel.com/docs/deployment-protection)。

## 3. 建立步驟（owner）
1. **藍新測試平台**（`cwww.newebpay.com`）：註冊測試會員與測試商店，啟用信用卡一次付清與 ATM。這組代號與金鑰和正式商店不同。
2. **Neon**：建立新專案 `nanguado-staging`，區域選 Singapore。按 Connect，關閉 Connection pooling，複製連線字串。
3. **資料庫**：在 repo 根目錄執行下列程式，依提示貼上連線字串並設定管理員。只接受空資料庫，並會拒絕正式庫。密碼至少 14 字元，不可與正式站相同。
   ```bash
   ./deploy/setup-staging-db.sh
   ```
4. **Render**：使用能存取 `devince1105/nanguado-shop` 的帳號，也就是正式 API 所在的 workspace。選 New > Blueprint，連接 repo，分支選 `feat/newebpay-4-docs`，Blueprint Path 填 `deploy/render.staging.yaml`，再輸入下表的值。
5. **Vercel**：新增 `NEXT_PUBLIC_API_URL`，環境只選 Preview 並指定分支 `feat/newebpay-4-docs`，值為 staging API 網址，再重新部署該分支。
6. 回到 Render，將 `WEB_BASE_URL` 設為該分支的固定預覽網址並重新部署。

### 需要輸入的環境變數
| 變數 | 值 |
|---|---|
| `DATABASE_URL` | staging 專用資料庫 |
| `API_BASE_URL` | `https://nanguado-shop-api-staging.onrender.com`（以 Render 實際分配的網址為準） |
| `WEB_BASE_URL` | Vercel 分支預覽網址，只能填一個 |
| `NEWEBPAY_MERCHANT_ID`、`NEWEBPAY_HASH_KEY`、`NEWEBPAY_HASH_IV` | **測試**商店 |
| `RESEND_API_KEY`、`SMTP_FROM` | 收註冊信與管理員驗證碼 |
| `ADMIN_ALERT_EMAIL` | 收付款異常通知 |

其餘由 Blueprint 設定，不必輸入。**不可設定** `NEWEBPAY_PRODUCTION_ENABLED`。

程式的防護：`staging` 不接受正式模式；沙箱模式若連到正式庫，藍新會自動停用。

## 4. 沙箱網址
| 欄位 | 網址 |
|---|---|
| NotifyURL | `https://nanguado-shop-api-staging.onrender.com/api/v1/payments/newebpay/notify` |
| ReturnURL | `https://nanguado-shop-api-staging.onrender.com/api/v1/payments/newebpay/return` |
| CustomerURL | `https://nanguado-shop-api-staging.onrender.com/api/v1/payments/newebpay/customer` |
| ClientBackURL | `<Vercel 分支預覽網址>/member/orders` |

前三項由 `API_BASE_URL` 自動產生並隨每筆交易送出；ClientBackURL 會改為該筆訂單頁。

## 5. 開始前檢查
```bash
API=https://nanguado-shop-api-staging.onrender.com
curl -s $API/api/v1/payments/options
curl -s -o /dev/null -w '%{http_code}\n' -X POST $API/api/v1/payments/newebpay/notify
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' $API/api/v1/payments/newebpay/return
```
預期：列出信用卡與 ATM；`400`；`303` 並導向 staging 前台。
再以管理員登入後台，橫幅應顯示「開發環境」，資料庫名稱不是正式庫。

## 6. 驗收紀錄
基本 9 項與額外 7 項的操作方式見[操作手冊](newebpay-runbook.md)第 3 節。「模擬」指以本機 PostgreSQL 與模擬的藍新回應測試，不等於沙箱結果。

| # | 項目 | 模擬 | 沙箱 | 日期／訂單編號 |
|---|---|---|---|---|
| 1 | 信用卡付款 | PASS | BLOCKED | |
| 2 | 返回商店後重新付款 | PASS | BLOCKED | |
| 3 | 授權失敗 | PASS | BLOCKED | |
| 4 | ATM 取號 | PASS | BLOCKED | |
| 5 | ATM 入帳 | PASS | BLOCKED | |
| 6 | 通知遺失後補入帳 | PASS | BLOCKED | |
| 7 | 當天全額退款 | PASS | BLOCKED | |
| 8 | 請款後部分退款 | PASS | BLOCKED | |
| 9 | 對帳 | PASS | BLOCKED | |
| 10 | 新舊付款頁同時送出 | PASS | BLOCKED | |
| 11 | 兩組編號都付款 | PASS | 不易重現 | |
| 12 | 逾期取消後才收到通知 | PASS | BLOCKED | |
| 13 | 查詢遭鎖定 | PASS | 不執行 | 會停用測試商店查詢 4 小時 |
| 14 | 退款中斷 | PASS | BLOCKED | |
| 15 | 付款期間重啟 API | 部分 | BLOCKED | 以中斷後的資料狀態模擬 |
| 16 | 多個程序同時查詢 | PASS | 不需要 | 3 個程序共 120 次要求，只送出 10 次 |

驗收結束後，暫停 Render staging 服務，保留資料庫與紀錄。
