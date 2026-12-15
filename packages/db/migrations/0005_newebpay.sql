-- 藍新金流：付款方式、取號資訊、請退款狀態。只新增欄位並放寬狀態檢查，既有資料不變。
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS method varchar(20);
-- 繳費帳號 / 代碼與期限（ATM、超商）；不含付款人資料
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS instructions jsonb;
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS payable_until timestamptz;
-- 供應商回報的請款、退款與預計撥款日，與訂單出貨狀態無關
ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS settlement jsonb;

-- expired：供應商確認查無交易且付款頁已失效，不再查詢
ALTER TABLE payment_attempts DROP CONSTRAINT IF EXISTS payment_attempts_status_check;
ALTER TABLE payment_attempts ADD CONSTRAINT payment_attempts_status_check
  CHECK (status IN ('created', 'failed', 'expired', 'paid', 'exception'));

-- submitted：供應商已受理，等待銀行完成
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS note varchar(200);
ALTER TABLE refunds DROP CONSTRAINT IF EXISTS refunds_status_check;
ALTER TABLE refunds ADD CONSTRAINT refunds_status_check
  CHECK (status IN ('processing', 'submitted', 'succeeded', 'failed', 'unknown', 'manual_required'));
