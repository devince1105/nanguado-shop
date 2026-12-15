# ADR：以 OpenNext 在 Workers 執行 Next.js 15

- 日期：2026-12-15
- 狀態：PoC 採用；正式切換待站主核准

## 背景

Cloudflare 官方目前[預設推薦 vinext](https://developers.cloudflare.com/workers/framework-guides/web-apps/nextjs/)，同一頁也標明它仍是 beta。[OpenNext 有獨立文件](https://developers.cloudflare.com/workers/framework-guides/web-apps/opennext/)，主要給既有專案。

| | OpenNext 1.21.0 | vinext 1.4.9 |
|---|---|---|
| 做法 | 轉換 `next build` 的產物 | 以 Vite 重新實作 Next.js API |
| Next 15 | 支援 `>=15.5.29 <16` | README 以 Next 16 為目標；官方遷移指南說 14 以上，**說法不一致** |
| 額外升級 | Next 15.5.20 → 15.5.29 | React 19.3.1 以上、Vite 8 |
| 與 Vercel 共用 build | 是，同一份 `next build` | 否，兩套建置工具 |
| 成熟度 | 已穩定使用 | [README](https://github.com/cloudflare/vinext) 說可謹慎用於正式環境，需要成熟方案時 OpenNext 較安全 |

## 決定

採用 OpenNext。

- 切換期間 Vercel 與 Workers 要能並存、隨時回復。共用同一份 `next build`，兩邊行為最接近。
- 本站要驗證的是主機，不是新的建置工具。vinext 會同時換掉兩者，出問題難以判斷原因。

設定上的選擇：

- **不設定任何共用快取**（incremental cache、tag cache、Workers Caching）。全站都是動態頁面，用不到；也從根本排除會員資料被快取後送給別人。
- 預設環境沒有對外網址；測試站另設 `poc` 環境，由 `cloudflare/worker.mjs` 檢查帳密。
- `nodejs_compat`、`global_fetch_strictly_public` 依 OpenNext 範本。
- 測試站以 `placement.region` 在 us-west1 執行 SSR，靠近 Render。

## 代價

- `pnpm-lock.yaml` 增加約 2,900 行，Vercel 安裝相依套件時也會多下載 Wrangler。
- Next.js 升到 15.5.29，合併後 Vercel 正式站也會一起升級。
- OpenNext 跟著 Next.js 的修補版本走，以後升級兩者要一起做。
- Cloudflare 的重心已轉向 vinext。升到 Next 16 時應重新評估。

## 重新評估的時機

升級 Next 16、vinext 脫離 beta，或 OpenNext 停止修補 Next 15。
