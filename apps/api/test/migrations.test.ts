import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runMigrations } from "../../../packages/db/src/migrate";
import { reconcileLegacyOrders } from "../../../packages/db/src/reconcile-legacy";

const url = process.env.DATABASE_URL!;
const quiet = () => undefined;
let pool: Pool;
beforeAll(() => {
  pool = new Pool({ connectionString: url, max: 2 });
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

it("補齊舊版 API 在轉換期間處理的訂單，不影響新版訂單，且可重複執行", async () => {
  await pool.query(`INSERT INTO products(id, name, slug, price, stock) VALUES ('lp', '舊商品', 'legacy-p', 100, 9)`);
  const order = async (id: string, type: string | null, paid: boolean, attempt?: string) => {
    await pool.query(
      `INSERT INTO orders(id, merchant_trade_no, total_amount, status, is_paid, payment_type, paid_at, recipient_name, recipient_phone, recipient_email, recipient_address)
       VALUES ($1, $1, 100, $2, $3, $4, CASE WHEN $3 THEN now() END, 'a', 'b', 'c', 'd')`, [id, paid ? "paid" : "pending", paid, type]);
    await pool.query(`INSERT INTO order_items(id, order_id, product_id, product_name, unit_price, quantity) VALUES ($1, $1, 'lp', 'x', 100, 2)`, [id]);
    if (attempt) await pool.query(`INSERT INTO payment_attempts(id, order_id, merchant_trade_no, ${attempt.split("=")[0]}) VALUES ($1, $1, $1, ${attempt.split("=")[1]})`, [id]);
  };
  await order("L-paid", "Credit_CreditCard", true, "provider='ecpay'");
  await order("L-none", "Credit_CreditCard", true);
  await order("L-cod", "CVS_COD", false, "provider='ecpay'");
  await order("L-pending", null, false, "provider='ecpay'");
  await order("N-manual", "Manual", true, "amount=100");
  await order("N-exception", "Credit_CreditCard", true, "status='exception'");

  const state = async () =>
    (await pool.query(`SELECT o.id, a.provider, a.status, a.amount, i.stock_deducted AS stock FROM orders o JOIN payment_attempts a ON a.order_id = o.id
      JOIN order_items i ON i.order_id = o.id WHERE i.product_id = 'lp' ORDER BY o.id`)).rows.map((r) => Object.values(r).join("|"));
  const client = await pool.connect();
  try {
    await reconcileLegacyOrders(client);
    const first = await state();
    expect(first).toEqual([
      "L-cod|cod|created|100|2",
      "L-none|ecpay|paid|100|2",
      "L-paid|ecpay|paid|100|2",
      "L-pending|ecpay|created|100|0",
      "N-exception|ecpay|exception|100|0",
      "N-manual|ecpay|created|100|0",
    ]);
    expect(await reconcileLegacyOrders(client)).toEqual({ inserted: 0, items: 0, attempts: 0 });
    expect(await state()).toEqual(first);
  } finally {
    client.release();
    await pool.query("DELETE FROM order_items WHERE product_id = 'lp'");
    await pool.query("DELETE FROM orders WHERE id LIKE 'L-%' OR id LIKE 'N-%'");
    await pool.query("DELETE FROM products WHERE id = 'lp'");
  }
});

it("舊版重新付款會換新編號但不留紀錄：校正後兩組編號都對得到訂單", async () => {
  const order = async (id: string, paid: boolean) => {
    await pool.query(
      `INSERT INTO orders(id, merchant_trade_no, total_amount, status, is_paid, payment_type, paid_at, recipient_name, recipient_phone, recipient_email, recipient_address, created_at, updated_at)
       VALUES ($1::text, $1::text || '-new', 100, $2, $3, CASE WHEN $3 THEN 'Credit_CreditCard' END, CASE WHEN $3 THEN now() END, 'a', 'b', 'c', 'd', now() - interval '10 days', now())`, [id, paid ? "paid" : "pending", paid]);
    await pool.query(`INSERT INTO payment_attempts(id, order_id, merchant_trade_no, amount) VALUES ($1::text, $1::text, $1::text || '-old', 100)`, [id]);
  };
  await order("R-paid", true);
  await order("R-pending", false);
  const client = await pool.connect();
  try {
    expect(await reconcileLegacyOrders(client)).toMatchObject({ inserted: 2 });
    const { rows } = await pool.query(
      `SELECT merchant_trade_no AS no, status, amount, created_at > now() AT TIME ZONE 'UTC' - interval '3 days' AS recent FROM payment_attempts WHERE order_id LIKE 'R-%' ORDER BY 1`);
    expect(rows.filter((r) => r.no.endsWith("-new"))).toEqual([
      { no: "R-paid-new", status: "paid", amount: 100, recent: false },
      // 仍可能付款：以換號時間計算，才會在自動對帳的 3 天範圍內
      { no: "R-pending-new", status: "created", amount: 100, recent: true },
    ]);
    expect(rows.filter((r) => r.no.endsWith("-old")).map((r) => r.status)).toEqual(["created", "created"]);
    expect(await reconcileLegacyOrders(client)).toEqual({ inserted: 0, items: 0, attempts: 0 });
  } finally {
    client.release();
    await pool.query("DELETE FROM orders WHERE id LIKE 'R-%'");
  }
});
