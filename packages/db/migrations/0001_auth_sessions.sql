-- SEC-1：可撤銷 Session、雜湊驗證碼、帳號層級頻率限制。只新增，不改動既有資料。
ALTER TABLE users ADD COLUMN IF NOT EXISTS disabled_at timestamptz;

CREATE TABLE IF NOT EXISTS sessions (
  id varchar(36) PRIMARY KEY,
  user_id varchar(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason varchar(40),
  user_agent varchar(255)
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS auth_codes (
  id varchar(36) PRIMARY KEY,
  email varchar(255) NOT NULL,
  purpose varchar(20) NOT NULL CHECK (purpose IN ('register', 'reset')),
  code_hash varchar(64) NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- 同一用途永遠只有一組有效驗證碼，重寄即覆蓋舊碼
  UNIQUE (email, purpose)
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key varchar(64) PRIMARY KEY,
  count integer NOT NULL,
  reset_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limits_reset_idx ON rate_limits(reset_at);

-- 舊表的明文驗證碼立即失效（資料表保留供舊版回滾使用）
DELETE FROM verification_codes;
