# ADR 0001：Session 與 Token 策略

狀態：第一階段已實作；第二階段待 owner 完成網域設定

## 背景
原本使用 7 天 JWT，伺服器無法撤銷，token 存於 localStorage。前台在 `shop.nanguado.com`，API 在 `onrender.com`，屬於不同網站（cross-site）。

## 決定
**第一階段（本 PR）**：伺服器端 Session。JWT 只帶 Session ID，每次請求都向資料庫確認 Session、帳號狀態與角色。
- 改密碼、重設密碼、停用、刪除、角色變更、登出時立即失效。
- 會員 7 天；管理員 8 小時，閒置 1 小時即失效。

因為每次請求都驗證 Session，短效 access token 加 refresh rotation 在此架構沒有額外的撤銷效益，故不採用。

**第二階段**：改為 `HttpOnly; Secure; SameSite=Lax` cookie，讓前端程式讀不到 token。
前提是 API 與前台同網站，例如 `api.shop.nanguado.com`。在現況下它會是第三方 cookie，Safari 等瀏覽器會封鎖，登入將直接失效。
屆時需一併加入 CSRF 防護（SameSite + Origin 檢查）與 CORS credentials。

## 剩餘風險
第二階段完成前，若前台出現 XSS，token 仍可能被讀取。以 CSP、輸出跳脫與較短的管理員 Session 降低風險。
