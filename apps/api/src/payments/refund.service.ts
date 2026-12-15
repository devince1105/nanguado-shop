import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { getDb, orders, paymentAttempts, refunds, type Refund, type RefundStatus, type Tx } from "@repo/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { PaymentRouter } from "./payment-router";
import type { RefundOutcome } from "./payment.types";

/** 尚未確定失敗的退款都要佔用額度，避免重複退款 */
const HOLDING: RefundStatus[] = ["processing", "unknown", "manual_required", "succeeded"];

@Injectable()
export class RefundService {
  constructor(private readonly router: PaymentRouter) {}

  async request(
    orderId: string,
    adminId: string,
    input: { attemptId: string; amount: number; reason?: string; idempotencyKey: string },
  ): Promise<Refund> {
    const db = getDb();
    const { refund, attempt, created } = await db.transaction(async (tx) => {
      const [attempt] = await tx.select().from(paymentAttempts).where(eq(paymentAttempts.id, input.attemptId)).for("update");
      if (!attempt || attempt.orderId !== orderId) throw new NotFoundException("找不到付款紀錄");

      const existing = await tx.query.refunds.findFirst({ where: eq(refunds.idempotencyKey, input.idempotencyKey) });
      if (existing) {
        if (existing.attemptId !== attempt.id || existing.amount !== input.amount) throw new ConflictException("此操作識別碼已用於另一筆退款");
        return { refund: existing, attempt, created: false };
      }
      // 金額異常的交易也收到了錢，因此同樣可退
      if (!["paid", "exception"].includes(attempt.status) || !attempt.amount) throw new BadRequestException("此筆付款尚未收款，無法退款");
      const [{ held }] = await tx
        .select({ held: sql<number>`coalesce(sum(${refunds.amount}), 0)::int` })
        .from(refunds)
        .where(and(eq(refunds.attemptId, attempt.id), inArray(refunds.status, HOLDING)));
      if (held + input.amount > attempt.amount) {
        throw new BadRequestException(`退款總額超過可退金額（剩餘 NT$${attempt.amount - held}）`);
      }
      const [refund] = await tx
        .insert(refunds)
        .values({ orderId, attemptId: attempt.id, provider: attempt.provider, amount: input.amount, reason: input.reason, idempotencyKey: input.idempotencyKey, requestedBy: adminId, status: "processing" })
        .returning();
      return { refund, attempt, created: true };
    });
    if (!created) return refund;

    // 一律由原供應商退款；原供應商或原環境不可用時改為人工
    const provider = this.router.byCode(attempt.provider);
    let outcome: RefundOutcome = { state: "manual_required" };
    if (provider?.enabled && (!attempt.mode || attempt.mode === provider.mode)) {
      // 例外代表結果不明，不可自動重送
      outcome = await provider.refund(attempt, input.amount, input.idempotencyKey).catch((): RefundOutcome => ({ state: "unknown" }));
    }
    return db.transaction((tx) => this.finish(tx, refund.id, outcome.state, outcome.providerRef));
  }

  /** 管理員於金流商後台確認結果後登錄 */
  async resolve(refundId: string, succeeded: boolean, providerRef?: string): Promise<Refund> {
    return getDb().transaction(async (tx) => {
      const [refund] = await tx.select().from(refunds).where(eq(refunds.id, refundId)).for("update");
      if (!refund) throw new NotFoundException("找不到退款紀錄");
      if (!["manual_required", "unknown"].includes(refund.status)) throw new ConflictException("此退款已有結果");
      return this.finish(tx, refund.id, succeeded ? "succeeded" : "failed", providerRef);
    });
  }

  private async finish(tx: Tx, refundId: string, status: RefundStatus, providerRef?: string): Promise<Refund> {
    const [refund] = await tx
      .update(refunds)
      .set({ status, providerRef: providerRef ?? null, updatedAt: new Date() })
      .where(eq(refunds.id, refundId))
      .returning();
    if (status === "succeeded") {
      const [attempt] = await tx
        .update(paymentAttempts)
        .set({ refundedAmount: sql`${paymentAttempts.refundedAmount} + ${refund.amount}` })
        .where(eq(paymentAttempts.id, refund.attemptId))
        .returning();
      if (attempt.refundedAmount >= (attempt.amount ?? 0)) {
        // 退款即為這些異常的處理方式，全額退回後自動結案
        await tx
          .update(orders)
          .set({ reviewReason: null, reviewAt: null })
          .where(and(eq(orders.id, refund.orderId), inArray(orders.reviewReason, ["paid_after_cancel", "duplicate_payment", "refund_required", "unexpected_payment"])));
      }
    }
    return refund;
  }
}
