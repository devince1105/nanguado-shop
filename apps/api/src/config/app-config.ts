import { isPaymentMethod, type PaymentMethod } from "../payments/payment-methods";

/**
 * 環境設定的唯一入口。
 *
 * - 核心設定（DB / JWT / 網址）不合格 → 啟動失敗。
 * - 金流 / 物流 / 發票各自獨立；不合格 → 只停用該服務（fail closed），不影響其他功能。
 * - 正式環境永遠不會退回測試金鑰或測試端點。
 * - 錯誤訊息只包含變數名稱，絕不包含值。
 */
export type AppEnv = "production" | "staging" | "development" | "test";
export type ServiceMode = "production" | "sandbox";
export type ServiceKind = "payment" | "logistics" | "invoice";

export type PaymentProviderCode = "ecpay" | "newebpay";

export type EcpayCredentials = {
  mode: ServiceMode;
  merchantId: string;
  hashKey: string;
  hashIV: string;
  /** 服務主機，例如 https://payment.ecpay.com.tw */
  baseUrl: string;
};
export type ServiceConfig =
  | ({ enabled: true } & EcpayCredentials)
  | { enabled: false; reason: string };

export type NewebpayConfig =
  | ({ enabled: true; methods: PaymentMethod[]; expireDays: number; refundApi: boolean; reuseOrderNo: boolean } & EcpayCredentials)
  | { enabled: false; reason: string };

export type AppConfig = {
  appEnv: AppEnv;
  isProduction: boolean;
  jwtSecret: string;
  apiBaseUrl: string;
  /** 前台主要網址（產生連結用） */
  webBaseUrl: string;
  /** CORS 白名單 */
  webOrigins: string[];
  clientIpHeader: string | null;
  /** 前台伺服器讀取公開資料時的識別金鑰；未設定則與一般訪客同額度。輪替期間可同時接受新舊兩把 */
  ssrApiKeys: string[];
  ecpay: Record<ServiceKind, ServiceConfig>;
  /** 超商物流寄件人；沙箱固定使用假資料 */
  logisticsSender: { name: string; phone: string };
  /** 新訂單使用的金流；既有交易一律沿用原供應商 */
  paymentProvider: PaymentProviderCode;
  newebpay: NewebpayConfig;
  orderLimits: {
    perHour: number;
    /** 同一會員同時未付款的線上付款訂單 */
    openUnpaid: number;
    openCod: number;
    codMaxAmount: number;
    /** 累計未取貨達此次數即暫停貨到付款 */
    codMaxUncollected: number;
    /** 線上付款保留庫存的分鐘數；0 表示不保留，付款後才扣庫存 */
    stockHoldMinutes: number;
  };
  /** 保存天數；訂單個資目前只供盤點，不會自動處理 */
  retention: { auditLogDays: number; orderPiiDays: number };
  /** 付款異常通知信箱；未設定則只在後台顯示 */
  alertEmail: string | null;
  warnings: string[];
};

export const APP_CONFIG = Symbol("APP_CONFIG");

type Env = Record<string, string | undefined>;

/** 綠界官方文件公開的測試商店；只允許 sandbox 使用 */
const SANDBOX: Record<ServiceKind, Omit<EcpayCredentials, "mode">> = {
  payment: {
    merchantId: "2000132",
    hashKey: "5294y06JbISpM5x9",
    hashIV: "v77hoKGq4kWxNNIS",
    baseUrl: "https://payment-stage.ecpay.com.tw",
  },
  invoice: {
    merchantId: "2000132",
    hashKey: "ejCk326UnaZWKisg",
    hashIV: "q9jcZX8Ib9LM8wYk",
    baseUrl: "https://einvoice-stage.ecpay.com.tw",
  },
  logistics: {
    merchantId: "2000933",
    hashKey: "XBERn1YOvpM9nfZc",
    hashIV: "h1ONHk4P4yqbl5LK",
    baseUrl: "https://logistics-stage.ecpay.com.tw",
  },
};
const PRODUCTION_URL: Record<ServiceKind, string> = {
  payment: "https://payment.ecpay.com.tw",
  invoice: "https://einvoice.ecpay.com.tw",
  logistics: "https://logistics.ecpay.com.tw",
};
/** 綠界各公開測試商店代號 */
const KNOWN_TEST_MERCHANTS = new Set(["2000132", "2000933", "2000214", "3002599", "3002607", "3085340"]);
const KNOWN_TEST_SECRETS = new Set(Object.values(SANDBOX).flatMap((s) => [s.hashKey, s.hashIV]));
const PREFIX: Record<ServiceKind, string> = {
  payment: "ECPAY",
  logistics: "ECPAY_LOGISTICS",
  invoice: "ECPAY_INVOICE",
};

const read = (env: Env, key: string) => env[key]?.trim() || undefined;

function resolveAppEnv(env: Env, errors: string[]): AppEnv {
  const explicit = read(env, "APP_ENV");
  if (explicit) {
    if (["production", "staging", "development", "test"].includes(explicit)) return explicit as AppEnv;
    errors.push("APP_ENV 只能是 production / staging / development / test");
    return "production";
  }
  if (env.NODE_ENV === "production") return "production";
  return env.NODE_ENV === "test" ? "test" : "development";
}

function resolveEcpay(env: Env, kind: ServiceKind, isProduction: boolean): ServiceConfig {
  const prefix = PREFIX[kind];
  const off = (reason: string): ServiceConfig => ({ enabled: false, reason });

  if (kind === "invoice" && read(env, "INVOICE_ENABLED") !== "true") return off("INVOICE_ENABLED 未啟用");

  const mode = read(env, `${prefix}_MODE`) ?? (isProduction ? "production" : "sandbox");
  if (mode === "disabled") return off(`${prefix}_MODE=disabled`);
  if (mode !== "sandbox" && mode !== "production") return off(`${prefix}_MODE 設定無效`);
  if (isProduction && mode === "sandbox") return off(`正式環境不允許 ${prefix}_MODE=sandbox`);
  if (!isProduction && mode === "production") return off(`非正式環境不允許 ${prefix}_MODE=production`);

  const merchantId = read(env, `${prefix}_MERCHANT_ID`);
  const hashKey = read(env, `${prefix}_HASH_KEY`);
  const hashIV = read(env, `${prefix}_HASH_IV`);

  if (mode === "sandbox") {
    // 三個值要嘛全部提供、要嘛全部用官方測試商店，避免混搭出無法驗簽的組合
    if (merchantId && hashKey && hashIV) {
      return { enabled: true, mode, merchantId, hashKey, hashIV, baseUrl: SANDBOX[kind].baseUrl };
    }
    return { enabled: true, mode, ...SANDBOX[kind] };
  }

  const missing = [
    !merchantId && `${prefix}_MERCHANT_ID`,
    !hashKey && `${prefix}_HASH_KEY`,
    !hashIV && `${prefix}_HASH_IV`,
  ].filter(Boolean);
  if (!merchantId || !hashKey || !hashIV) return off(`缺少 ${missing.join(", ")}`);
  if (KNOWN_TEST_MERCHANTS.has(merchantId) || KNOWN_TEST_SECRETS.has(hashKey) || KNOWN_TEST_SECRETS.has(hashIV)) {
    return off(`${prefix} 使用公開測試商店，正式環境不接受`);
  }
  return { enabled: true, mode, merchantId, hashKey, hashIV, baseUrl: PRODUCTION_URL[kind] };
}

/** 正式庫（Neon main 分支）的 endpoint 識別碼；與 packages/db/src/seed.ts 保持一致 */
const PROD_DB_ENDPOINTS = ["ep-noisy-hall-aobrkw7a"];
export const isProductionDatabase = (url = process.env.DATABASE_URL ?? "") => PROD_DB_ENDPOINTS.some((ep) => url.includes(ep));

const NEWEBPAY_URL: Record<ServiceMode, string> = { sandbox: "https://ccore.newebpay.com", production: "https://core.newebpay.com" };
/** 官方手冊範例與公開測試商店的金鑰 */
const NEWEBPAY_SAMPLE_SECRETS = new Set(["Fs5cX1TGqYM2PpdbE14a9H83YQSQF5jn", "C6AcmfqJILwgnhIP"]);

/**
 * 藍新金流。預設停用；正式環境必須同時設定 MODE=production 與 PRODUCTION_ENABLED=true，
 * 避免只改一個變數就開始向客人收款。任何條件不符一律停用，不會退回沙箱或其他金鑰。
 */
function resolveNewebpay(env: Env, isProduction: boolean, errors: string[]): NewebpayConfig {
  const off = (reason: string): NewebpayConfig => ({ enabled: false, reason });
  const expireDays = positiveInt(env, "NEWEBPAY_EXPIRE_DAYS", 1, errors);
  const mode = read(env, "NEWEBPAY_MODE") ?? "disabled";
  if (mode === "disabled") return off("NEWEBPAY_MODE=disabled");
  if (mode !== "sandbox" && mode !== "production") return off("NEWEBPAY_MODE 設定無效");
  if (isProduction && mode === "sandbox") return off("正式環境不允許 NEWEBPAY_MODE=sandbox");
  if (!isProduction && mode === "production") return off("非正式環境不允許 NEWEBPAY_MODE=production");
  if (mode === "production" && read(env, "NEWEBPAY_PRODUCTION_ENABLED") !== "true") return off("NEWEBPAY_PRODUCTION_ENABLED 未啟用");

  // 測試付款不可改動正式訂單
  if (mode === "sandbox" && isProductionDatabase(env.DATABASE_URL ?? "")) return off("NEWEBPAY_MODE=sandbox 不可連接正式資料庫");

  const merchantId = read(env, "NEWEBPAY_MERCHANT_ID");
  const hashKey = read(env, "NEWEBPAY_HASH_KEY");
  const hashIV = read(env, "NEWEBPAY_HASH_IV");
  if (!merchantId || hashKey?.length !== 32 || hashIV?.length !== 16) {
    return off("NEWEBPAY_MERCHANT_ID / NEWEBPAY_HASH_KEY（32 字元）/ NEWEBPAY_HASH_IV（16 字元）不完整");
  }
  if (mode === "production" && (NEWEBPAY_SAMPLE_SECRETS.has(hashKey) || NEWEBPAY_SAMPLE_SECRETS.has(hashIV))) {
    return off("NEWEBPAY 使用公開範例金鑰，正式環境不接受");
  }
  const methods = [...new Set((read(env, "NEWEBPAY_METHODS") ?? "credit").split(",").map((m) => m.trim()).filter(Boolean))];
  const unknown = methods.filter((m) => !isPaymentMethod(m));
  if (unknown.length || !methods.length) return off("NEWEBPAY_METHODS 含有不支援的付款方式");
  if (expireDays > 180) return off("NEWEBPAY_EXPIRE_DAYS 不可超過 180");
  return {
    enabled: true,
    mode,
    merchantId,
    hashKey,
    hashIV,
    baseUrl: NEWEBPAY_URL[mode],
    methods: methods as PaymentMethod[],
    expireDays,
    refundApi: read(env, "NEWEBPAY_REFUND_API") === "true",
    reuseOrderNo: read(env, "NEWEBPAY_REUSE_ORDER_NO") !== "false",
  };
}

/** 正整數設定；未設定用預設值，格式錯誤則拒絕啟動，避免誤把限制關掉 */
function positiveInt(env: Env, name: string, fallback: number, errors: string[], min = 1): number {
  const raw = read(env, name);
  if (!raw) return fallback;
  if (!/^(0|[1-9]\d{0,5})$/.test(raw) || Number(raw) < min) errors.push(`${name} 必須是 ${min} 以上的整數`);
  return Number(raw);
}

function checkUrl(name: string, value: string | undefined, isProduction: boolean, errors: string[]): string {
  if (!value) {
    if (isProduction) errors.push(`${name} 未設定`);
    return "";
  }
  try {
    const url = new URL(value);
    if (isProduction && (url.protocol !== "https:" || /^(localhost|127\.|\[::1\])/.test(url.hostname))) {
      errors.push(`${name} 在正式環境必須是公開的 https 網址`);
    }
    return url.origin;
  } catch {
    errors.push(`${name} 不是有效網址`);
    return "";
  }
}

export class ConfigError extends Error {}

export function loadConfig(env: Env = process.env): AppConfig {
  const errors: string[] = [];
  const warnings: string[] = [];
  const appEnv = resolveAppEnv(env, errors);
  const isProduction = appEnv === "production";

  if (!read(env, "DATABASE_URL")) errors.push("DATABASE_URL 未設定");

  const jwtSecret = read(env, "JWT_SECRET") ?? "";
  const strict = isProduction || appEnv === "staging";
  if (!jwtSecret) errors.push("JWT_SECRET 未設定");
  else if (jwtSecret.length < 32 || new Set(jwtSecret).size < 10 || /change|example|secret/i.test(jwtSecret)) {
    (strict ? errors : warnings).push("JWT_SECRET 強度不足或為範例值（至少 32 字元的亂數）");
  }

  const apiBaseUrl = checkUrl("API_BASE_URL", read(env, "API_BASE_URL"), isProduction, errors) || "http://localhost:4000";
  const rawWeb = read(env, "WEB_BASE_URL")?.split(",").map((o) => o.trim()).filter(Boolean) ?? [];
  if (!rawWeb.length && isProduction) errors.push("WEB_BASE_URL 未設定");
  const webOrigins = rawWeb.map((o) => checkUrl("WEB_BASE_URL", o, isProduction, errors)).filter(Boolean);
  if (!isProduction && !webOrigins.includes("http://localhost:3000")) webOrigins.push("http://localhost:3000");

  const ecpay = {
    payment: resolveEcpay(env, "payment", isProduction),
    logistics: resolveEcpay(env, "logistics", isProduction),
    invoice: resolveEcpay(env, "invoice", isProduction),
  };
  let logisticsSender = { name: "測試寄件人", phone: "0900000000" };
  if (ecpay.logistics.enabled && ecpay.logistics.mode === "production") {
    logisticsSender = { name: read(env, "LOGISTICS_SENDER_NAME") ?? "", phone: read(env, "LOGISTICS_SENDER_PHONE") ?? "" };
    // 無法建立物流單就不可接單，否則客人付款後才發現不能出貨
    if (!logisticsSender.name || !/^09\d{8}$/.test(logisticsSender.phone)) {
      ecpay.logistics = { enabled: false, reason: "缺少 LOGISTICS_SENDER_NAME 或 LOGISTICS_SENDER_PHONE（09 開頭 10 碼）" };
    }
  }
  for (const [kind, service] of Object.entries(ecpay)) {
    if (!service.enabled) warnings.push(`綠界 ${kind} 已停用：${service.reason}`);
  }

  const paymentProvider = (read(env, "PAYMENT_PROVIDER") ?? "ecpay") as PaymentProviderCode;
  if (!["ecpay", "newebpay"].includes(paymentProvider)) errors.push("PAYMENT_PROVIDER 只能是 ecpay / newebpay");
  const newebpay = resolveNewebpay(env, isProduction, errors);
  // 預設金流不可用時不會自動改用另一家，線上付款直接停用
  if (paymentProvider === "newebpay" && !newebpay.enabled) warnings.push(`線上付款已停用：${newebpay.reason}`);

  const ssrApiKeys = read(env, "SSR_API_KEY")?.split(",").map((k) => k.trim()).filter(Boolean) ?? [];
  if (!ssrApiKeys.length && isProduction) errors.push("SSR_API_KEY 未設定：前台讀取商品會被當成一般訪客限流");
  if (ssrApiKeys.length > 2 || ssrApiKeys.some((k) => k.length < 32 || new Set(k).size < 10 || k === jwtSecret)) {
    errors.push("SSR_API_KEY 須為 32 字元以上的獨立亂數，輪替時最多以逗號並列兩把");
  }

  // 這類標頭會保留使用者自行填寫的內容，不能當作真實 IP
  const clientIpHeader = read(env, "CLIENT_IP_HEADER")?.toLowerCase() ?? null;
  if (clientIpHeader && ["x-forwarded-for", "forwarded", "x-client-ip", "client-ip"].includes(clientIpHeader)) {
    errors.push("CLIENT_IP_HEADER 必須是由最外層代理覆寫的標頭（例如 cf-connecting-ip）");
  }

  const orderLimits = {
    perHour: positiveInt(env, "ORDER_MAX_PER_HOUR", 20, errors),
    openUnpaid: positiveInt(env, "UNPAID_MAX_OPEN_ORDERS", 3, errors),
    openCod: positiveInt(env, "COD_MAX_OPEN_ORDERS", 2, errors),
    codMaxAmount: positiveInt(env, "COD_MAX_AMOUNT", 3000, errors),
    codMaxUncollected: positiveInt(env, "COD_MAX_UNCOLLECTED", 2, errors),
    stockHoldMinutes: positiveInt(env, "STOCK_HOLD_MINUTES", 30, errors, 0),
  };
  const retention = {
    auditLogDays: positiveInt(env, "AUDIT_LOG_RETENTION_DAYS", 180, errors, 90),
    orderPiiDays: positiveInt(env, "ORDER_PII_RETENTION_DAYS", 180, errors, 90),
  };

  const alertEmail = read(env, "ADMIN_ALERT_EMAIL") ?? null;
  if (alertEmail && !/^[^\s@<>]+@[^\s@<>]+$/.test(alertEmail)) errors.push("ADMIN_ALERT_EMAIL 不是有效信箱");

  if (errors.length) throw new ConfigError(`環境設定錯誤，拒絕啟動：\n- ${errors.join("\n- ")}`);
  return {
    appEnv,
    isProduction,
    jwtSecret,
    apiBaseUrl,
    webBaseUrl: webOrigins[0],
    webOrigins,
    clientIpHeader,
    ssrApiKeys,
    ecpay,
    logisticsSender,
    paymentProvider,
    newebpay,
    orderLimits,
    retention,
    alertEmail,
    warnings,
  };
}
