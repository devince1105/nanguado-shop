/** 端對端測試的固定環境：只使用本機服務與假資料，並清空所有外部服務設定 */
export const DATABASE_URL = process.env.E2E_DATABASE_URL ?? "postgresql://postgres@127.0.0.1:55432/shop_e2e";
/** 本機 port 被占用時可更換；前台須以相同的 NEXT_PUBLIC_API_URL 建置 */
const API_PORT = process.env.E2E_API_PORT ?? "4000";
export const WEB_PORT = process.env.E2E_WEB_PORT ?? "3000";
export const API = `http://localhost:${API_PORT}`;
export const WEB = `http://localhost:${WEB_PORT}`;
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
  PORT: API_PORT,
  CLIENT_IP_HEADER: "x-test-ip",
  DATABASE_URL,
  JWT_SECRET: "test-only-0123456789-abcdefghijklmnopqrstuv",
  API_BASE_URL: API,
  WEB_BASE_URL: WEB,
  SSR_API_KEY,
  PAYMENT_PROVIDER: "ecpay",
  INVOICE_ENABLED: "",
};

/** 官方手冊公開的範例金鑰；付款頁與 API 皆以假頁面取代 */
export const NEWEBPAY = { merchantId: "MS127874575", hashKey: "Fs5cX1TGqYM2PpdbE14a9H83YQSQF5jn", hashIV: "C6AcmfqJILwgnhIP" };
export const newebpayEnv: Record<string, string> = {
  ...apiEnv,
  PAYMENT_PROVIDER: "newebpay",
  NEWEBPAY_MODE: "sandbox",
  NEWEBPAY_MERCHANT_ID: NEWEBPAY.merchantId,
  NEWEBPAY_HASH_KEY: NEWEBPAY.hashKey,
  NEWEBPAY_HASH_IV: NEWEBPAY.hashIV,
  NEWEBPAY_METHODS: "credit,atm",
};

export function assertLocalDatabase() {
  const { hostname, pathname } = new URL(DATABASE_URL);
  if (!["localhost", "127.0.0.1"].includes(hostname) || !pathname.endsWith("_e2e")) {
    throw new Error("E2E_DATABASE_URL 必須是本機且名稱以 _e2e 結尾的資料庫（內容會被清空）");
  }
}
