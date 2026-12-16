# 藍新沙箱 Staging

狀態（2026-12-16）：**已建立，第一輪沙箱驗收完成**。請款後部分退款與 ATM 逾期須等待時間，尚未驗證；結果見[第 6 節](#6-驗收紀錄)。

| 服務 | 位置 | 版本 |
|---|---|---|
| 前台 | [Vercel 分支預覽](https://nanguado-shop-web-git-feat-ne-0b45bf-devinces-projects-841b144d.vercel.app)（需登入 Vercel） | 隨分支自動部署 |
| API | `https://nanguado-shop-api-staging.onrender.com` | `d156e8a`，手動部署 |
| 資料庫 | Neon 專案 `nanguado-staging`（新加坡） | migration 0000–0005 |

## 1. 資源盤點
| 服務 | 現況 | 可否重用 |
|---|---|---|
| Render | 正式 API 為 Starter 付費方案，不會休眠，部署版本為 `a1609bd`（2026-07-20，落後 `main`） | 不可：正式 API 連接正式資料庫 |
| Vercel | 每個分支已有預覽站，須登入 Vercel 才能開啟 | **可以**，但須先改 API 網址（見下） |
| Neon | 正式專案 `nanguado-shop` 為 Launch 方案，依用量計費 | 不可重用資料庫：在同一帳號另建專案 |
| Cloudflare | Workers 測試站只有前台 | 不需要 |

**注意：Vercel 的 Preview 與 Production 共用同一個 `NEXT_PUBLIC_API_URL`，其他分支的預覽站仍會連到正式 API。** 只有 `feat/newebpay-4-docs` 已設定專用值。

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
5. **Vercel**：新增 `NEXT_PUBLIC_API_URL`（staging API 網址）與 `SITE_ENV=staging`，環境只選 Preview 並指定分支 `feat/newebpay-4-docs`，再重新部署該分支。後者會顯示測試橫幅並禁止搜尋引擎收錄。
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
操作方式見[操作手冊](newebpay-runbook.md)第 3 節。**模擬**指以本機 PostgreSQL 與模擬的藍新回應測試；**沙箱**指藍新測試環境的實際交易。兩者分開記錄，模擬通過不等於沙箱通過。

### 交易（2026-12-16）
| # | 項目 | 模擬 | 沙箱 | 沙箱紀錄 |
|---|---|---|---|---|
| 1 | 信用卡付款 | PASS | **PASS** | `NGD17974075338612698`。由 NotifyURL 入帳；ReturnURL 不改變付款狀態；庫存只扣一次 |
| 2 | 返回商店後重新付款 | PASS | **PASS** | 同上。沿用同一組編號可再次開啟付款頁 |
| 3 | 授權失敗後重新付款 | PASS | **無法測試** | 沙箱會在送出前擋下非測試卡，兩組測試卡都會成功 |
| 4 | ATM 取號 | PASS | **PASS**（修正後） | `NGD17974080724350187`、`NGD17974099486665474` |
| 5 | ATM 入帳 | PASS | **PASS** | `NGD17974080724350187`，以藍新後台「模擬觸發」 |
| 6 | 通知遺失後補入帳 | PASS | 未驗證 | 主動查詢已在沙箱確認可用，但未實際中斷通知 |
| 7 | 當天全額退款 | PASS | **PASS** | `NGD17974075338612698`。藍新後台顯示「付款取消」 |
| 8 | 請款後部分退款 | PASS | 待驗證 | 最快 2026-12-17；使用 `NGD17974092321132683`（NT$450） |
| 9 | 對帳 | PASS | **PASS** | 當時 4 筆，收款 1,920、退款 510，與各筆交易相符；撥款資料待請款後確認 |
| 10 | 兩台裝置付同一訂單 | PASS | **PASS** | `NGD17974092321132683`。第二台顯示 `MPG02005`，只有一筆收款 |
| 11 | 兩組編號都付款 | PASS | 未驗證 | 預設沿用編號，正常流程不會發生 |
| 12 | 逾期取消後才收到通知 | PASS | 未驗證 | |
| 13 | 查詢遭鎖定 | PASS | 不執行 | 會停用測試商店查詢 4 小時 |
| 14 | 退款中斷 | PASS | 未驗證 | |
| 15 | 付款期間重啟 API | 部分 | 未驗證 | 以中斷後的資料狀態模擬 |
| 16 | 多個程序同時查詢 | PASS | 不需要 | 3 個程序共 120 次要求，只送出 10 次 |
| 17 | ATM 逾期自動取消 | PASS | 待驗證 | 最快 2026-12-18；`NGD17974099486665474` |
| 18 | 信用卡棄單自動取消 | PASS | **PASS** | `NGD17974099347078565`。保留期限 17:02，17:05 查詢確認沒有交易，17:10 前取消並補回庫存 |

### 通知與安全（2026-12-16，對 staging API 實際送出）
| 項目 | 結果 |
|---|---|
| 同一則真實通知並行重送 5 次 | PASS：回 200，不重複入帳 |
| 退款後重送舊的付款通知 | PASS：維持已退款 |
| 已入帳後才收到舊的取號內容 | PASS：維持已付款 |
| 簽章錯誤、內容遭竄改、以其他金鑰偽造、沒有內容 | PASS：全部回 400 |
| 偽造 ReturnURL／CustomerURL | PASS：只導回訂單列表 |
| 已付款、已取號時要求重新付款 | PASS：拒絕 |
| 金額不符、編號不符 | 僅模擬：需要金鑰才能產生有效簽章 |
| 查詢逾時 | 僅模擬 |
| 休眠中的主機收到通知 | PASS：閒置 20 分鐘後約 29 秒喚醒並回 200（以重送真實通知測試，不是藍新主動送出）；正式 API 不可使用會休眠的方案 |

### 環境隔離（2026-12-16，Chrome 網路紀錄）
- 前台只呼叫 staging API，對正式 API 的請求為 0；staging API 中斷時顯示錯誤，不會改連其他主機。
- 付款表單只送往 `ccore.newebpay.com`，使用測試商店代號。
- 登入狀態以 Authorization 標頭傳送，不使用 Cookie，因此沒有 CSRF 風險。
- Vercel 既有環境變數與 Production 部署不變。

### 驗收時發現並修正
| 問題 | 影響 | 修正 |
|---|---|---|
| 全額退款後仍可標記出貨 | 正式環境也會發生：可能退款後又寄出商品 | `a3dc94f`；物流作業重試的同類缺口由 `release/sec-cloudflare` 修正 |
| 沙箱 ATM 帳號為 `TestAccount12345`，含英文字母 | 僅沙箱：看不到繳費資訊 | `d156e8a`，正式環境仍只接受數字 |

### 已知限制
- 預覽站無法使用 Google 登入：該網址未加入 Google 的允許來源。
- 預覽站需登入 Vercel，從藍新返回時可能出現 Vercel 登入頁；正式站沒有這項保護。

驗收結束後，暫停 Render staging 服務，保留資料庫與紀錄。
