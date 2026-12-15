# 上線驗收表

更新：2026-12-15　結論：**尚不具備正式營運條件**（有 BLOCKED 項目）

狀態：PASS＝已驗證；BLOCKED＝需要 owner 或外部條件；FAIL＝未通過；NOT APPLICABLE＝不適用。
PASS 指程式在測試環境通過，不代表已部署到正式站。

## 程式
| 項目 | 狀態 | 依據 |
|---|---|---|
| 型別檢查、ESLint、正式版建置 | PASS | CI `verify` |
| 單元與整合測試 | PASS | 266 項（API 248、前台 18），使用真實 PostgreSQL |
| 端對端測試 | PASS | 26 項，真實 Chrome：大量瀏覽、購物、選門市、付款通知、貨到付款、後台兩步驟驗證 |
| 登入、Session 撤銷、帳號復原 | PASS | `auth.test.ts` |
| 權限：會員看不到他人資料、後台路由全數受保護 | PASS | `validation.test.ts` 自動比對所有後台路由 |
| 付款通知：偽造簽章、竄改金額、重送 | PASS | `payments.test.ts`、`checkout.spec.ts` |
| 並行：庫存不超賣、付款不重複入帳、驗證碼不重複使用 | PASS | `inventory`、`payments`、`admin-security` 測試 |
| log 不含個資與金鑰 | PASS | `privacy.test.ts` 檢查實際輸出 |
| 安全標頭與 CSP | PASS | `shop.spec.ts`；測試期間無 CSP 違規 |
| 前台金鑰只影響公開讀取額度，且不會外洩 | PASS | [驗證項目](ssr-api-key.md) |
| migration 順序與內容檢查 | PASS | `migrations.test.ts`；已套用的檔案被修改時拒絕執行 |
| 舊資料相容性 | PASS | 以現行正式版程式建立含舊訂單的資料庫演練：訂單內容不變，舊版 API 在遷移後仍通過付款冒煙測試 |
| 套件弱點 | PASS | 正式環境 0；建置工具 5 筆中等風險，見[說明](supply-chain.md) |
| 金鑰掃描 | PASS | 掃描完整 Git 歷史；已外洩的舊管理員密碼仍在歷史中，見下方 |
| 容器 | PASS | CI 確認可建置、非 root、缺少設定時拒絕啟動 |

## 金流、物流、發票
| 項目 | 狀態 | 說明 |
|---|---|---|
| 綠界沙箱：付款頁可開啟 | PASS | 本機瀏覽器確認 |
| 綠界沙箱：完整刷卡並收到通知 | BLOCKED | 需要可從外部連線的 staging |
| 綠界沙箱：建立物流單 | BLOCKED | 同上；Cloudflare 評估時以舊版程式驗證過 |
| 正式綠界金流、物流 | BLOCKED | 需要正式商店金鑰與小額實測 |
| 電子發票 | NOT APPLICABLE | 目前停用；啟用前須另行驗收 |
| 藍新金流：信用卡、ATM、查詢、退款 | PASS | 依官方手冊 NDNF-1.2.6 實作；官方向量與模擬測試見 `newebpay.test.ts`；瀏覽器流程見 `e2e/newebpay`。[操作手冊](../newebpay-runbook.md) |
| 藍新沙箱：實際刷卡與 ATM 取號 | BLOCKED | 需要 owner 在 staging 設定沙箱商店金鑰 |
| 藍新正式收款 | BLOCKED | 等待商店審核與 owner 核准；預設關閉 |
| PAYUNi | NOT APPLICABLE | 暫緩 |
| 線上退款 API | BLOCKED | 綠界於其後台執行；藍新信用卡已實作但預設關閉，須沙箱驗收 |

## 上線前由 owner 完成
| 項目 | 狀態 | 說明 |
|---|---|---|
| 更換正式站管理員密碼 | BLOCKED | **最優先，不需等待部署**。舊密碼曾公開在 Git 歷史 |
| 檢查是否有不認得的管理員 | BLOCKED | 查詢語法在非公開的稽核報告 |
| 更換其他金鑰 | BLOCKED | [更換清單](credential-rotation-checklist.md) |
| Render 環境變數 | BLOCKED | [環境清單](environment-inventory.md)；缺少必要設定時 API 會拒絕啟動 |
| 備份並套用 migration 0000–0005 | BLOCKED | [流程](README.md) |
| 寄信功能 | BLOCKED | 管理員設定兩步驟驗證時需要收信 |
| 確認 API 看到的是真實 IP | BLOCKED | 部署後查看後台環境資訊，必要時設定 `CLIENT_IP_HEADER`；須先設定 [`SSR_API_KEY`](environment-inventory.md) |
| Google 登入 | BLOCKED | 需在預覽站以真實帳號測試 |
| GitHub、Neon、R2、各平台兩步驟驗證 | BLOCKED | [清單](supply-chain.md) |
| 隱私權政策與退換貨條款 | BLOCKED | 需由法律專業人士審閱 |
| 庫存保留與貨到付款規則 | PASS | 已依 owner 規格實作並測試，見 [ADR 0003](../adr/0003-inventory-and-cod-policy.md) |
| Render、Vercel 的 log 保存天數 | BLOCKED | 由平台方案決定，程式無法控制，見[說明](data-processing.md) |

## 部署順序
1. 更換管理員密碼，備份資料庫
2. 設定 Render 環境變數，並在 Vercel 設定相同的 `SSR_API_KEY`
3. 套用 migration（只新增，舊版程式仍可運作）
4. 依序合併 PR，前後端一起部署（**所有人會被登出**）
5. 管理員登入並設定兩步驟驗證，保存復原碼
6. 檢查：後台環境資訊、選門市、Google 登入、寄信
7. 以小額真實交易驗收付款、物流與退款，再將上表更新為 PASS

回滾：在 Vercel 與 Render 重新部署前一版；資料庫不需還原。付款紀錄已開始寫入後，回滾前請先看 [ADR 0002](../adr/0002-payment-engine.md)。
