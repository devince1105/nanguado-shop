import { Injectable } from "@nestjs/common";
import { getDb, orders, paymentAttempts, refunds } from "@repo/db";
import { and, count, desc, eq, gte, inArray, isNotNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { paging } from "../common/validation";
import { NewebpayProvider } from "./newebpay.provider";
import { methodInfo } from "./payment-methods";

export const PAYMENT_VIEWS = ["paid", "attention", "capture", "refund", "unpaid", "all"] as const;
export type PaymentViewName = (typeof PAYMENT_VIEWS)[number];

const a = paymentAttempts;
const openRefund = sql`EXISTS (SELECT 1 FROM ${refunds} r WHERE r.attempt_id = ${a.id} AND r.status IN ('processing', 'submitted', 'unknown', 'manual_required'))`;
/** 供應商的狀態與本站紀錄不一致，且不是進行中的退款造成 */
const mismatch = sql`(${a.status} = 'paid' AND NOT ${openRefund} AND (
  (${a.settlement}->>'voided' = 'true' AND ${a.refundedAmount} < ${a.amount})
  OR (${a.settlement}->>'voided' = 'false' AND (${a.settlement}->>'refundable')::int < ${a.amount} - ${a.refundedAmount})))`;
const capturing = sql`${a.settlement}->>'capture' IN ('none', 'requested', 'processing') AND ${a.settlement}->>'voided' = 'false'`;

const FILTERS: Record<PaymentViewName, SQL | undefined> = {
  all: undefined,
  paid: inArray(a.status, ["paid", "exception"]),
  unpaid: inArray(a.status, ["created", "failed", "expired"]),
  capture: and(eq(a.status, "paid"), capturing),
  refund: sql`(${a.refundedAmount} > 0 OR ${openRefund})`,
  attention: or(
    eq(a.status, "exception"),
    isNotNull(orders.reviewReason),
    mismatch,
    sql`EXISTS (SELECT 1 FROM ${refunds} r WHERE r.attempt_id = ${a.id} AND r.status IN ('unknown', 'manual_required'))`,
  ),
};

/** 付款對帳：收款、請款、撥款、退款分開呈現，與訂單出貨狀態無關 */
@Injectable()
export class PaymentReportService {
  constructor(private readonly newebpay: NewebpayProvider) {}

  async list(query: { view?: string; page?: number }) {
    const { page, limit } = paging(query.page, undefined, 30, 30);
    const view = PAYMENT_VIEWS.find((v) => v === query.view) ?? "paid";
    const where = and(ne(a.provider, "cod"), FILTERS[view]);
    const db = getDb();
    const [rows, [{ total }]] = await Promise.all([
      db
        .select({
          id: a.id,
          orderId: a.orderId,
          merchantTradeNo: a.merchantTradeNo,
          provider: a.provider,
          mode: a.mode,
          method: a.method,
          providerTradeNo: a.providerTradeNo,
          status: a.status,
          amount: a.amount,
          refundedAmount: a.refundedAmount,
          paidAt: a.paidAt,
          createdAt: a.createdAt,
          payableUntil: a.payableUntil,
          settlement: a.settlement,
          orderStatus: orders.status,
          reviewReason: orders.reviewReason,
          refundOpen: sql<boolean>`${openRefund}`,
          mismatch: sql<boolean>`coalesce(${mismatch}, false)`,
        })
        .from(a)
        .innerJoin(orders, eq(orders.id, a.orderId))
        .where(where)
        .orderBy(desc(a.createdAt))
        .limit(limit)
        .offset((page - 1) * limit),
      db.select({ total: count() }).from(a).innerJoin(orders, eq(orders.id, a.orderId)).where(where),
    ]);
    return {
      items: rows.map((r) => ({ ...r, methodLabel: methodInfo(r.method).label })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  /** 以台北時間的月份、依付款日彙總；測試與正式交易分列 */
  async summary(month: string) {
    const from = new Date(`${month}-01T00:00:00+08:00`);
    const [y, m] = month.split("-").map(Number);
    const to = new Date(`${m === 12 ? y + 1 : y}-${String((m % 12) + 1).padStart(2, "0")}-01T00:00:00+08:00`);
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    const sum = (filter: SQL = sql`true`) => sql<number>`coalesce(sum(${a.amount}) FILTER (WHERE ${filter}), 0)::int`;
    const providers = await getDb()
      .select({
        provider: a.provider,
        mode: a.mode,
        count: count(),
        received: sum(),
        refunded: sql<number>`coalesce(sum(${a.refundedAmount}), 0)::int`,
        awaitingCapture: sum(capturing),
        /** 預計撥款日已到；實際撥款須以供應商後台與銀行帳戶為準 */
        fundDue: sum(sql`${a.settlement}->>'voided' = 'false' AND ${a.settlement}->>'fundDate' <= ${today}`),
        /** 尚無供應商的撥款資料 */
        fundUnknown: sum(sql`${a.settlement}->>'fundDate' IS NULL`),
      })
      .from(a)
      .where(and(inArray(a.status, ["paid", "exception"]), ne(a.provider, "cod"), gte(a.paidAt, from), lt(a.paidAt, to)))
      .groupBy(a.provider, a.mode)
      .orderBy(a.provider);
    const [{ attention }] = await getDb().select({ attention: count() }).from(a).innerJoin(orders, eq(orders.id, a.orderId)).where(and(ne(a.provider, "cod"), FILTERS.attention));
    return { month, providers, attention, query: await this.newebpay.queryHealth() };
  }
}
