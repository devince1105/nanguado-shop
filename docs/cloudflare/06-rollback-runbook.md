# 回復手冊

適用於切換到 Workers 之後。API、資料庫、金流設定都不因切換而改變，所以回復**不需要還原資料**。

## 何時回復

符合任一項就回復，不要先花時間查原因：

- 無法結帳、登入，或付款後回不到訂單頁
- 任何人看到別人的資料（**立刻回復**，並保留記錄）
- 5xx 超過 1% 持續 5 分鐘
- 大量商品頁顯示「商品不存在」

## A. 只是新版 Worker 有問題

```bash
cd apps/web
npx wrangler deployments list --env production
npx wrangler rollback <上一個正常的版本 ID> --env production
```

2026-12-16 已在測試站演練：約 2 秒恢復，密鑰保留。`production` 環境在切換前才會建立。回滾不會還原密鑰；若問題出在密鑰，須重新設定。

## B. 退回 Vercel

1. 到 Vercel 確認正式部署可用，`shop.nanguado.com` 仍在專案的網域清單。
2. 在 Cloudflare 移除 Worker 的 Custom Domain `shop.nanguado.com`。
3. 依切換前的記錄，把 `shop` 的 CNAME 加回去（DNS only）。
4. 驗證：

```bash
dig +short shop.nanguado.com CNAME
curl -sI https://shop.nanguado.com/ | grep -i x-vercel-id
```

5. 走一次登入、購物車、到付款頁。

TTL 60 秒時，多數使用者幾分鐘內恢復。憑證若已過期，Vercel 需要幾分鐘重新簽發。

## 回復時的影響

- 登入狀態、訪客購物車存在瀏覽器，網域沒變就會保留。
- 付款中的訂單不受影響：通知送到 API，返回網址也是同一網域。
- 已開啟的頁面可能要重新整理。

## 事後

- 記錄時間、症狀、影響訂單，匯出 Workers 記錄。
- 核對該時段金流商交易與訂單狀態。
- 找到原因並重跑 CF-2 後，才能再次切換。

## 尚未演練

A 段已演練。B 段需要更動正式 DNS，**尚未演練**。切換前應先用測試子網域走一遍。
