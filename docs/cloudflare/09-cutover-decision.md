# 正式切換決策報告（2026-12-16）

## 建議：目前不切換
程式整合與真實 Workers 的自動驗收已通過，技術上可行。但**正式站仍在執行安全強化前的版本**，且沙箱金流、Google 登入與寄信尚未實測。

建議順序：
1. 完成 staging 與藍新沙箱驗收。
2. 整合版本先在 **Vercel** 上線並穩定運作（[發布流程](../release/README.md)）。
3. 升級 Workers Paid，以正式網域的測試子網域再驗收一次。
4. 依[切換檢查表](05-cutover-checklist.md)換主機。

不要在同一天更換程式版本與主機，否則出問題時難以判斷原因。

## 比較
| | 留在 Vercel | 搬到 Workers |
|---|---|---|
| 每月費用 | Pro US$20（Hobby 不允許商用） | Paid US$5 起 |
| 速度 | 530–590 ms | 386–601 ms（[條件](08-live-acceptance.md)） |
| 相容性 | 現況 | 同一套測試兩邊都通過 |
| 回復 | — | Worker 回滾約 2 秒（已演練）；退回 Vercel 需改 DNS（**未演練**） |
| 主要風險 | 無新增 | OpenNext 須跟隨 Next.js 升級；官方重心轉向 vinext |

## 關卡
| 關卡 | 狀態 |
|---|---|
| 單元、整合、端對端、安全回歸 | PASS |
| 真實 Workers：CSP、標頭、存取控制、付款表單 | PASS |
| 缺少必要金鑰時阻擋部署 | PASS |
| Worker 版本回滾 | PASS |
| 藍新沙箱、Google 登入、R2 上傳、寄信 | BLOCKED：需要 staging 與測試帳號 |
| 正式資料庫備份、還原演練、migration | BLOCKED：需要 owner |
| 整合版本先在 Vercel 穩定運作 | BLOCKED：需要 owner 核准上線 |
| Workers Paid | BLOCKED：需要 owner 升級 |
| 正式 DNS、退回 Vercel 演練 | BLOCKED：需要 owner 核准 |

完整清單見[上線驗收表](../security/launch-gate.md)與 [owner 待辦](../release/owner-actions.md)。
