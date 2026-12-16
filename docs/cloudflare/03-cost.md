# 成本比較（2026-12-15 查價，美元未稅）

## 每月費用

| 項目 | 現在（Vercel Hobby） | 合規留在 Vercel（Pro） | 搬到 Workers |
|---|---|---|---|
| 前台主機 | $0，**條款不允許商用** | $20 | $5 |
| Render API | 不變 | 不變 | 不變 |
| Neon | 不變 | 不變 | 不變 |
| R2 | $0（15.8 MB，免費額度 10 GB） | $0 | $0 |
| **前台小計** | **$0** | **$20** | **$5** |

- 和合規的 Vercel Pro 比，每月省約 **$15**，一年約 $180。
- 和目前實付比，每月**多 $5**。
- Render 與 Neon 的方案看不到，所以沒有列總額；搬前台不影響這兩項。

Vercel [條款](https://vercel.com/legal/terms)限定 Hobby 只供個人或非商業使用。

## Workers 費用怎麼算

[Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) 每帳號每月 $5，含 1,000 萬次請求與 3,000 萬 CPU 毫秒；超出後每百萬次 $0.30、每百萬毫秒 $0.02。靜態檔與流量不收費。

假設每次瀏覽產生 10 個動態請求（頁面加上連結預先載入），每個用 51 ms CPU（整合版本實測平均，含冷啟動）：

| 每月瀏覽量 | 動態請求 | CPU 毫秒 | 月費 |
|---|---|---|---|
| 1 萬 | 10 萬 | 510 萬 | $5.00 |
| 10 萬 | 100 萬 | 5,100 萬 | $5.41 |
| 30 萬 | 300 萬 | 1.52 億 | $7.44 |

「10 個動態請求」是假設，沒有正式站流量資料可核對。51 ms 取自少量測試，冷啟動比例偏高，正式流量下應會較低。

**免費方案不適用**：上限是每次 10 ms CPU，實測多數頁面超過。PoC 的少量請求沒有被擋，但不能當作保證。

## 其他單價

- [Vercel Pro](https://vercel.com/docs/plans/pro-plan)：$20，含 1 個部署席位與 $20 用量額度
- [Render](https://render.com/pricing)：免費 512 MB（[閒置 15 分鐘休眠](https://render.com/docs/free)），$7 為 0.5 CPU / 512 MB，$25 為 1 CPU / 2 GB
- [Neon](https://neon.com/docs/introduction/plans)：免費 100 CU 小時；Launch 每 CU 小時 $0.106
- [R2](https://developers.cloudflare.com/r2/pricing/)：每 GB 月 $0.015，2027 年起調為 $0.0185；流出免費
- [Resend](https://resend.com/docs/knowledge-base/account-quotas-and-limits)：免費每天 100 封、每月 3,000 封
- [Cloudflare Access](https://www.cloudflare.com/plans/zero-trust-services/)：50 人以內免費

## 把 NestJS 搬到 Cloudflare Containers？（只評估，未執行）

**建議不搬，API 留在 Render。**

以 `basic`（1/4 vCPU、1 GiB、4 GB）全月執行、平均 CPU 使用率 5% 計算（[單價](https://developers.cloudflare.com/containers/platform/pricing/)）：

| | 計算 | 金額 |
|---|---|---|
| 記憶體 | (2,592,000 − 90,000) GiB 秒 × $0.0000025 | $6.26 |
| 磁碟 | (10,368,000 − 720,000) GB 秒 × $0.00000007 | $0.68 |
| CPU | (32,400 − 22,500) vCPU 秒 × $0.00002 | $0.20 |
| **合計** | Workers Paid 的 $5 已算在前台 | **約 $7.1** |

- 與 Render 的 $7 方案幾乎同價，沒有省錢。
- 已正式推出，但[不保證持續運作](https://developers.cloudflare.com/containers/faq/)，主機重啟時要重新冷啟動（常見 1–3 秒）。付款通知剛好遇到就會延遲或重送。
- 沒有內建自動擴充；HTTP 要經過 Worker 與 Durable Object 轉送。
- 查不到固定對外 IP 的說明。金流或物流若要求 IP 白名單會是問題。
- 現有 Dockerfile 應可沿用，但沒有實測。

可以重新考慮的時機：Render 大幅漲價，或 Containers 提供穩定的常駐執行與固定 IP。
