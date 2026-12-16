# 切換檢查表

**需要站主明確核准才能開始。** 任一必要項目未完成就不切換。

## 1. 切換前必要

- [x] 以包含 SEC 修改的整合版本重跑驗證（[結果](07-integration-results.md)）
- [ ] 整合版本已先在 Vercel 正式上線並穩定（[發布流程](../release/README.md)）
- [x] API 能辨識 SSR 流量並給予較高限額，前台不再把 429 / 5xx 當成 404
- [x] 修好超商選店的 `Cross-Origin-Opener-Policy`
- [ ] 站主啟用 Workers Paid，並設定用量通知
- [x] 在真實 Workers 驗收 CSP、存取控制與付款表單（[結果](08-live-acceptance.md)）
- [x] 為 `wrangler.jsonc` 新增 production 環境（不套用測試站帳密與 noindex），設定 `limits.cpu_ms`（免費方案無法部署，須先升級）
- [x] 靜態檔需要的安全標頭寫進 `public/_headers`
- [ ] 決定部署方式（Workers Builds 或 GitHub Actions），並停用「合併即上線」或加上分支保護
- [ ] `npx wrangler secret put SSR_API_KEY --env production`，值與 Render 相同；部署後確認 Worker 紀錄沒有「[未被 API 接受](07-integration-results.md)」
- [ ] build 環境設定 `NEXT_PUBLIC_API_URL`、`NEXT_PUBLIC_GOOGLE_CLIENT_ID`

## 2. 測試網域驗證

- [ ] 以 Cloudflare Access 保護測試子網域，接測試 API 與 Neon 測試分支
- [ ] 測試 API 的 `WEB_BASE_URL` 只放測試網域一個值
- [ ] 補測 BLOCKED 項目：Google 登入、藍新沙箱刷卡與 ATM（付款、返回、通知、退款）、綠界物流、測試 R2、Resend
- [ ] 以正式 zone 量 TTFB，比較有無 `placement`
- [ ] 確認 zone 沒有會快取 HTML 的 Cache Rules、Page Rules，也沒開 Workers Caching

## 3. 切換前一天

- [ ] 記下目前 `shop` 的 DNS 記錄（類型、內容、proxy 狀態、TTL），TTL 調成 60 秒
- [ ] 確認 Vercel 正式部署正常，且專案與網域設定**保留不刪**
- [ ] 選離峰時段，避開活動與檔期
- [ ] 確認值班的人能操作 Cloudflare DNS 與 Workers

## 4. 切換

網域維持 `shop.nanguado.com`，所以 CORS、Google 來源、金流設定都**不用改**。

1. 部署 production Worker，先不綁網域。
2. 移除 `shop` 的 Vercel CNAME，改綁 Worker Custom Domain。兩步之間會短暫無法解析，要連續完成。
3. 確認憑證有效，回應有 `server: cloudflare`，沒有 `x-vercel-id`。

## 5. 切換後 30 分鐘內

- [ ] 首頁、商品、搜尋、購物車、登入、Google 登入、會員訂單、後台
- [ ] 建一筆訂單到付款頁，確認能返回訂單頁
- [ ] 會員頁與後台的回應都是 `no-store`，沒有 `cf-cache-status: HIT`
- [ ] Workers 記錄沒有 CPU 或記憶體超限，API 沒有 429
- [ ] 沒有 `noindex` header

## 6. 之後

- [ ] 觀察 7 天：錯誤率、TTFB、CPU、訂單數與付款成功率
- [ ] Vercel 至少保留 14 天，再由站主決定是否停用
- [ ] 移除 Vercel 上不需要的 `SMTP_*`
