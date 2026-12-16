# 上線驗收表

更新：2026-12-16　結論：**尚不具備正式營運條件**（有 BLOCKED 項目）

狀態：PASS＝已驗證；BLOCKED＝需要 owner 或外部條件；FAIL＝未通過；NOT APPLICABLE＝不適用。
PASS 指程式在測試環境通過，不代表已部署到正式站。

## 程式
| 項目 | 狀態 | 依據 |
|---|---|---|
| 型別檢查、ESLint、正式版建置 | PASS | CI `verify` |
| 單元與整合測試 | PASS | 297 項（API 276、前台 21），另有 8 項 Workers 入口測試，使用真實 PostgreSQL |
| 端對端測試 | PASS | 31 項，真實 Chrome，在 Node 與 Cloudflare Workers 各執行一次：大量瀏覽、購物、選門市、付款通知、貨到付款、後台兩步驟驗證 |
| 真實 Workers：CSP nonce、存取控制、安全標頭、付款表單、回滾 | PASS | [驗收結果](../cloudflare/08-live-acceptance.md) |
| 缺少 `SSR_API_KEY` 時阻擋部署 | PASS | Workers、Vercel 正式建置（CI 檢查）與 API 皆拒絕；不符時留下錯誤紀錄 |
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
| 藍新沙箱：實際刷卡、ATM 取號與入帳、當天全額退款 | PASS | 2026-12-16，[驗收紀錄](../newebpay-staging.md) |
| 藍新沙箱：以整合版本複測 | BLOCKED | 第一輪使用藍新分支 `d156e8a`，整合版本尚未部署到 staging |
| 藍新沙箱：請款後部分退款、ATM 逾期 | BLOCKED | 須等待請款與繳費期限，最快 12-17、12-18 |
| 藍新沙箱：授權失敗後重新付款 | BLOCKED | 沙箱無法產生授權失敗，目前只有自動測試 |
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
| 關閉「合併即上線」 | BLOCKED | 目前合併 `main` 會立刻部署正式站，見[發布流程](../release/README.md) |
| 備份、還原演練並套用 migration 0000–0005 | BLOCKED | [流程](../release/database-runbook.md)；本機已演練，正式資料尚未 |
| 寄信功能 | BLOCKED | 管理員設定兩步驟驗證時需要收信 |
| 確認 API 看到的是真實 IP | BLOCKED | 部署後查看後台環境資訊，必要時設定 `CLIENT_IP_HEADER`；須先設定 [`SSR_API_KEY`](environment-inventory.md) |
| Google 登入 | BLOCKED | 需在預覽站以真實帳號測試 |
| GitHub、Neon、R2、各平台兩步驟驗證 | BLOCKED | [清單](supply-chain.md) |
| 隱私權政策與退換貨條款 | BLOCKED | 需由法律專業人士審閱 |
| 庫存保留與貨到付款規則 | PASS | 已依 owner 規格實作並測試，見 [ADR 0003](../adr/0003-inventory-and-cod-policy.md) |
| Workers Paid、正式 DNS 切換 | BLOCKED | 需要 owner 核准，見[決策報告](../cloudflare/09-cutover-decision.md) |
| Render、Vercel 的 log 保存天數 | BLOCKED | 由平台方案決定，程式無法控制，見[說明](data-processing.md) |

## 藍新正式啟用關卡
全部為 PASS 才可請 owner 核准。**核准前 `NEWEBPAY_PRODUCTION_ENABLED` 維持關閉。**

| 條件 | 狀態 | 依據 |
|---|---|---|
| SEC-0～SEC-10 完整整合 | BLOCKED | 各 PR CI 通過，尚未合併 |
| 藍新 PR #17～#20 的 CI 通過 | PASS | 以各 PR 最新 commit 為準；#20 含安全修正，不可略過 |
| 整合分支含 #20 並重跑完整 CI | PASS | `release/sec-cloudflare`，以 PR #16 最新 commit 為準 |
| 完整回歸測試 | PASS | 單元、整合、端對端，已在整合分支重跑 |
| migration 0005 與回復 | PASS | [已演練](../newebpay-runbook.md)；正式庫備份與還原演練仍待 owner |
| 沙箱實際交易 | BLOCKED（部分完成） | [驗收紀錄](../newebpay-staging.md) |
| 重複付款處理 | PASS | 自動測試與[處理程序](../newebpay-runbook.md)；沙箱已確認沿用編號可行，且兩台裝置只會成立一筆 |
| 查詢限制與恢復 | PASS | [機制](../adr/0004-newebpay.md)；已以 3 個獨立程序驗證 |
| 隱私權政策、退換貨條款 | BLOCKED | 須由專業人士審閱 |
| 藍新正式商店與付款工具核准 | BLOCKED | 申請中 |
| `api.shop.nanguado.com` 生效並更新 `API_BASE_URL` | BLOCKED | 名稱已決定；[DNS 變更](../adr/0005-api-domain.md)待 owner 核准 |
| 正式金鑰由 owner 設定 | BLOCKED | 不可早於核准 |
| 正式收款開關關閉 | PASS | 預設關閉；測試確認缺任一條件即停用 |

## 部署順序
1. 更換管理員密碼，備份資料庫
2. 設定 Render 環境變數，並在 Vercel 設定相同的 `SSR_API_KEY`
3. 套用 migration（只新增，舊版程式仍可運作）
4. 合併與部署，依[發布流程](../release/README.md)執行（**所有人會被登出**）
5. 管理員登入並設定兩步驟驗證，保存復原碼
6. 檢查：後台環境資訊、選門市、Google 登入、寄信
7. 以小額真實交易驗收付款、物流與退款，再將上表更新為 PASS

回滾：在 Vercel 與 Render 重新部署前一版；資料庫不需還原。付款紀錄已開始寫入後，回滾前請先看 [ADR 0002](../adr/0002-payment-engine.md)。
