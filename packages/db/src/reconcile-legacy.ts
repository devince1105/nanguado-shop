import type { Client } from "pg";

/**
 * 補齊由舊版 API 處理的訂單（migration 後到新版上線前，或回滾期間）。
 * 新版處理的訂單一定有對應狀態的付款紀錄，不會被選到；可重複執行。
 */
export async function reconcileLegacyOrders(client: Pick<Client, "query">) {
  await client.query("BEGIN");
  try {
    // 只處理舊版的痕跡：已付款但沒有任何成功的付款紀錄，或貨到付款卻未標記為 cod
    await client.query(`
      CREATE TEMP TABLE legacy ON COMMIT DROP AS
      SELECT o.id, o.payment_type IS NOT DISTINCT FROM 'CVS_COD' AS cod FROM orders o
      WHERE o.payment_type IS DISTINCT FROM 'Manual' AND (
        (o.payment_type = 'CVS_COD' AND NOT EXISTS (SELECT 1 FROM payment_attempts a WHERE a.order_id = o.id AND a.provider = 'cod'))
        OR (o.is_paid AND o.payment_type IS DISTINCT FROM 'CVS_COD'
            AND NOT EXISTS (SELECT 1 FROM payment_attempts a WHERE a.order_id = o.id AND a.status IN ('paid', 'exception'))))`);
    // 舊版重新付款只更換訂單上的編號，因此以編號（而非訂單）判斷是否缺少紀錄；待付款訂單以換號時間起算，才會自動對帳
    const inserted = await client.query(`
      INSERT INTO payment_attempts (id, order_id, merchant_trade_no, created_at)
      SELECT gen_random_uuid(), o.id, o.merchant_trade_no, CASE WHEN o.status = 'pending' THEN o.updated_at ELSE o.created_at END FROM orders o
      WHERE NOT EXISTS (SELECT 1 FROM payment_attempts a WHERE a.merchant_trade_no = o.merchant_trade_no)
      ON CONFLICT (merchant_trade_no) DO NOTHING`);
    const items = await client.query(`
      UPDATE order_items i SET stock_deducted = i.quantity FROM orders o, legacy l
      WHERE o.id = i.order_id AND l.id = o.id AND i.stock_deducted = 0 AND o.status NOT IN ('cancelled', 'refunded')`);
    const attempts = await client.query(`
      UPDATE payment_attempts a
      SET amount = coalesce(a.amount, o.total_amount),
          provider = CASE WHEN l.cod THEN 'cod' ELSE a.provider END,
          status = CASE WHEN l.id IS NOT NULL AND NOT l.cod AND a.merchant_trade_no = o.merchant_trade_no THEN 'paid' ELSE a.status END,
          payment_type = CASE WHEN l.id IS NOT NULL AND a.merchant_trade_no = o.merchant_trade_no THEN o.payment_type ELSE a.payment_type END,
          paid_at = CASE WHEN l.id IS NOT NULL AND o.is_paid AND a.merchant_trade_no = o.merchant_trade_no THEN o.paid_at AT TIME ZONE 'UTC' ELSE a.paid_at END
      FROM orders o LEFT JOIN legacy l ON l.id = o.id
      WHERE o.id = a.order_id AND (l.id IS NOT NULL OR a.amount IS NULL)`);
    await client.query("COMMIT");
    return { inserted: inserted.rowCount ?? 0, items: items.rowCount ?? 0, attempts: attempts.rowCount ?? 0 };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}
