# Owner 待辦

## A. 現在就該做（不需等部署）
- [ ] 更換正式站管理員密碼（14 字元以上）。舊密碼曾公開在 Git 歷史
- [ ] 檢查後台是否有不認得的管理員
- [ ] GitHub、Vercel、Render、Neon、Cloudflare、Resend、Google、綠界開啟兩步驟驗證

## B. 合併到 `main` 之前
- [ ] 關閉 Vercel 正式網域自動指派、Render Auto-Deploy，並設定 `main` 分支保護（[說明](README.md)）
- [ ] 確認 Render 的 Build／Start 指令與 Node 版本（需 20 以上，建議 22，與 CI 相同），並查明為何 7 月 20 日之後的 `main` 沒有部署
- [ ] 依[環境變數表](environment-matrix.md)設定 Render 與 Vercel
- [ ] 依[憑證更換清單](../security/credential-rotation-checklist.md)更換金鑰
- [ ] 確認 Neon 的還原期限，並完成一次還原演練（[步驟](database-runbook.md)）
- [ ] 確認寄信可用：管理員設定兩步驟驗證時需要收信

## C. 正式收款之前
- [ ] staging API 與資料庫已建立（[紀錄](../newebpay-staging.md)）。還需要 R2 bucket、Google OAuth 與寄信設定，補測：Google 登入、物流建單、R2 上傳、寄信，並以整合版本複測付款與退款
- [ ] 決定是否接受「刷卡失敗」只有模擬測試（藍新沙箱無法產生）
- [ ] 將 Vercel 其他分支的 Preview 改用 staging API（目前只有藍新分支已設定，其餘連到正式 API）
- [ ] 取得綠界正式商店金鑰，完成小額付款與退款
- [ ] 藍新：商店審核通過並提供官方串接文件
- [ ] 隱私權政策、退換貨條款與個資保存方式由專業人士審閱
- [ ] 確認 Render、Vercel 的 log 保存天數
- [ ] Vercel Hobby 方案不允許商業使用：升級 Pro，或改用 Cloudflare Workers

## D. Cloudflare 切換之前
- [ ] 啟用 Workers Paid（每月 US$5 起）並設定用量通知
- [ ] 核准[切換檢查表](../cloudflare/05-cutover-checklist.md)
- [ ] R2 改用自訂網域：`r2.dev` 網址有限速，不適合正式環境
