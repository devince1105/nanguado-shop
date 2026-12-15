import { resolve } from "path";
import * as dotenv from "dotenv";
import { runMigrations } from "./migrate";

dotenv.config({ path: resolve(__dirname, "../../../.env") });

const url = process.env.DATABASE_URL;
const dryRun = process.argv.includes("--dry-run");
if (!url) {
  console.error("❌ DATABASE_URL 未設定");
  process.exit(1);
}
const host = new URL(url).hostname;
const isLocal = ["localhost", "127.0.0.1", "db"].includes(host);
// 遠端資料庫必須明確確認主機名稱，避免誤對正式庫執行
if (!isLocal && !dryRun && process.env.CONFIRM_DB_HOST !== host) {
  console.error(`❌ 目標是遠端資料庫 ${host}。確認無誤後請加上 CONFIRM_DB_HOST=${host} 再執行。`);
  process.exit(1);
}
runMigrations(url, console.log, dryRun)
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("❌", (err as Error).message);
    process.exit(1);
  });
