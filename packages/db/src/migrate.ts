import { createHash } from "crypto";
import { readdirSync, readFileSync } from "fs";
import { resolve } from "path";
import { Pool } from "pg";

const DIR = resolve(__dirname, "../migrations");

/** 換行格式不影響內容 */
const checksum = (file: string) =>
  createHash("sha256").update(readFileSync(resolve(DIR, file), "utf8").replace(/\r\n/g, "\n")).digest("hex");

/** 依檔名順序套用 migrations/*.sql；每個檔案一個交易，並以 advisory lock 防止同時執行 */
export async function runMigrations(url: string, log: (m: string) => void = console.log, dryRun = false) {
  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(727001)");
    const { rows: t } = await client.query("SELECT to_regclass('public.schema_migrations') AS t");
    const applied: { name: string; checksum?: string | null }[] = t[0].t
      ? (await client.query("SELECT * FROM schema_migrations ORDER BY name")).rows
      : [];
    const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
    for (const { name, checksum: saved } of applied) {
      if (!files.includes(name)) throw new Error(`資料庫已套用 ${name}，但程式中沒有這個檔案；請確認版本是否過舊`);
      if (saved && saved !== checksum(name)) throw new Error(`${name} 套用後內容被修改；請改以新的 migration 修正`);
    }
    const done = new Set(applied.map((r) => r.name));
    const pending = files.filter((f) => !done.has(f));
    const last = applied.at(-1)?.name;
    if (last && pending.some((f) => f < last)) throw new Error(`有順序早於 ${last} 的檔案尚未套用，請重新編號`);
    if (dryRun) {
      log(`待套用：${pending.join(", ") || "（無）"}`);
      return pending;
    }
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    await client.query("ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum text");
    for (const file of pending) {
      await client.query("BEGIN");
      try {
        await client.query(readFileSync(resolve(DIR, file), "utf8"));
        await client.query("INSERT INTO schema_migrations(name, checksum) VALUES ($1, $2)", [file, checksum(file)]);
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
