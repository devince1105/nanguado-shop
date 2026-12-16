# 安全強化紀錄（公開版）

此 repo 為公開：這裡只放可公開的修復紀錄，不放漏洞細節、重現方式、金鑰或個資。完整稽核報告存放於私有位置。

參考基準：OWASP ASVS Level 2、OWASP API Security Top 10、OWASP Cheat Sheet Series。

| 階段 | 內容 | 資料庫遷移 |
|---|---|---|
| SEC-0 | 移除預設帳密、設定驗證、金流 fail closed、CI、SQL migration 流程 | `0000`（基準線，不改既有資料） |
| SEC-1 | 可撤銷 Session、雜湊且限次的驗證碼、帳號/IP/全域限制、密碼政策、帳號停用 | `0001`（新增資料表；清除未使用的舊驗證碼） |
| SEC-2 | 共用付款引擎：交易綁定、冪等、並行鎖定、合法狀態轉換、對帳、退款、可重試的後續作業 | `0002`（新增欄位與資料表，回填既有訂單） |
| SEC-3 | 所有輸入改用 class DTO 並拒絕未知欄位；購物車擁有權檢查；上傳依檔頭判斷格式；請求大小與分頁上限 | 無 |
| SEC-4 | 購物車結帳原子化、下單與貨到付款上限、後台改庫存的版本檢查 | 無 |
| SEC-5 | 前台 nonce CSP 與安全標頭；修正登入後的任意導向；瀏覽器不再快取電話與地址（[說明](browser-security.md)） | 無 |
| SEC-6 | log 統一遮罩與請求編號；沙箱不送真實個資；隱私權政策與實際處理一致（[盤點](data-processing.md)） | 無 |
| SEC-7 | 更新有弱點的套件、套件發布滿 7 天才安裝、CI 阻擋弱點、容器非 root（[說明](supply-chain.md)） | 無 |
| SEC-8 | 管理員兩步驟驗證、敏感操作重新驗證、操作紀錄、復原流程（[說明](admin-security.md)） | `0003` |
| SEC-9 | 端對端測試、[上線驗收表](launch-gate.md)；缺少寄件人資料時停用超商取貨 | 無 |
| SEC-10 | 下單保留庫存與逾期取消、貨到付款規則、紀錄保存期限（[ADR 0003](../adr/0003-inventory-and-cod-policy.md)） | `0004`（只新增欄位） |
| 藍新金流 | 信用卡與 ATM、對帳、退款；預設關閉（[ADR 0004](../adr/0004-newebpay.md)、[操作手冊](../newebpay-runbook.md)） | `0005`（新增欄位、放寬狀態檢查） |

## 資料庫遷移流程
`drizzle-kit push` 已停用，改用 `packages/db/migrations/*.sql`：
1. `pnpm --filter @repo/db migrate --dry-run` 檢視待套用項目。
2. 先在 Neon 建立還原點（branch），再於該 branch 試跑。
3. 對正式庫執行時必須帶 `CONFIRM_DB_HOST=<主機名稱>`。
4. 先遷移、再部署 API。遷移皆為向後相容的新增，舊版 API 仍可運作。
5. 新版 API 上線後執行 `pnpm --filter @repo/db reconcile`，補齊轉換期間由舊版處理的訂單；可重複執行。

每個檔案套用時會記錄 checksum。已套用的檔案被修改、遺失，或插入順序較早的檔案時，指令會停止。
失敗的檔案會整個回滾，修正後重跑即可；已套用的檔案一律以新的 migration 修正，不回頭改。

回滾：在 Render 重新部署前一版；新增的欄位與資料表可保留。再次升級後重跑 `reconcile`。

回滾到 SEC 之前的版本前，先設 `STOCK_HOLD_MINUTES=0` 並等 40 分鐘讓保留中的訂單結束。舊版不認得已保留的庫存，會在付款時重複扣減，取消時也不會回補。
