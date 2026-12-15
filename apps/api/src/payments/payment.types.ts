import type { Order, OrderItem, PaymentAttempt, PaymentInstructions, PaymentSettlement } from "@repo/db";
import type { PaymentProviderCode, ServiceMode } from "../config/app-config";
import type { PaymentMethod } from "./payment-methods";

/** 前端以隱藏表單 POST 到金流收銀台 */
export type CheckoutForm = { provider: PaymentProviderCode; action: string; params: Record<string, string> };

/** 各家金流結果的共同格式；已完成驗簽才會產生 */
export type TradeResult = {
  merchantId: string;
  merchantTradeNo: string;
  amount: number;
  currency: "TWD";
  /** refunded：曾收款但已退回 */
  state: "paid" | "pending" | "failed" | "not_found" | "refunded";
  /** 由金流後台觸發的模擬付款，沒有實際收款 */
  /** 供應商以「訂單編號重複」拒絕這一頁 */
  duplicateOrderNo?: boolean;
  simulated: boolean;
  providerTradeNo?: string;
  paymentType?: string;
  /** 客人實際使用的付款方式，可能與最後一次選擇的不同 */
  method?: PaymentMethod;
  paidAt?: Date;
  /** 已取號：繳費帳號 / 代碼與期限 */
  instructions?: PaymentInstructions;
  settlement?: PaymentSettlement;
  code: string;
};

/** 查詢不到明確結果時丟出；呼叫端不可當作「未付款」 */
export class TradeUnknownError extends Error {}
/** 因查詢額度用完而尚未送出查詢；結果同樣不明，但會自行恢復 */
export class TradeDeferredError extends TradeUnknownError {}

export type RefundOutcome = {
  /** submitted：已受理，待銀行完成；manual_required：需至金流商後台處理；unknown：結果不明，禁止自動重送 */
  state: "submitted" | "succeeded" | "failed" | "unknown" | "manual_required";
  /** 給管理員的說明；不含敏感資料 */
  note?: string;
  providerRef?: string;
};

export interface PaymentProvider {
  readonly code: PaymentProviderCode;
  readonly enabled: boolean;
  readonly mode: ServiceMode | null;
  readonly merchantId: string | null;
  /** 已啟用的付款方式；未啟用服務時為空 */
  readonly methods: PaymentMethod[];
  /** 付款頁的有效時間（毫秒）：逾時後仍查無交易即可確定不會再付款；null 表示無法確定 */
  readonly checkoutLifetimeMs: number | null;
  /** 尚未送出的付款頁可沿用同一組編號；供應商保證同編號只能成立一筆交易 */
  readonly reusesTradeNo: boolean;
  buildCheckout(order: Order, items: OrderItem[], attempt: PaymentAttempt): CheckoutForm;
  /** 驗簽並解析通知；簽章不合格回傳 null */
  parseCallback(payload: Record<string, unknown>): TradeResult | null;
  queryTrade(attempt: PaymentAttempt): Promise<TradeResult>;
  refund(attempt: PaymentAttempt, amount: number, idempotencyKey: string): Promise<RefundOutcome>;
  /** 信用卡請款；供應商自動請款或不支援時省略 */
  capture?(attempt: PaymentAttempt): Promise<RefundOutcome>;
  /** 回覆金流商的內容 */
  readonly ack: { ok: string; rejected: string };
}

export const REVIEW_REASONS = {
  payment_unknown: "逾期但無法確認是否已付款，請至金流後台查詢",
  amount_mismatch: "付款金額與訂單不符",
  oversold: "已付款但庫存不足",
  duplicate_payment: "同一訂單重複付款，需退款",
  second_charge: "同一組訂單編號收到兩筆款項，需至金流商後台依交易序號退款",
  paid_after_cancel: "訂單取消後才收到付款，需退款",
  unexpected_payment: "訂單狀態與付款不符",
  refund_required: "已付款訂單遭取消，需退款",
  cod_collected_after_cancel: "已取消的貨到付款訂單仍被取件付款",
  job_failed: "發票、物流或通知作業失敗",
} as const;
export type ReviewReason = keyof typeof REVIEW_REASONS;

/** 金流商回傳的台北時間字串 → Date */
export function parseTaipeiTime(value: unknown): Date | undefined {
  if (typeof value !== "string") return undefined;
  const m = value.trim().match(/^(\d{4})[/-](\d{2})[/-](\d{2})[ T]?(\d{2}):?(\d{2}):?(\d{2})/);
  if (!m) return undefined;
  const date = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+08:00`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** 金額只接受非負整數字串；其他格式一律視為不合法 */
export function parseAmount(value: unknown): number {
  const text = typeof value === "number" ? String(value) : value;
  return typeof text === "string" && /^\d{1,9}$/.test(text) ? Number(text) : NaN;
}
