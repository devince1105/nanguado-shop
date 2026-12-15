import { Pool } from "pg";
import { runMigrations } from "../../../packages/db/src/migrate";

export default async function setup() {
  const url = process.env.TEST_DATABASE_URL ?? "postgresql://postgres@127.0.0.1:55432/shop_test";
  const { hostname, pathname } = new URL(url);
  // 測試會清空 schema：只允許本機且名稱含 test 的資料庫
  if (!["localhost", "127.0.0.1"].includes(hostname) || !pathname.includes("test")) {
    throw new Error("TEST_DATABASE_URL 必須是本機的測試資料庫");
  }
  const pool = new Pool({ connectionString: url, max: 1 });
  await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await pool.end();
  await runMigrations(url, () => undefined);
  const again = await runMigrations(url, () => undefined);
  if (again.length) throw new Error("migration 不是冪等的");
}
