> **狀態：DEFERRED（暫緩，2026-12-15）**
> 金流優先順序已改為藍新，決策見 [ADR 0002](adr/0002-payment-engine.md)。本文件保留作為備援方案的技術參考，目前不進行串接。
> 共用付款引擎已完成；若日後重啟，只需新增一個 `PaymentProvider` adapter，第 1、3 節的舊設計以 ADR 為準。

# PayUni（統一金流）串接實作計畫

> 背景：ECPay 金流過不了審（店家為個人、無稅籍），改走 **PayUni 個人會員**。
> 原則：**沿用現有訂單骨架**（原子扣庫存 / 冪等 webhook / 訂單狀態機），把金流做成
> **「可切換 provider」**，ECPay 保留休眠、可切回；電子發票用開關關掉、程式碼全保留。
> 詳見專案記憶 `payment-invoice-strategy`。

---

## 0. 動工前提（需先備妥）
- **PayUni 個人會員審核通過**，取得 **商店代號 MerchantID / Hash Key / IV Key**
  - Hash Key、IV **只放 Render 環境變數**，切勿寫進程式碼或貼到聊天。
- **PayUni 後台設定**：IP 白名單（Render 出口 IP）、`NotifyURL`、`ReturnURL`。
- **沙盒環境**：先拿 PayUni 測試商店代號，在沙盒跑通再上正式。
- **`service@nanguado.com` 收信修好**（Cloudflare Email Routing 轉寄規則），否則開通信收不到。
- **先對齊 repo**：確認 ECPay/發票程式碼在當前分支上，再於其上加 PayUni + provider 切換。

## 1. 金流抽象成「可切換 provider」（核心設計）
共用介面，兩家各自實作：
```
interface PaymentProvider {
  buildCheckout(order, items): { action: string; params: Record<string,string> }
  verifyCallback(payload): boolean
  parseCallback(payload): { isPaid: boolean; merchantTradeNo: string; paymentType: string; paidAt: Date }
}
```
- `EcpayPaymentService` 實作它（現有，保留休眠）
- `PayUniPaymentService` 新增
- `env PAYMENT_PROVIDER = payuni | ecpay` 決定用哪家；`orders.service` 只依賴介面。

## 2. PayUni 加解密（新 `packages/payuni` 或工具層）
- 請求格式：`MerID` + `EncryptInfo`（AES 加密的參數）+ `HashInfo`（雜湊驗簽）。
- 需實作 AES 加密/解密 + Hash 產生/驗證。
- **PayUni 用 AES-256-GCM + SHA256**；確切模式、參數名、欄位以官方
  `docs.payuni.com.tw` 為準，實作時對照（必要時參考開源 PayUni SDK）。

## 3. 後端（NestJS）
- `PayUniPaymentService.buildCheckout`：組 payload（MerID、MerTradeNo、TradeAmt、
  ProdDesc、付款方式、NotifyURL、ReturnURL…）→ 加密 → 回傳導轉 PayUni 付款頁的表單。
- 新 webhook `POST /payuni/notify`（掛 `@SkipThrottle()`）：
  - 解密 `EncryptInfo` + 驗 `HashInfo`
  - 冪等：`UPDATE orders SET status='paid' WHERE status != 'paid' RETURNING`（沿用）
  - 原子扣庫存 `decrementStock`（沿用）
  - fire-and-forget 寄付款成功信
- `orders.service.create`：provider=payuni 時改叫 `PayUniPaymentService`，回傳導轉表單；
  其餘建單/庫存驗證邏輯不動。

## 4. 前端（結帳頁）
- 沿用現有流程：送 `/orders` → 拿到 `payment` → 前端自動 form submit。
- 把 `EcpayPayment` 型別泛化成 `PaymentRedirect`（action + params）。
- v1 用 **PayUni 整合式付款頁**（客人在 PayUni 頁面自選信用卡/ATM/超商），前端不做選擇器。

## 5. 電子發票（停用、保留）
- 加 `INVOICE_ENABLED=false` 開關：隱藏結帳發票表單、webhook 跳過開票、後台隱藏作廢。
- **程式碼全保留**（表單 5 種載具 / orders 發票欄位 / 後台發票卡 / webhook 開票掛點）。
- 日後有稅籍再開：翻開關 + 把 issuance 接到 PayUni 電子發票加值服務（或切回 ECPay）。

## 6. 超商取貨 / 物流（Phase 2，v1 不做）
- v1 先做**宅配到府**。
- 7-11 取貨列第二階段（PayUni 有物流 API，但個人會員權限有限，需先確認）。

## 7. 環境變數（Render）
```
PAYMENT_PROVIDER=payuni
PAYUNI_MERCHANT_ID=<商店代號>
PAYUNI_HASH_KEY=<機密，勿貼聊天>
PAYUNI_HASH_IV=<機密，勿貼聊天>
PAYUNI_ACTION_URL=<沙盒/正式 付款頁網址>
INVOICE_ENABLED=false
```

## 8. 驗證計畫（先沙盒）
1. 下單 → 導轉 PayUni 測試付款頁 → 付款 → NotifyURL → 訂單轉 paid + 扣庫存 + 寄信 → 成功頁。
2. 冪等：重送 notify → 不重複扣庫存/處理。
3. 加解密正確性：先用小腳本打沙盒確認 encrypt/decrypt/hash 對得上，再接主流程。

## 9. 動工時需向官方文件確認（目前動態文件站無法擷取）
- 加密確切規格（AES-256-GCM？參數名 EncryptInfo/HashInfo/MerID？）
- 付款頁 API 端點（沙盒 + 正式）
- Notify/Return 回傳欄位格式
- 付款方式參數旗標

## 建議節奏
1. PayUni 個人會員申請過 + 拿金鑰 + 修好 `service@` 收信。
2. 對齊 repo → 金流抽成可切換 provider。
3. 沙盒把 PayUni 加解密 + 建單 + notify 跑通（先驗加解密再接主流程）。
4. 綠燈 → 換正式金鑰上線。

---

# PayUni API 技術規格（已查證 2026-09）

> 來源：官方 PHP/.NET SDK、社群 TypeScript SDK（`bear3z/payuni-sdk-ts`）、官方文件。
> 端點確切路徑仍以官方 `payuni.com.tw/docs/web/#/7/34` 為最終依據。

## 請求信封（所有 API 共用）
POST form-urlencoded，四個欄位：
```
MerID        商店代號
Version      "1.0"（LINE Pay 用 "1.1"）
EncryptInfo  見下方加密
HashInfo     見下方雜湊
```

## 加密：EncryptInfo（AES-256-GCM）
1. 業務參數組成 **form-urlencoded 查詢字串**（例：`MerID=xxx&MerTradeNo=...&TradeAmt=100&Timestamp=...`）
2. **AES-256-GCM** 加密：key = **HashKey(merKey, 32 bytes)**、iv = **HashIV(merIV, 16 bytes)**
3. 組成字串：`base64(ciphertext) + ":::" + base64(authTag)`
4. 再轉 **hex** → 即 `EncryptInfo`

Node 實作要點：`crypto.createCipheriv("aes-256-gcm", HashKey, HashIV)` → `update+final` 得 ciphertext、`getAuthTag()` 得 tag → 各自 base64 → 用 `:::` 接 → `Buffer.from(那字串).toString("hex")`。

## 驗簽：HashInfo
```
HashInfo = SHA256( HashKey + EncryptInfo + HashIV ) 轉「大寫 hex」
```
收 Notify 時：用同法算出 HashInfo 與對方送來的比對，一致才可信;再對 EncryptInfo 反向(hex→拆 `:::`→base64 decode→AES-256-GCM 解密)取回結果。

## 端點（base：沙盒 vs 正式；確切以官方文件為準）
- 沙盒：`https://sandbox-api.payuni.com.tw/api/...`
- 正式：`https://api.payuni.com.tw/api/...`
- 主要功能：
  - **`/api/upp`** 整合式支付頁（回傳自動送出的 HTML 表單，前端直接吐給瀏覽器 → 導去 PayUni）← 我們主要用這個
  - `/api/trade/query` 交易查詢
  - `/api/trade/close` 請款/退款、`/api/trade/cancel` 取消授權
  - `atm` / `cvs` / `credit` / `linepay` 等各別付款方式

## 建單（upp）主要參數（放進 EncryptInfo）
- `MerID`、`MerTradeNo`(唯一)、`TradeAmt`(整數 TWD)、`Timestamp`(Unix 秒)
- `ProdDesc`(商品描述)、`ReturnURL`(付款後導回前台)、`NotifyURL`(server webhook)
- 付款方式旗標(信用卡/ATM/超商…,依文件)

## Notify（webhook）
- PayUni 以 POST 送回 `Status/MerID/Version/EncryptInfo/HashInfo`
- 驗 HashInfo → 解 EncryptInfo → 取回 `TradeNo/MerTradeNo/TradeStatus/PaymentType…`
- 成功回應：`1|OK`（回應格式以官方文件為準）

## 實作路線建議（二選一）
- **(推薦) 直接用社群 TypeScript SDK `bear3z/payuni-sdk-ts`**：已封裝 `upp`(回自動送出表單)、`processResult`(notify 解密驗簽)、`queryTrade/closeTrade/cancelTrade/refund…`,回傳 `ResultAsync`(不丟例外)。省去手刻 AES-256-GCM,降低出錯風險。**上線前先評估其維護狀態 + 沙盒支援**。
- **(備案) 自建 `packages/payuni`**：照上面加密/雜湊規格自己實作,最大控制權,但要自行驗證加解密(先寫小腳本打沙盒對拍)。

無論哪條:**先用沙盒把「建單→付款→Notify 解密驗簽」對拍成功,再接進 orders 主流程。**

---
_參考來源：PAYUNi 官網 payuni.com.tw、API 文件 docs.payuni.com.tw、官方 PHP/.NET SDK（github.com/payuni）、社群 TS SDK github.com/bear3z/payuni-sdk-ts。_
