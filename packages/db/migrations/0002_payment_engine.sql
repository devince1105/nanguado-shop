-- SEC-2：金流供應商中立的交易、事件、退款與背景工作。只新增欄位 / 資料表並回填，不刪除資料。

-- 付款嘗試：記錄實際使用的供應商，後續查詢、退款、通知都以此為準
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS provider varchar(20) NOT NULL DEFAULT 'ecpay';
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS mode varchar(12);
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS merchant_id varchar(20);
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS amount integer;
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS currency varchar(3) NOT NULL DEFAULT 'TWD';
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS status varchar(20) NOT NULL DEFAULT 'created';
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS provider_trade_no varchar(64);
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS payment_type varchar(50);
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS paid_at timestamptz;
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS refunded_amount integer NOT NULL DEFAULT 0;
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS check_count integer NOT NULL DEFAULT 0;
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS last_checked_at timestamptz;

UPDATE payment_attempts a
SET amount = o.total_amount,
    provider = CASE WHEN o.payment_type = 'CVS_COD' THEN 'cod' ELSE a.provider END,
    status = CASE WHEN o.is_paid AND o.merchant_trade_no = a.merchant_trade_no
                   AND o.payment_type IS DISTINCT FROM 'CVS_COD' AND o.payment_type IS DISTINCT FROM 'Manual'
                  THEN 'paid' ELSE a.status END,
    payment_type = CASE WHEN o.is_paid AND o.merchant_trade_no = a.merchant_trade_no THEN o.payment_type END,
    paid_at = CASE WHEN o.is_paid AND o.merchant_trade_no = a.merchant_trade_no THEN o.paid_at AT TIME ZONE 'UTC' END
FROM orders o
WHERE o.id = a.order_id AND a.amount IS NULL;

DO $$ BEGIN
  ALTER TABLE payment_attempts ADD CONSTRAINT payment_attempts_status_check
    CHECK (status IN ('created', 'failed', 'paid', 'exception'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE payment_attempts ADD CONSTRAINT payment_attempts_refund_check
    CHECK (refunded_amount >= 0 AND (amount IS NULL OR refunded_amount <= amount));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- 同一筆供應商交易不可對應到兩次付款嘗試
CREATE UNIQUE INDEX IF NOT EXISTS payment_attempts_provider_trade_key
  ON payment_attempts(provider, provider_trade_no) WHERE provider_trade_no IS NOT NULL;
CREATE INDEX IF NOT EXISTS payment_attempts_order_idx ON payment_attempts(order_id);

-- 通知 / 查詢紀錄（僅存必要欄位，不含個資）
CREATE TABLE IF NOT EXISTS payment_events (
  id varchar(36) PRIMARY KEY,
  provider varchar(20) NOT NULL,
  attempt_id varchar(36) REFERENCES payment_attempts(id) ON DELETE SET NULL,
  source varchar(20) NOT NULL,
  outcome varchar(40) NOT NULL,
  summary jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payment_events_attempt_idx ON payment_events(attempt_id);

CREATE TABLE IF NOT EXISTS refunds (
  id varchar(36) PRIMARY KEY,
  order_id varchar(36) NOT NULL REFERENCES orders(id),
  attempt_id varchar(36) NOT NULL REFERENCES payment_attempts(id),
  provider varchar(20) NOT NULL,
  amount integer NOT NULL CHECK (amount > 0),
  status varchar(20) NOT NULL CHECK (status IN ('processing', 'succeeded', 'failed', 'unknown', 'manual_required')),
  reason varchar(200),
  idempotency_key varchar(64) NOT NULL UNIQUE,
  provider_ref varchar(64),
  requested_by varchar(36),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS refunds_attempt_idx ON refunds(attempt_id);

-- 付款後的外部作業（發票 / 物流 / 通知信）：與付款同一交易寫入，可安全重試
CREATE TABLE IF NOT EXISTS order_jobs (
  id varchar(36) PRIMARY KEY,
  order_id varchar(36) NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  type varchar(20) NOT NULL CHECK (type IN ('invoice', 'logistics', 'paid_email')),
  status varchar(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  last_error varchar(300),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, type)
);
CREATE INDEX IF NOT EXISTS order_jobs_due_idx ON order_jobs(next_run_at) WHERE status IN ('pending', 'running');

-- 需要人工處理的訂單（例如取消後才收到付款）
ALTER TABLE orders ADD COLUMN IF NOT EXISTS review_reason varchar(40);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS review_at timestamptz;

-- 每個明細實際扣了多少庫存：避免重複扣減或重複回補
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = current_schema() AND table_name = 'order_items' AND column_name = 'stock_deducted') THEN
    ALTER TABLE order_items ADD COLUMN stock_deducted integer NOT NULL DEFAULT 0;
    UPDATE order_items i SET stock_deducted = i.quantity FROM orders o
    WHERE o.id = i.order_id AND (o.payment_type = 'CVS_COD' OR (o.is_paid AND o.payment_type IS DISTINCT FROM 'Manual'));
  END IF;
END $$;
