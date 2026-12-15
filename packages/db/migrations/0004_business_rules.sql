-- SEC-10：付款期限與庫存保留、未取貨紀錄。只新增欄位，既有訂單不受影響（保留期限為空即不會自動取消）。
ALTER TABLE orders ADD COLUMN IF NOT EXISTS stock_hold_expires_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_reason varchar(40);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS uncollected_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS completed_at timestamptz;
CREATE INDEX IF NOT EXISTS orders_stock_hold_idx ON orders(stock_hold_expires_at) WHERE status = 'pending' AND stock_hold_expires_at IS NOT NULL;
-- 人工解除貨到付款限制的時間；此前的未取貨不再計入
ALTER TABLE users ADD COLUMN IF NOT EXISTS cod_reset_at timestamptz;
