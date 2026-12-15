import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runMigrations } from "../../../packages/db/src/migrate";

const url = process.env.DATABASE_URL!;
const quiet = () => undefined;
let pool: Pool;
beforeAll(() => {
  pool = new Pool({ connectionString: url, max: 1 });
});
afterAll(() => pool.end());

it("重複執行不會有任何變更，且每個檔案都有 checksum", async () => {
  expect(await runMigrations(url, quiet)).toEqual([]);
  const { rows } = await pool.query("SELECT checksum FROM schema_migrations");
  expect(rows.length).toBeGreaterThan(3);
  expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.checksum))).toBe(true);
});

it("已套用的檔案被修改、遺失或插入較早的檔案時停止", async () => {
  const { rows } = await pool.query("SELECT name, checksum FROM schema_migrations WHERE name LIKE '0001%'");
  const { name, checksum } = rows[0];
  await pool.query("UPDATE schema_migrations SET checksum = 'x' WHERE name = $1", [name]);
  await expect(runMigrations(url, quiet)).rejects.toThrow(/內容被修改/);
  await pool.query("DELETE FROM schema_migrations WHERE name = $1", [name]);
  await expect(runMigrations(url, quiet)).rejects.toThrow(/重新編號/);
  await pool.query("INSERT INTO schema_migrations(name, checksum) VALUES ($1, $2), ('9999_unknown.sql', 'x')", [name, checksum]);
  await expect(runMigrations(url, quiet)).rejects.toThrow(/沒有這個檔案/);
  await pool.query("DELETE FROM schema_migrations WHERE name = '9999_unknown.sql'");
  expect(await runMigrations(url, quiet)).toEqual([]);
});
