#!/usr/bin/env bash
# 初始化 staging 資料庫：建立資料表、測試商品與管理員。
# 只接受全新的空資料庫；輸入的連線字串與密碼不會顯示，也不會寫入檔案。
set -euo pipefail
cd "$(dirname "$0")/.."

read -rsp "貼上 staging 的 Neon 連線字串（不會顯示），再按 Enter：" DATABASE_URL; echo
# migration 須使用直接連線
DATABASE_URL="${DATABASE_URL/-pooler./.}"
export DATABASE_URL
# 隱藏 pg 套件的 SSL 版本提醒（目前仍會完整驗證憑證）
export NODE_NO_WARNINGS=1

CONFIRM_DB_HOST=$(node -e '
  try { const u = new URL(process.env.DATABASE_URL); if (!/^postgres(ql)?:$/.test(u.protocol)) throw 0; console.log(u.hostname) }
  catch { console.error("❌ 連線字串格式不正確，應以 postgresql:// 開頭"); process.exit(1) }')
export CONFIRM_DB_HOST
case "$CONFIRM_DB_HOST" in
  *ep-noisy-hall-aobrkw7a*) echo "❌ 這是正式資料庫，已停止"; exit 1 ;;
esac

(cd packages/db && node -e '
  const { Client } = require("pg");
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  c.connect()
    .then(() => c.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = $1", ["public"]))
    .then((r) => { if (r.rows[0].n) { console.error("❌ 資料庫不是空的，已停止。請確認是否貼到其他專案的連線字串"); process.exit(1) } return c.end() })
    .catch((e) => { console.error("❌ 無法連線：" + e.message); process.exit(1) });')

echo "目標主機：${CONFIRM_DB_HOST}（空資料庫）"
read -rp "確認是剛建立的 staging 專案？輸入 yes 繼續：" ok
[ "$ok" = "yes" ] || { echo "已取消"; exit 1; }

pnpm --filter @repo/db migrate
pnpm --filter @repo/db seed

read -rp "staging 管理員信箱：" ADMIN_EMAIL
export ADMIN_EMAIL
while true; do
  read -rsp "staging 管理員密碼（不會顯示，不可與正式站相同）：" ADMIN_PASSWORD; echo
  export ADMIN_PASSWORD
  pnpm --filter @repo/db seed:admin && break
  echo "請重新輸入密碼，或按 Ctrl+C 離開"
done
echo "✅ staging 資料庫已完成"
