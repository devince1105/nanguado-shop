# 藍新金流操作手冊

更新：2026-12-15。設計原因見 [ADR 0004](adr/0004-newebpay.md)。

**正式收款、真實退款與切換預設金流，都須 owner 核准。** 金鑰只放在 Render 環境變數，不可貼到對話、PR、log 或 repo。

## 1. 藍新後台填寫的網址
| 欄位 | 網址 |
|---|---|
| 商店網址 | `https://shop.nanguado.com/` |
| 付款完成返回（ReturnURL） | `https://nanguado-shop-api.onrender.com/api/v1/payments/newebpay/return` |
| 付款通知（NotifyURL） | `https://nanguado-shop-api.onrender.com/api/v1/payments/newebpay/notify` |
| 取號完成（CustomerURL） | `https://nanguado-shop-api.onrender.com/api/v1/payments/newebpay/customer` |
| 返回商店（ClientBackURL） | `https://shop.nanguado.com/member/orders` |

- 每筆交易都會自動帶入這些網址並優先於後台設定；ClientBackURL 會改為該筆訂單頁。
- 網址由 `API_BASE_URL` 與 `WEB_BASE_URL` 產生。API 改用自訂網域時，先改環境變數，再更新後台。
- 前台搬到 Cloudflare Workers 時，API 仍在 Render，三個 API 網址不變。
- **新版 API 部署前，這些端點在正式站尚不存在。**

## 2. 環境變數（Render）
| 變數 | 沙箱（staging） | 正式 |
|---|---|---|
| `APP_ENV` | `staging` | `production` |
| `API_BASE_URL`、`WEB_BASE_URL` | staging 的公開 https 網址 | 正式網址 |
| `PAYMENT_PROVIDER` | `newebpay` | 核准前維持 `ecpay` |
| `NEWEBPAY_MODE` | `sandbox` | `production` |
| `NEWEBPAY_PRODUCTION_ENABLED` | 不設定 | 核准後才設 `true` |
| `NEWEBPAY_MERCHANT_ID`、`NEWEBPAY_HASH_KEY`、`NEWEBPAY_HASH_IV` | 測試商店 | 正式商店 |
| `NEWEBPAY_METHODS` | `credit,atm` | 只列已核准項目 |
| `NEWEBPAY_EXPIRE_DAYS` | `1` | `1` |
| `NEWEBPAY_REFUND_API` | `true` | 沙箱驗收後才設 `true` |

測試與正式商店是兩組不同的帳號與金鑰，不能互用。設定後以管理員開啟 `GET /api/v1/admin/environment`，`payment` 會顯示是否啟用及停用原因。

## 3. 沙箱驗收
準備：在藍新測試平台（`cwww.newebpay.com`）建立測試商店並啟用信用卡與 ATM；staging 必須可由外部以 https（443）連線，`localhost` 與其他 port 無法使用。

| # | 操作 | 預期結果 |
|---|---|---|
| 1 | 信用卡付款，測試卡 4000-2211-1111-1111 | 訂單頁數秒內變為「付款成功」，庫存只扣一次 |
| 2 | 付款頁按返回商店 | 顯示「訂單尚未付款」，可重新付款 |
| 3 | 信用卡授權失敗 | 顯示「付款未完成」，可改用其他方式 |
| 4 | ATM 取號 | 顯示銀行代碼、帳號、期限；庫存保留延長 |
| 5 | 藍新後台「模擬觸發」該筆 ATM | 訂單變為已付款 |
| 6 | 開啟付款頁後暫停 API，完成付款，再啟動 API | 通知遺失，約 25–35 分鐘內由自動對帳補入帳 |
| 7 | 付款後當天全額退款 | 取消請款與授權，顯示已退款 |
| 8 | 隔日請款後部分退款 | 「已受理」，數日後變為「已退款」 |
| 9 | 後台「付款對帳」 | 金額與藍新後台一致 |

每項記錄日期、商店訂單編號與結果；不可截圖卡號或金鑰。

## 4. 正式上線
### 驗收條件（全部符合才可請 owner 核准）
- [ ] SEC-0～SEC-10 已合併並部署，[上線驗收表](security/launch-gate.md) 的前置項目完成
- [ ] 沙箱驗收 1–9 全數通過
- [ ] 藍新商店審核通過，確認已核准的付款方式與單筆、每月額度
- [ ] 資料庫已備份並套用 migration 0005
- [ ] 正式站發出通知時 API 不會休眠（Render 免費方案會休眠，可能使通知逾時；藍新只重送 3 次）
- [ ] 隱私權政策已列出藍新為付款服務商，退換貨條款已審閱

### 步驟
1. 設定正式商店金鑰與 `NEWEBPAY_MODE=production`，`PAYMENT_PROVIDER` 仍為 `ecpay`。確認停用原因為 `NEWEBPAY_PRODUCTION_ENABLED 未啟用`。
2. **Owner 核准後**，設定 `NEWEBPAY_PRODUCTION_ENABLED=true` 與 `PAYMENT_PROVIDER=newebpay` 並重新部署。兩者同時生效後，所有新訂單即改用藍新。
3. 以 owner 自己的卡片下一筆小額訂單，核對訂單、庫存、通知信與藍新後台。
4. 對該筆訂單退款，確認退款完成。
5. ATM 以同樣方式驗收一次。
6. 觀察 24 小時：「付款對帳」的待處理應為 0。

## 5. 回復
**先切換新訂單，不要關閉藍新**；關閉後會拒收已取號訂單的入帳通知。

1. 設定 `PAYMENT_PROVIDER=ecpay`（綠界須可用；否則線上付款停用，貨到付款不受影響）。保留所有 `NEWEBPAY_*`。
2. 既有藍新訂單會繼續收通知、查詢與退款。
3. 等所有 ATM 帳號過期且退款完成，再將 `NEWEBPAY_PRODUCTION_ENABLED` 設為 `false`。
4. 金鑰疑似外洩時例外：立即在藍新後台更換金鑰並更新 Render，再逐筆查詢期間內的訂單。

需退回舊版程式時，先完成步驟 1–3。migration 0005 不需還原；舊版不認得 `expired`、`submitted` 狀態，但不會修改這些資料。

## 6. 日常與異常
| 狀況 | 處理 |
|---|---|
| 收到藍新「通知失敗」信 | 在付款對帳查詢該筆；查 API log 是否有「通知驗證失敗」（通常是金鑰不符） |
| 「付款結果不明」 | 以商店訂單編號在藍新後台查詢，確認前不要請客人重新付款 |
| 查詢顯示次數已達上限 | 最多等 4 小時自動恢復；期間不會取消訂單，也無法重新付款 |
| 重複付款、取消後入帳 | 在訂單管理退款；全額退回後自動結案 |
| 退款「結果不明」 | 先按「查詢進度」，仍不明再至藍新後台確認後登錄。**不要另外建立新的退款** |
| ATM、超商退款 | 藍新沒有退款 API：與客人確認帳戶後人工匯款，再登錄結果。客人帳戶資料不要寫進系統 |
| 「與金流商紀錄不符」 | 有人直接在藍新後台退款或取消授權，需核對後在本站補登 |

撥款日是藍新提供的預計日期，是否入帳以銀行帳戶為準。
