# 瀏覽器端安全

## 標頭
| 標頭 | 設定位置 | 說明 |
|---|---|---|
| Content-Security-Policy | `apps/web/middleware.ts`、`lib/csp.ts` | 腳本需帶每次請求的 nonce；不允許 inline 與 eval |
| HSTS、X-Frame-Options、Referrer-Policy、Permissions-Policy、COOP 等 | `apps/web/next.config.ts` | 全站套用 |
| API 的 CSP | `apps/api/src/app.setup.ts` | `default-src 'none'` |

新增外部服務時，只在 `lib/csp.ts` 加入**必要的完整網域**，不使用萬用字元。

已接受的放寬：
- `style-src 'unsafe-inline'`：React 的 style 屬性與 Google 登入按鈕需要。
- `img-src https:`：後台可填入任意 https 圖片網址。

## 瀏覽器儲存
| 鍵 | 內容 | 登出時 |
|---|---|---|
| `nanguado-token` | 可撤銷的登入憑證。改為 HttpOnly cookie 的計畫見 ADR 0001 | 清除，並在伺服器撤銷 |
| `nanguado-user` | id、email、姓名、角色。不含電話與地址 | 清除 |
| `nanguado-session-id` | 訪客購物車識別碼 | 重新產生 |
| 收藏清單 | 商品 id | 保留 |

## 跨視窗與導向
- 門市選擇結果只接受來自 API 網域的訊息；API 只傳送給前台網域。
- 登入後的 `redirect` 只允許站內路徑（`lib/safe-redirect.ts`）。
