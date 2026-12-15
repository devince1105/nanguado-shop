import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { getDb, orders, paymentAttempts, paymentEvents } from "@repo/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { InventoryService } from "../inventory/inventory.service";
import { PaymentTransactionService, UNPAID_OUTCOMES } from "../payments/payment-transaction.service";
import { TradeDeferredError, TradeUnknownError } from "../payments/payment.types";

/** 期限後再等 5 分鐘，讓正在付款的客人完成 */
const GRACE = sql`interval '5 minutes'`;
const UNKNOWN_LIMIT_MS = 24 * 3600_000;
/** 只是排隊等候查詢額度，額度恢復後會自行處理，因此等久一點才轉人工 */
const DEFERRED_LIMIT_MS = 72 * 3600_000;

/**
 * 逾期未付款的訂單：先向原供應商確認每一次付款都沒有成功，才取消並釋出庫存。
 * 結果不明時保留庫存並稍後再查，超過 24 小時轉人工，不會自行判定為未付款。
 */
@Injectable()
export class OrderExpiryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrderExpiryService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly payments: PaymentTransactionService,
    private readonly inventory: InventoryService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === "test") return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      void this.run()
        .catch((err) => this.logger.error("逾期訂單處理失敗", (err as Error).stack))
        .finally(() => (this.running = false));
    }, 60_000);
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async run() {
    const due = await getDb()
      .select({ id: orders.id, expiresAt: orders.stockHoldExpiresAt })
      .from(orders)
      .where(and(eq(orders.status, "pending"), eq(orders.isPaid, false), isNull(orders.reviewReason), sql`${orders.stockHoldExpiresAt} < now() - ${GRACE}`))
      .orderBy(orders.stockHoldExpiresAt)
      .limit(50);
    for (const order of due) {
      await this.expire(order.id, order.expiresAt!).catch((err) => this.logger.error(`訂單 ${order.id} 逾期處理失敗`, (err as Error).stack));
    }
  }

  private async expire(orderId: string, expiresAt: Date) {
    const db = getDb();
    const attempts = await db.query.paymentAttempts.findMany({
      where: and(eq(paymentAttempts.orderId, orderId), inArray(paymentAttempts.status, ["created", "failed"])),
    });
    // 剛查過且結果不明的，10 分鐘後再查，避免頻繁呼叫金流商
    if (attempts.some((a) => a.status === "created" && a.lastCheckedAt && a.lastCheckedAt > expiresAt && Date.now() - a.lastCheckedAt.getTime() < 10 * 60_000)) return;
    try {
      for (const attempt of attempts) {
        const outcome = await this.payments.reconcile(attempt, 30);
        if (!UNPAID_OUTCOMES.includes(outcome)) return;
        // 供應商曾通知「結果待確認」，而查詢也還沒有定論：不可視為未付款
        const waiting =
          outcome === "pending" &&
          (await db.query.paymentEvents.findFirst({
            where: and(eq(paymentEvents.attemptId, attempt.id), eq(paymentEvents.source, "callback"), eq(paymentEvents.outcome, "pending")),
          }));
        if (waiting) throw new TradeUnknownError("供應商回報結果待確認");
      }
    } catch (err) {
      if (!(err instanceof TradeUnknownError)) throw err;
      if (Date.now() - expiresAt.getTime() > (err instanceof TradeDeferredError ? DEFERRED_LIMIT_MS : UNKNOWN_LIMIT_MS)) await this.payments.flag(db, orderId, "payment_unknown");
      this.logger.warn(`訂單 ${orderId} 付款結果不明，暫不釋出庫存`);
      return;
    }
    const cancelled = await db.transaction(async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), sql`${orders.stockHoldExpiresAt} < now() - ${GRACE}`))
        .for("update");
      // 查詢期間可能已收到付款、重新付款延長期限，或出現需人工處理的款項
      if (!order || order.status !== "pending" || order.isPaid || order.reviewReason) return false;
      await this.inventory.restockForOrder(tx, orderId);
      await tx.update(orders).set({ status: "cancelled", cancelReason: "payment_expired", updatedAt: new Date() }).where(eq(orders.id, orderId));
      return true;
    });
    if (cancelled) this.logger.log(`訂單 ${orderId} 逾期未付款，已取消並釋出庫存`);
  }
}
