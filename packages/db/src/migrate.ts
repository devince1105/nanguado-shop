import { readdirSync, readFileSync } from "fs";
import { resolve } from "path";
import { Pool } from "pg";

const DIR = resolve(__dirname, "../migrations");

/** 依檔名順序套用 migrations/*.sql；每個檔案一個交易，並以 advisory lock 防止同時執行 */
export async function runMigrations(url: string, log: (m: string) => void = console.log, dryRun = false) {
  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(727001)");
    const { rows: t } = await client.query("SELECT to_regclass('public.schema_migrations') AS t");
    const done = new Set<string>(
      t[0].t ? (await client.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name) : [],
    );
    const pending = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort().filter((f) => !done.has(f));
    if (dryRun) {
      log(`待套用：${pending.join(", ") || "（無）"}`);
      return pending;
    }
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    for (const file of pending) {
      await client.query("BEGIN");
      try {
        await client.query(readFileSync(resolve(DIR, file), "utf8"));
        await client.query("INSERT INTO schema_migrations(name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        log(`✅ ${file}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`${file} 套用失敗，已回滾：${(err as Error).message}`, { cause: err });
      }
    }
    return pending;
  } finally {
    await client.query("SELECT pg_advisory_unlock(727001)").catch(() => undefined);
    client.release();
    await pool.end();
  }
}
