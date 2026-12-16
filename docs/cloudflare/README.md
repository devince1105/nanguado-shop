# 前台搬到 Cloudflare Workers：評估與 PoC

狀態（2026-12-16）：**整合版本已在真實 Workers 驗收，尚未切換**。正式站仍在 Vercel，切換須由站主核准。

| 文件 | 內容 |
|---|---|
| [01-inventory.md](01-inventory.md) | CF-0 現況盤點 |
| [02-adr-opennext.md](02-adr-opennext.md) | 選用 OpenNext 而非 vinext 的決策 |
| [03-cost.md](03-cost.md) | 搬遷前後成本、Containers 評估 |
| [04-cf2-results.md](04-cf2-results.md) | CF-2 驗證結果（安全強化前，歷史紀錄） |
| [05-cutover-checklist.md](05-cutover-checklist.md) | 切換檢查表 |
| [07-integration-results.md](07-integration-results.md) | 與安全強化整合後的驗證結果 |
| [08-live-acceptance.md](08-live-acceptance.md) | 真實 Workers 驗收（最新結果） |
| [09-cutover-decision.md](09-cutover-decision.md) | 正式切換決策報告 |
| [06-rollback-runbook.md](06-rollback-runbook.md) | 回復手冊 |

## 結論

- 技術上沒有重大阻礙。`apps/web` 不改任何頁面程式就能在 Workers runtime 執行，Vercel 用的 `next build` 照常通過。
- 需要 Workers Paid（每月 US$5 起）。整合版本實測每次 SSR 中位數 22 ms、平均 51 ms CPU，超過免費方案的 10 ms。
- 現在的 Vercel Hobby 方案依條款不得商用。合規的比較對象是 Vercel Pro（每月 US$20），搬遷約省 US$15。
- API 的 IP 限流問題已解決：前台以 `SSR_API_KEY` 取得較高讀取額度，API 故障時顯示錯誤頁，不再誤報「商品不存在」。

## 本機執行

需要 Node 22.19 以上，以及一個本機或測試 API。API 的 `WEB_BASE_URL` 要設為 `http://localhost:8787`。

```bash
cd apps/web
NEXT_PUBLIC_API_URL=http://localhost:4000 pnpm cf:build
pnpm cf:preview   # http://localhost:8787
pnpm cf:test      # 測試站存取保護的單元測試
```

`NEXT_PUBLIC_*` 在 **build 時**寫進程式，事後改 Worker 變數沒有作用。

## 部署受保護的測試站

`wrangler.jsonc` 預設環境沒有任何對外網址。`poc` 環境需要帳密，並一律回 `noindex`。缺少任一密鑰時 Wrangler 拒絕部署。驗收步驟見 [08-live-acceptance.md](08-live-acceptance.md)。

```bash
cd apps/web
npx wrangler deploy --env poc --secrets-file <檔案>   # SSR_API_KEY 與 POC_BASIC_AUTH（帳號:密碼）
npx wrangler delete --env poc                      # 用完刪除
```
