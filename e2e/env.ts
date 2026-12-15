/** 端對端測試的固定環境：只使用本機服務與假資料，並清空所有外部服務設定 */
export const DATABASE_URL = process.env.E2E_DATABASE_URL ?? "postgresql://postgres@127.0.0.1:55432/shop_e2e";
export const API = "http://localhost:4000";
export const WEB = "http://localhost:3000";
export const PASSWORD = "correct-horse-battery-9";
export const BUYER = "buyer@example.com";
export const ADMIN = "boss@example.com";
export const NEW_ADMIN = "new-admin@example.com";
/** 會在測試中被升為管理員 */
export const MEMBER = "member@example.com";

export const SSR_API_KEY = "e2e-only-storefront-key-0123456789";

const BLANK = ["RESEND_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "GOOGLE_CLIENT_ID"];
const KINDS = ["ECPAY", "ECPAY_LOGISTICS", "ECPAY_INVOICE", "NEWEBPAY"];

export const apiEnv: Record<string, string> = {
  ...Object.fromEntries(BLANK.map((k) => [k, ""])),
  ...Object.fromEntries(KINDS.flatMap((p) => ["MODE", "MERCHANT_ID", "HASH_KEY", "HASH_IV"].map((k) => [`${p}_${k}`, ""]))),
  APP_ENV: "development",
  CLIENT_IP_HEADER: "x-test-ip",
  DATABASE_URL,
  JWT_SECRET: "test-only-0123456789-abcdefghijklmnopqrstuv",
  API_BASE_URL: API,
  WEB_BASE_URL: WEB,
  SSR_API_KEY,
  PAYMENT_PROVIDER: "ecpay",
  INVOICE_ENABLED: "",
};

export function assertLocalDatabase() {
  const { hostname, pathname } = new URL(DATABASE_URL);
  if (!["localhost", "127.0.0.1"].includes(hostname) || !pathname.endsWith("_e2e")) {
    throw new Error("E2E_DATABASE_URL 必須是本機且名稱以 _e2e 結尾的資料庫（內容會被清空）");
  }
}
