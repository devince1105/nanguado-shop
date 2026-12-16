import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { getDb, orderItems, orders, paymentAttempts, paymentEvents, refunds, type PaymentAttempt, type Refund, type RefundStatus, type Tx } from "@repo/db";
import { and, asc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { PaymentRouter } from "./payment-router";
import { PaymentTransactionService } from "./payment-transaction.service";
import type { RefundOutcome } from "./payment.types";

/** 尚未確定失敗的退款都要佔用額度，避免重複退款 */
const HOLDING: RefundStatus[] = ["processing", "submitted", "unknown", "manual_required", "succeeded"];
const HOUR_MS = 3600_000;
/** 供應商呼叫最長約 1 分鐘；超過此時間仍在處理中，代表程式中斷 */
const STALE_MS = 5 * 60_000;

/** 由供應商回報的狀態判斷退款進度；無法確定時回傳 null，維持原狀 */
function progress(attempt: PaymentAttempt, refund: Refund): "submitted" | "succeeded" | null {
  const s = attempt.settlement;
  if (!s) return null;
  if (s.voided) return refund.amount === attempt.amount ? "succeeded" : null;
  // 餘額必須剛好少了這一筆，才不會把先前的退款當成這一筆
  const expected = (attempt.amount ?? 0) - attempt.refundedAmount - refund.amount;
  if (s.refund === "done") return s.refundable === expected ? "succeeded" : null;
  return s.refund === "requested" || s.refund === "processing" ? "submitted" : null;
}

/** 人工確認的收款，以及同一組編號的第二筆收款，都沒有自己的付款紀錄 */
async function untrackedPayments(tx: Tx, orderId: string): Promise<number> {
  const [{ n }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(paymentEvents)
    .leftJoin(paymentAttempts, eq(paymentAttempts.id, paymentEvents.attemptId))
    .where(or(and(eq(paymentEvents.source, "manual"), sql`${paymentEvents.summary}->>'orderId' = ${orderId}`), and(eq(paymentEvents.outcome, "second_charge"), eq(paymentAttempts.orderId, orderId))));
  return n;
}

/** 款項已全數退回，或全額退款的結果未定；呼叫前需先鎖定訂單 */
export async function isFullyRefunded(tx: Tx, orderId: string): Promise<boolean> {
  const held = await tx.query.refunds.findMany({ where: and(eq(refunds.orderId, orderId), inArray(refunds.status, HOLDING)) });
  if (!held.length) return false;
  const received = await tx.query.paymentAttempts.findMany({ where: and(eq(paymentAttempts.orderId, orderId), inArray(paymentAttempts.status, ["paid", "exception"])) });
  const kept = received.some((a) => held.filter((r) => r.attemptId === a.id).reduce((sum, r) => sum + r.amount, 0) < (a.amount ?? 0));
  return !kept && !(await untrackedPayments(tx, orderId));
}

@Injectable()
export class RefundService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RefundService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly router: PaymentRouter,
    private readonly payments: PaymentTransactionService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === "test") return;
    this.timer = setInterval(() => {
      void this.releaseStale()
        .then(() => this.syncSubmitted())
        .then(() => this.syncSettlements())
        .catch((err) => this.logger.error("請退款同步失敗", (err as Error).stack));
    }, 10 * 60_000);
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** 送出退款後程式中斷：款項可能已退，轉為結果不明，由查詢或管理員確認 */
  async releaseStale() {
    await getDb()
      .update(refunds)
      .set({ status: "unknown", note: "處理中斷，請先查詢進度", updatedAt: new Date() })
      .where(and(eq(refunds.status, "processing"), lt(refunds.updatedAt, new Date(Date.now() - STALE_MS))));
  }

  /** 固定加鎖順序：訂單 → 付款 → 退款，與付款通知一致 */
  private lockOrder(tx: Tx, orderId: string) {
    return tx.select({ id: orders.id }).from(orders).where(eq(orders.id, orderId)).for("update");
  }

  /** 銀行需數日完成；每 6 小時查詢一次已受理的退款 */
  async syncSubmitted() {
    const due = await getDb().query.refunds.findMany({
      where: and(eq(refunds.status, "submitted"), lt(refunds.updatedAt, new Date(Date.now() - 6 * HOUR_MS))),
      orderBy: asc(refunds.updatedAt),
      limit: 20,
    });
    for (const refund of due) {
      await this.sync(refund.id).catch((err) => this.logger.warn(`退款 ${refund.id} 同步：${(err as Error).message}`));
    }
  }

  /** 已收款交易的請款與撥款資料；取得完整資料後即停止查詢 */
  async syncSettlements() {
    const settlement = paymentAttempts.settlement;
    const due = await getDb().query.paymentAttempts.findMany({
      where: and(
        eq(paymentAttempts.status, "paid"),
        eq(paymentAttempts.provider, "newebpay"),
        gt(paymentAttempts.paidAt, new Date(Date.now() - 60 * 24 * HOUR_MS)),
        or(isNull(paymentAttempts.lastCheckedAt), lt(paymentAttempts.lastCheckedAt, new Date(Date.now() - 20 * HOUR_MS))),
        sql`(${settlement} IS NULL OR (${settlement}->>'voided' = 'false' AND (${settlement}->>'fundDate' IS NULL OR ${settlement}->>'capture' IN ('none', 'requested', 'processing'))))`,
      ),
      orderBy: sql`${paymentAttempts.lastCheckedAt} ASC NULLS FIRST`,
      limit: 20,
    });
    for (const attempt of due) {
      await this.payments.reconcile(attempt, 60).catch((err) => this.logger.warn(`請款狀態 ${attempt.merchantTradeNo}：${(err as Error).message}`));
    }
  }

  /** 查詢供應商並更新退款狀態；絕不重送退款 */
  async sync(refundId: string): Promise<Refund> {
    const db = getDb();
    await this.releaseStale();
    const found = await db.query.refunds.findFirst({ where: eq(refunds.id, refundId) });
    const attempt = found && (await db.query.paymentAttempts.findFirst({ where: eq(paymentAttempts.id, found.attemptId) }));
    if (!found || !attempt) throw new NotFoundException("找不到退款紀錄");
    if (!["submitted", "unknown"].includes(found.status)) throw new ConflictException("此退款不需要查詢");
    await this.payments.reconcile(attempt);
    return db.transaction(async (tx) => {
      await this.lockOrder(tx, found.orderId);
      const [current] = await tx.select().from(paymentAttempts).where(eq(paymentAttempts.id, attempt.id)).for("update");
      const [refund] = await tx.select().from(refunds).where(eq(refunds.id, refundId)).for("update");
      if (!["submitted", "unknown"].includes(refund.status)) return refund;
      return this.finish(tx, refund.id, progress(current, refund) ?? refund.status, { providerRef: refund.providerRef ?? undefined, note: refund.note ?? undefined });
    });
  }

  async request(
    orderId: string,
    adminId: string,
    input: { attemptId: string; amount: number; reason?: string; idempotencyKey: string },
  ): Promise<Refund> {
    const db = getDb();
    const { refund, attempt, created } = await db.transaction(async (tx) => {
      await this.lockOrder(tx, orderId);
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
      // 前一筆尚無結果時再退，供應商餘額會無法對應到個別退款
      const pending = await tx.query.refunds.findFirst({ where: and(eq(refunds.attemptId, attempt.id), inArray(refunds.status, ["processing", "submitted", "unknown"])) });
      if (pending) throw new ConflictException("前一筆退款尚未完成，請確認結果後再申請");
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
    // 款項可能已退，結果必須寫入；仍失敗時由 releaseStale 轉為結果不明
    for (let tries = 1; ; tries++) {
      try {
        return await db.transaction(async (tx) => {
          await this.lockOrder(tx, orderId);
          const [current] = await tx.select().from(refunds).where(eq(refunds.id, refund.id)).for("update");
          // 已由查詢或管理員登錄結果，不可重複計入
          if (!["processing", "unknown"].includes(current.status)) return current;
          return this.finish(tx, refund.id, outcome.state, outcome);
        });
      } catch (err) {
        this.logger.error(`退款 ${refund.id} 結果 ${outcome.state} 寫入失敗（第 ${tries} 次）`, (err as Error).stack);
        if (tries >= 3) throw err;
        await new Promise((r) => setTimeout(r, 200 * tries));
      }
    }
  }

  /** 請款結果以供應商查詢為準；不改變訂單的付款狀態 */
  async capture(attemptId: string): Promise<{ state: RefundOutcome["state"]; note?: string }> {
    const find = () => getDb().query.paymentAttempts.findFirst({ where: eq(paymentAttempts.id, attemptId) });
    const attempt = await find();
    if (!attempt) throw new NotFoundException("找不到付款紀錄");
    const provider = this.router.byCode(attempt.provider);
    if (!provider?.enabled || !provider.capture || (attempt.mode && attempt.mode !== provider.mode)) throw new ConflictException("此筆付款請至金流商後台請款");
    const outcome = await provider.capture(attempt).catch((): RefundOutcome => ({ state: "unknown" }));
    if (outcome.state === "submitted") await this.payments.reconcile(attempt).catch(() => undefined);
    return { state: outcome.state, note: outcome.note };
  }

  /** 管理員於金流商後台確認結果後登錄 */
  async resolve(refundId: string, succeeded: boolean, providerRef?: string): Promise<Refund> {
    await this.releaseStale();
    const found = await getDb().query.refunds.findFirst({ where: eq(refunds.id, refundId) });
    if (!found) throw new NotFoundException("找不到退款紀錄");
    return getDb().transaction(async (tx) => {
      await this.lockOrder(tx, found.orderId);
      const [refund] = await tx.select().from(refunds).where(eq(refunds.id, refundId)).for("update");
      if (!["manual_required", "unknown", "submitted"].includes(refund.status)) throw new ConflictException("此退款已有結果");
      return this.finish(tx, refund.id, succeeded ? "succeeded" : "failed", { providerRef: providerRef ?? refund.providerRef ?? undefined, note: refund.note ?? undefined });
    });
  }

  /** 退回一筆後，訂單是否仍有多收的款項或缺貨（標記只能記一種原因，先前的可能已被覆蓋） */
  private async remainingIssue(tx: Tx, orderId: string): Promise<"duplicate_payment" | "paid_after_cancel" | "oversold" | null> {
    const [order] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, orderId));
    const [{ online }] = await tx
      .select({ online: sql<number>`count(*)::int` })
      .from(paymentAttempts)
      .where(and(eq(paymentAttempts.orderId, orderId), inArray(paymentAttempts.status, ["paid", "exception"]), sql`${paymentAttempts.refundedAmount} < coalesce(${paymentAttempts.amount}, 0)`));
    const kept = online + (await untrackedPayments(tx, orderId));
    if (order.status === "cancelled") return kept ? "paid_after_cancel" : null;
    if (kept > 1) return "duplicate_payment";
    if (order.status !== "paid") return null;
    const [short] = await tx.select({ id: orderItems.id }).from(orderItems).where(and(eq(orderItems.orderId, orderId), sql`${orderItems.stockDeducted} < ${orderItems.quantity}`)).limit(1);
    return short ? "oversold" : null;
  }

  private async finish(tx: Tx, refundId: string, status: RefundStatus, { providerRef, note }: Pick<RefundOutcome, "providerRef" | "note">): Promise<Refund> {
    const [refund] = await tx
      .update(refunds)
      .set({ status, providerRef: providerRef ?? null, note: note?.slice(0, 200) ?? null, updatedAt: new Date() })
      .where(eq(refunds.id, refundId))
      .returning();
    if (status === "succeeded") {
      const [attempt] = await tx
        .update(paymentAttempts)
        .set({ refundedAmount: sql`${paymentAttempts.refundedAmount} + ${refund.amount}` })
        .where(eq(paymentAttempts.id, refund.attemptId))
        .returning();
      if (attempt.refundedAmount >= (attempt.amount ?? 0)) {
        // 退款即為這些異常的處理方式，全額退回後自動結案；仍有其他問題時保留
        const rest = await this.remainingIssue(tx, refund.orderId);
        await tx
          .update(orders)
          .set({ reviewReason: rest, reviewAt: rest ? new Date() : null })
          .where(and(eq(orders.id, refund.orderId), inArray(orders.reviewReason, ["paid_after_cancel", "duplicate_payment", "refund_required", "unexpected_payment"])));
      }
    }
    return refund;
  }
}
