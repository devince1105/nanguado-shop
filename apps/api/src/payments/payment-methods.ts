/**
 * 付款方式能力表。新增工具只需在此登錄，並於 NEWEBPAY_METHODS 開啟已核准的項目。
 * 金額上下限依藍新手冊 NDNF-1.2.6〔4.2.1〕。
 */
export type PaymentMethodInfo = {
  label: string;
  /** MPG 啟用參數 */
  mpg: string;
  min: number;
  max: number | null;
  /** 先取號、之後才付款 */
  deferred: boolean;
  /** 繳費期限後仍可能收到入帳通知的緩衝時間（分鐘） */
  bufferMinutes: number;
  /** 可用信用卡取消授權 / 請退款 API；其餘由人工退款 */
  cardRefund: boolean;
};

const instant = (label: string, mpg: string, over: Partial<PaymentMethodInfo> = {}): PaymentMethodInfo => ({
  label, mpg, min: 1, max: null, deferred: false, bufferMinutes: 0, cardRefund: true, ...over,
});
const deferred = (label: string, mpg: string, min: number, max: number, bufferMinutes: number): PaymentMethodInfo => ({
  label, mpg, min, max, deferred: true, bufferMinutes, cardRefund: false,
});

export const PAYMENT_METHODS = {
  credit: instant("信用卡（一次付清）", "CREDIT"),
  applepay: instant("Apple Pay", "APPLEPAY"),
  googlepay: instant("Google Pay", "ANDROIDPAY"),
  samsungpay: instant("Samsung Pay", "SAMSUNGPAY"),
  linepay: instant("LINE Pay", "LINEPAY", { cardRefund: false }),
  webatm: instant("網路 ATM", "WEBATM", { max: 49_999, cardRefund: false }),
  atm: deferred("ATM 轉帳", "VACC", 1, 49_999, 30),
  cvs_code: deferred("超商代碼繳費", "CVS", 30, 20_000, 30),
  // 超商條碼繳費需數日才會入帳
  barcode: deferred("超商條碼繳費", "BARCODE", 20, 40_000, 4 * 1440),
} satisfies Record<string, PaymentMethodInfo>;

export type PaymentMethod = keyof typeof PAYMENT_METHODS;
export const PAYMENT_METHOD_IDS = Object.keys(PAYMENT_METHODS) as PaymentMethod[];
export const isPaymentMethod = (v: unknown): v is PaymentMethod => typeof v === "string" && Object.hasOwn(PAYMENT_METHODS, v);
/** 舊資料沒有記錄付款方式，當時只有信用卡 */
export const methodInfo = (method: string | null): PaymentMethodInfo => PAYMENT_METHODS[isPaymentMethod(method) ? method : "credit"];
