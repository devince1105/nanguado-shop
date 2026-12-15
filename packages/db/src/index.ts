import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export * from "./schema";
export { schema };
export { passwordProblem, adminPasswordProblem } from "./password-policy";

export type Database = NodePgDatabase<typeof schema>;
/** 交易內的 client；需要可組合（同一交易）的函式一律接受 DbOrTx */
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type DbOrTx = Database | Tx;

let _pool: Pool | null = null;
let _db: Database | null = null;

/**
 * 取得 DB client（lazy 初始化，確保呼叫端已載入 .env）。
 * 使用 TCP 連線池而非 neon-http：金流與庫存需要真正的互動式交易與 row lock。
 */
export function getDb(): Database {
  if (!_db) {
    const url = process.env.DATABASE_URL;
    if (!url) {
      throw new Error("DATABASE_URL 未設定，請確認專案根目錄的 .env");
    }
    _pool = new Pool({
      connectionString: url,
      max: Number(process.env.DATABASE_POOL_MAX) || 10,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 30_000,
    });
    // 閒置連線被 Neon 中斷時不可讓整個行程崩潰；不輸出連線字串
    _pool.on("error", (err) => console.error("[db] 閒置連線錯誤：", err.message));
    _db = drizzle(_pool, { schema });
  }
  return _db;
}

export async function closeDb(): Promise<void> {
  await _pool?.end();
  _pool = null;
  _db = null;
}
