# 憑證更換清單（由 owner 手動執行）

原則：先建立新憑證 → 更新部署平台 → 驗證 → 撤銷舊憑證。不要把值貼到 issue、PR、聊天或終端機紀錄。
完成後在私有紀錄填寫日期與執行人；本檔不記錄任何值。

| 順序 | 項目 | 位置 | 影響 |
|---|---|---|---|
| 1 | 管理員密碼（14 字元以上、不與他處共用） | 後台「帳號設定」，或以新 `ADMIN_PASSWORD` 執行 `seed:admin` | 舊密碼失效 |
| 2 | 檢查並移除不認得的管理員 | 後台「會員管理」 | — |
| 3 | `JWT_SECRET`（`openssl rand -base64 48`） | Render | **所有人會被登出**；管理員須以復原碼登入並重新設定驗證器 |
| 4 | Neon 資料庫密碼 | Neon → Roles，再更新 Render `DATABASE_URL` | 更新前 API 會短暫無法連線 |
| 5 | Cloudflare R2 金鑰（限單一 bucket、Object Read & Write） | Cloudflare → R2 → API Tokens | 圖片上傳 |
| 6 | Resend API key（限 Sending access、單一網域） | Resend → API Keys | 寄信 |
| 7 | 綠界金流 / 物流 / 發票 HashKey、HashIV | 綠界廠商後台 | 依綠界流程 |
| 8 | Google OAuth：確認授權網域只含正式站 | Google Cloud Console | — |
| 9 | 移除本機 `.env` 內的正式資料庫連線字串（含註解） | 本機 | — |

平台帳號（GitHub、Render、Vercel、Neon、Cloudflare、Resend、Google、綠界）全部開啟雙重驗證。

更換前若懷疑曾遭入侵：先匯出各平台存取與操作紀錄，再更換，以保留證據。
