-- SEC-8：管理員兩步驟驗證與操作紀錄。只新增，不改動既有資料。
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS mfa_at timestamptz;

CREATE TABLE IF NOT EXISTS admin_mfa (
  user_id varchar(36) PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- AES-256-GCM 加密後的 TOTP 金鑰；confirmed_at 有值才算啟用
  secret text,
  confirmed_at timestamptz,
  pending_secret text,
  -- 已使用過的最後一個時間區段，防止同一組驗證碼重複使用
  last_step bigint NOT NULL DEFAULT 0,
  recovery_hashes text[] NOT NULL DEFAULT '{}'
);

ALTER TABLE auth_codes DROP CONSTRAINT IF EXISTS auth_codes_purpose_check;
ALTER TABLE auth_codes ADD CONSTRAINT auth_codes_purpose_check CHECK (purpose IN ('register', 'reset', 'mfa'));

-- 不設外鍵：帳號或資料刪除後，紀錄仍須保留
CREATE TABLE IF NOT EXISTS admin_audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  actor_id varchar(36),
  action varchar(120) NOT NULL,
  target_id varchar(64),
  result varchar(20) NOT NULL CHECK (result IN ('started', 'success', 'failed')),
  changes jsonb,
  ip varchar(64),
  request_id varchar(36)
);
CREATE INDEX IF NOT EXISTS admin_audit_log_target_idx ON admin_audit_log(target_id);
