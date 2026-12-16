import { paymentAttempts, paymentEvents, refunds, type DbOrTx, type RefundStatus } from "@repo/db";
import { and, eq, inArray, or, sql } from "drizzle-orm";

/** 尚未確定失敗的退款都要佔用額度，避免重複退款 */
export const HOLDING: RefundStatus[] = ["processing", "submitted", "unknown", "manual_required", "succeeded"];

/** 人工確認的收款，以及同一組編號的第二筆收款，都沒有自己的付款紀錄 */
export async function untrackedPayments(db: DbOrTx, orderId: string): Promise<number> {
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(paymentEvents)
    .leftJoin(paymentAttempts, eq(paymentAttempts.id, paymentEvents.attemptId))
    .where(or(and(eq(paymentEvents.source, "manual"), sql`${paymentEvents.summary}->>'orderId' = ${orderId}`), and(eq(paymentEvents.outcome, "second_charge"), eq(paymentAttempts.orderId, orderId))));
  return n;
}

/** 款項已全數退回，或全額退款的結果未定；用於改變訂單時，呼叫前需先鎖定訂單 */
export async function isFullyRefunded(db: DbOrTx, orderId: string): Promise<boolean> {
  const held = await db.query.refunds.findMany({ where: and(eq(refunds.orderId, orderId), inArray(refunds.status, HOLDING)) });
  if (!held.length) return false;
  const received = await db.query.paymentAttempts.findMany({ where: and(eq(paymentAttempts.orderId, orderId), inArray(paymentAttempts.status, ["paid", "exception"])) });
  const kept = received.some((a) => held.filter((r) => r.attemptId === a.id).reduce((sum, r) => sum + r.amount, 0) < (a.amount ?? 0));
  return !kept && !(await untrackedPayments(db, orderId));
}
