# 藍新金流整合計畫

狀態（2026-12-15）：以官方手冊 **NDNF-1.2.6（2026-10-01，程式版本 2.3）** 核對並實作。正式環境預設關閉，須 owner 核准才可啟用。

手冊來源：newebpay.com「API文件下載」。版權屬藍新，**不放進 repo**；核對時的 SHA-256 為 `e6c9e2eb…ad376`。下文以〔4.x〕標示章節。

## 1. 現況盤點
| 項目 | 結果 |
|---|---|
| 安全修正 SEC-0～SEC-10 | 程式完成、CI 通過，但 **PR #4～#15 皆未合併**，`main` 與正式站仍是舊版 |
| 合併影響 | 併入 `main` 會直接部署正式站，並需先套用 migration 與環境變數，由 owner 決定時機 |
| 本案基礎 | 疊在 `sec/10-business-rules`（含付款引擎、退款、庫存保留、稽核） |
| 正式站 | 前台 Vercel `https://shop.nanguado.com`；API Render `https://nanguado-shop-api.onrender.com` |
| Cloudflare | 只規劃搬移前台；API 留在 Render，所以藍新端點網址不受影響 |

## 2. 官方規格要點
| 項目 | 規格 | 章節 |
|---|---|---|
| 付款 | 前景 Form POST 至 `/MPG/mpg_gateway`，`Version=2.3`；`TimeStamp` 誤差 120 秒內 | 4.2.1 |
| 加密 | AES-256-CBC + PKCS7 → hex；`TradeSha` 為 SHA256 大寫 | 4.1 |
| 訂單編號 | 英數與底線，30 字元內，同商店不可重複 | 4.2.1 |
| 網址 | 只接受 80 / 443 port | 4.2.1 |
| 通知 | 必須回 HTTP 200；否則重送，最多 3 次，失敗會寄信給商店 | 6 |
| 付款依據 | **只以 NotifyURL 為準**；ReturnURL 不保證送達 | 4.2.1、6 |
| ATM 取號 | 由瀏覽器送到 CustomerURL；入帳後才送 NotifyURL | 3.2、4.2.3 |
| ATM 金額 | 單筆上限 49,999 元 | 4.2.1 |
| 查詢 | `/API/QueryTradeInfo` v1.3；查無交易為 `TRA10021` | 4.3、6 |
| **查詢鎖定** | 1 小時內查無交易次數過多 → `TRA10071`，鎖定 4 小時（門檻未公開） | 6 |
| 取消授權 | `/API/CreditCard/Cancel` v1.0，須全額；`TRA20001` 表示銀行批次處理中 | 4.4 |
| 請退款 | `/API/CreditCard/Close` v1.1；每晚 9 時向銀行報送 | 4.5、圖 5 |
| ATM / 超商退款 | 手冊沒有對應 API，須人工處理 | — |

## 3. 設計
沿用既有付款引擎（[ADR 0002](adr/0002-payment-engine.md)），不另建訂單系統；藍新專屬決策見 [ADR 0004](adr/0004-newebpay.md)。

| 階段 | 內容 | PR |
|---|---|---|
| 0–3 | 規格核對、供應商能力設定、adapter、取號、退款、狀態機與安全測試 | `feat/newebpay-1-backend`（#17） |
| 4 | 結帳、訂單付款狀態、ATM 繳費資訊 | `feat/newebpay-2-checkout`（#18） |
| 5 | 後台交易、對帳、退款 | `feat/newebpay-3-admin`（#19） |
| 6–7 | **安全與業務邏輯修正**、重複付款、查詢治理、staging、上線與回復程序 | `feat/newebpay-4-docs`（#20） |

四個 PR 必須一起上線；#17～#19 單獨部署會缺少 #20 的修正。

操作、上線與回復程序見 [操作手冊](newebpay-runbook.md)；沙箱環境見 [Staging](newebpay-staging.md)；API 網域見 [ADR 0005](adr/0005-api-domain.md)。

## 4. 仍待確認（手冊未載明）
- 授權失敗後能否沿用同一組訂單編號（沙箱無法產生授權失敗）。
- 正式環境的查詢與退款 API 是否限制來源 IP（沙箱可由 Render 直接呼叫）。
- `TRA10071` 的實際門檻，以及 NotifyURL 的重送間隔與來源 IP。
- ATM 訂單的退款流程與手續費。
- 同會員是否可同時使用藍新付款與綠界超商物流（技術上兩者獨立）。
