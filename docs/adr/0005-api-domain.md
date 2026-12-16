# ADR 0005：API 網域

狀態：**網域名稱已由 owner 決定**（2026-12-15）。DNS 與部署尚未變更，執行前須另行核准。

## 問題
藍新的通知網址目前是 `nanguado-shop-api.onrender.com`。每筆交易送出時就固定了通知網址，日後換主機時，未完成的交易仍會通知舊網址。

## 決定
**採用 `api.shop.nanguado.com`。** `nanguado.com` 之後會有其他網站，API 放在所屬網站之下才不會混淆；其他網站可沿用 `api.<網站>.nanguado.com`。

建議在正式啟用藍新之前完成設定。這樣第一筆正式交易就使用自己的網域，日後換主機不必處理舊網址。

| 條件 | 評估 |
|---|---|
| Render | 支援自訂網域；原 `onrender.com` 網址會繼續有效，除非手動停用 |
| Cloudflare DNS | `nanguado.com` 已在 Cloudflare。新增 CNAME 並設為 **DNS only**，由 Render 簽發憑證 |
| 開啟 Cloudflare proxy | 不建議。兩層子網域不在免費憑證範圍，Render 階段須另購進階憑證 |
| 日後 Workers | Custom Domain 會自動簽發兩層子網域憑證，不需另外訂閱；但須先刪除原有 CNAME |
| 前台 | 登入用 `Authorization` 標頭，不受 cookie 網域影響；需更新 `NEXT_PUBLIC_API_URL` 並重新建置 |
| 綠界 | 付款與物流通知同樣由 `API_BASE_URL` 產生，一併切換 |

不採用 `api.nanguado.com`：只有一層子網域，憑證設定較簡單，但看不出屬於哪個網站。

代價：在 Render 階段須維持 **DNS only**，API 不經過 Cloudflare 的 WAF 與 DDoS 防護；需要時再評估進階憑證的費用。

來源：[Render 自訂網域](https://render.com/docs/custom-domains)、[Render 與 Cloudflare](https://render.com/docs/configure-cloudflare-dns)、[Workers Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)。

## 階段一：加上網域（仍在 Render）
1. Render 加入網域，Cloudflare 新增 DNS only 的 CNAME，等待憑證。
2. 確認新舊網址都能回應。
3. 更新 `API_BASE_URL` 並部署。新交易用新網址，舊交易仍通知舊網址，兩者由同一個服務處理。
4. 更新前台 `NEXT_PUBLIC_API_URL` 並部署，再更新藍新後台網址。
5. **不要停用 `onrender.com` 網址。**

回復：將 `API_BASE_URL` 改回舊網址。新網域保留，不影響已送出的交易。

## 階段二：日後搬到 Cloudflare Workers（不在本次範圍）
加解密已在 workerd 以官方向量驗證。以下仍需處理：

| 項目 | 原因 |
|---|---|
| 背景作業改用 Cron Triggers | 對帳、逾期取消、退款同步、發票與物流、警示目前使用 `setInterval`，Workers 不保證持續執行 |
| PostgreSQL 連線 | 需改用 Hyperdrive，並重測交易與列鎖 |
| 對外 IP | Workers 沒有固定 IP；須先向藍新確認查詢與退款 API 是否限制來源 IP |
| NestJS | 需改寫或使用 Containers，尚未驗證 |

查詢額度、鎖定與去重都存在 PostgreSQL，不依賴單一程序的記憶體，搬遷時不需改變。

切換時：
1. 新舊主機使用**同一個資料庫與同一組金鑰**。付款以資料庫鎖防止重複入帳，可短暫並行。
2. 背景作業只在一邊啟用。
3. 舊主機至少保留到沒有未完成交易：
   ```sql
   SELECT count(*) FROM payment_attempts
   WHERE status = 'created' AND provider = 'newebpay'
     AND coalesce(payable_until, created_at AT TIME ZONE 'UTC') > now() - interval '7 days';
   ```
   結果為 0 才可停用。若開放超商條碼，7 天已包含 4 天入帳時間。
4. 退款由本站主動呼叫藍新，不依賴通知網址；搬遷後以原供應商序號繼續查詢與退款。
5. 刪除 CNAME 到新網域生效之間會短暫中斷。藍新會重送 3 次，遺漏的由自動對帳補上，仍請選在離峰時段。
