import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit, ServiceUnavailableException } from "@nestjs/common";
import { getDb, orders, paymentAttempts, paymentEvents, type DbOrTx, type Order, type OrderItem, type PaymentAttempt, type Tx } from "@repo/db";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { InventoryService } from "../inventory/inventory.service";
import { OrderJobsService } from "./order-jobs.service";
import { PaymentRouter } from "./payment-router";
import { methodInfo, type PaymentMethod } from "./payment-methods";
import { TradeDeferredError, TradeUnknownError, type CheckoutForm, type PaymentProvider, type ReviewReason, type TradeResult } from "./payment.types";
import { generateMerchantTradeNo } from "./trade-no";

/** customer / return 由瀏覽器送達，永遠不能改變付款結果 */
type Source = "callback" | "query" | "customer" | "return";
export type Outcome =
  | "paid"
  | "duplicate"
  | "duplicate_order_no"
  | "second_charge"
  | "failed"
  | "pending"
  /** 供應商確認查無交易，且付款頁已失效 */
  | "expired"
  | "rejected_signature"
  | "rejected_binding"
  | "rejected_simulated"
  | "unknown_trade"
  | "trade_no_conflict"
  | ReviewReason;

/** 可確定這次付款沒有收到錢 */
export const UNPAID_OUTCOMES: Outcome[] = ["pending", "failed", "expired"];

/** 同一訂單最多同時開啟的未送出付款頁 */
const MAX_OPEN_PAGES = 3;

const isUniqueViolation = (err: unknown) => {
  for (let e = err as { code?: string; cause?: unknown } | undefined; e; e = e.cause as typeof e) if (e.code === "23505") return true;
  return false;
};

/**
 * 共用付款交易層。所有供應商的通知與查詢結果都經過同一套檢查與狀態轉換：
 * 驗簽 → 交易綁定（供應商 / 環境 / 商店 / 金額）→ 鎖定訂單 → 狀態轉換 + 扣庫存 + 排入後續作業（同一交易）。
 */
@Injectable()
export class PaymentTransactionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentTransactionService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly router: PaymentRouter,
    private readonly inventory: InventoryService,
    private readonly jobs: OrderJobsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === "test") return;
    this.timer = setInterval(() => {
      void this.reconcileOpen().catch((err) => this.logger.error("自動對帳失敗", (err as Error).stack));
    }, 10 * 60_000);
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  // ---------- 建立付款 ----------

  assertAvailable(method?: PaymentMethod, amount?: number) {
    const provider = this.router.forNewPayment();
    if (!provider.enabled) throw new ServiceUnavailableException("線上付款目前暫停服務");
    if (!method) return;
    if (!provider.methods.includes(method)) throw new BadRequestException("此付款方式目前未開放，請改用其他付款方式");
    const { label, min, max } = methodInfo(method);
    if (amount !== undefined && (amount < min || (max !== null && amount > max))) {
      throw new BadRequestException(`${label}的金額須為 NT$${min.toLocaleString("zh-TW")}${max === null ? " 以上" : `～${max.toLocaleString("zh-TW")}`}，請改用其他付款方式`);
    }
  }
  get available() {
    return this.router.forNewPayment().enabled;
  }
  /** 結帳頁顯示的付款方式；不含供應商名稱 */
  get methods() {
    return this.router.forNewPayment().methods.map((id) => {
      const { label, min, max, deferred } = methodInfo(id);
      return { id, label, min, max, deferred };
    });
  }

  async createAttempt(db: DbOrTx, order: Pick<Order, "id" | "totalAmount">, merchantTradeNo: string, method: PaymentMethod): Promise<PaymentAttempt> {
    this.assertAvailable(method, order.totalAmount);
    const provider = this.router.forNewPayment();
    const [attempt] = await db
      .insert(paymentAttempts)
      .values({ orderId: order.id, merchantTradeNo, provider: provider.code, method, mode: provider.mode, merchantId: provider.merchantId, amount: order.totalAmount, createdAt: new Date() })
      .returning();
    return attempt;
  }

  /** 新的庫存保留期限；未啟用保留時為 null */
  holdUntil(): Date | null {
    const minutes = this.config.orderLimits.stockHoldMinutes;
    return minutes ? new Date(Date.now() + minutes * 60_000) : null;
  }

  checkoutForm(order: Order, items: OrderItem[], attempt: PaymentAttempt): CheckoutForm {
    return this.router.byCode(attempt.provider)!.buildCheckout(order, items, attempt);
  }

  /**
   * 重新付款。先確認先前每一次付款都沒有成功；結果不明時拒絕，避免重複扣款。
   */
  async repay(orderId: string, method: PaymentMethod): Promise<CheckoutForm> {
    this.assertAvailable(method);
    const db = getDb();
    const previous = await db.query.paymentAttempts.findMany({ where: eq(paymentAttempts.orderId, orderId) });
    // 尚未送出的付款頁每次都要查詢且會用掉查無交易的額度，因此限制同時開啟的數量
    const provider = this.router.forNewPayment();
    const open = previous.filter((a) => this.unsent(provider, a));
    // 沿用同一組編號時，供應商只會讓其中一頁付款成功，因此不需先查詢
    const latest = open.length === 1 ? open[0] : undefined;
    const reuse = provider.reusesTradeNo && latest && !(await this.hasReturned(latest.id)) ? latest : null;
    if (!reuse && open.length >= MAX_OPEN_PAGES) throw new ConflictException("已開啟多次付款頁，請於原付款頁完成付款，或約 20 分鐘後再試");
    for (const attempt of previous.filter((a) => a !== reuse && ["created", "failed"].includes(a.status))) {
      let outcome: Outcome;
      try {
        outcome = await this.reconcile(attempt);
      } catch (err) {
        if (!(err instanceof TradeUnknownError)) throw err;
        throw new ConflictException("前一次付款結果確認中，請稍後再試，以免重複扣款");
      }
      // 這組編號已送出但還沒有結果：原付款頁仍可能完成付款，不可換新編號
      const lifetime = provider.checkoutLifetimeMs ?? 0;
      if (provider.reusesTradeNo && attempt.provider === provider.code && attempt.status === "created" && !attempt.payableUntil && outcome === "pending" && Date.now() - attempt.createdAt.getTime() < lifetime) {
        throw new ConflictException("前一次付款仍在處理中，請於原付款頁完成付款，或約 20 分鐘後再試");
      }
      if (!UNPAID_OUTCOMES.includes(outcome)) throw new ConflictException("已收到此訂單的付款，請重新整理訂單狀態");
    }
    return db.transaction(async (tx) => {
      const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
      if (!order || order.status !== "pending" || order.isPaid || order.paymentType === "CVS_COD") {
        throw new ConflictException("只有待付款的訂單才能重新付款");
      }
      // 帳號仍可繳費時不可再建立付款，否則客人可能兩筆都付
      const current = await tx.select().from(paymentAttempts).where(eq(paymentAttempts.orderId, orderId));
      for (const a of current.filter((c) => c.status === "created" && c.payableUntil)) {
        const until = a.payableUntil!.getTime();
        if (until > Date.now()) throw new ConflictException("已取得繳費資訊且仍在期限內，請依訂單頁的資訊完成繳費");
        if (until + methodInfo(a.method).bufferMinutes * 60_000 > Date.now()) throw new ConflictException("繳費期限剛過，正在確認是否已入帳，請稍後再試");
      }
      // 查詢期間另一個分頁已建立付款
      if (current.length !== previous.length) throw new ConflictException("此訂單已在其他頁面開始付款，請重新整理");
      const hold = order.stockHoldExpiresAt;
      if (hold && hold.getTime() <= Date.now()) throw new ConflictException("付款時間已過，請重新下單");
      // 重新付款可延長保留時間，但次數有限，避免無限期占用庫存
      const extended = hold && previous.length < 3 ? this.holdUntil() : null;
      const latestHold = new Date(order.createdAt.getTime() + 3 * this.config.orderLimits.stockHoldMinutes * 60_000);
      const candidate = extended && extended > latestHold ? latestHold : extended;
      const keep = candidate && hold && candidate > hold ? candidate : hold;
      if (reuse) return this.reopen(tx, provider, order, reuse.id, method, keep);
      const merchantTradeNo = generateMerchantTradeNo();
      const attempt = await this.createAttempt(tx, order, merchantTradeNo, method);
      const [updated] = await tx.update(orders).set({ merchantTradeNo, stockHoldExpiresAt: keep, updatedAt: new Date() }).where(eq(orders.id, order.id)).returning();
      const items = await tx.query.orderItems.findMany({ where: (i, { eq }) => eq(i.orderId, order.id) });
      return this.checkoutForm(updated, items, attempt);
    });
  }

  /** 付款頁尚未送出：仍在有效時間內，且供應商沒有回報過這筆交易 */
  private unsent(provider: PaymentProvider, a: PaymentAttempt) {
    const lifetime = provider.checkoutLifetimeMs;
    return a.provider === provider.code && a.status === "created" && !a.providerTradeNo && !a.instructions && lifetime !== null && Date.now() - a.createdAt.getTime() < lifetime;
  }

  /** 以同一組編號重新開啟付款頁；需已鎖定訂單 */
  private async reopen(tx: Tx, provider: PaymentProvider, order: Order, attemptId: string, method: PaymentMethod, hold: Date | null): Promise<CheckoutForm> {
    this.assertAvailable(method, order.totalAmount);
    const [attempt] = await tx.select().from(paymentAttempts).where(eq(paymentAttempts.id, attemptId)).for("update");
    const same = attempt.mode === provider.mode && attempt.merchantId === provider.merchantId && attempt.amount === order.totalAmount;
    if (!same || !this.unsent(provider, attempt) || attempt.merchantTradeNo !== order.merchantTradeNo) {
      throw new ConflictException("付款狀態已更新，請重新整理訂單");
    }
    const [reopened] = await tx
      .update(paymentAttempts)
      .set({ method, createdAt: new Date(), checkCount: 0, lastCheckedAt: null })
      .where(eq(paymentAttempts.id, attempt.id))
      .returning();
    const [updated] = await tx.update(orders).set({ stockHoldExpiresAt: hold, updatedAt: new Date() }).where(eq(orders.id, order.id)).returning();
    await tx.insert(paymentEvents).values({ provider: provider.code, attemptId: attempt.id, source: "repay", outcome: "reopened", summary: { from: attempt.method, to: method } });
    const items = await tx.query.orderItems.findMany({ where: (i, { eq }) => eq(i.orderId, order.id) });
    return this.checkoutForm(updated, items, reopened);
  }

  // ---------- 通知 / 查詢 ----------

  /** 回傳要回覆給金流商的內容。資料庫失敗會丟錯（HTTP 500），讓金流商重送 */
  async handleCallback(providerCode: string, payload: Record<string, unknown>): Promise<string> {
    const provider = this.router.byCode(providerCode);
    if (!provider) throw new NotFoundException();
    const trade = provider.parseCallback(payload ?? {});
    if (!trade) {
      this.logger.warn(`${provider.code} 通知驗證失敗，已忽略`);
      return provider.ack.rejected;
    }
    const outcome = await this.apply(provider, trade, "callback");
    return outcome === "rejected_binding" ? provider.ack.rejected : provider.ack.ok;
  }

  /**
   * 由客人瀏覽器送達的內容（ReturnURL / CustomerURL），只用來導頁與儲存繳費資訊。
   * 回傳訂單 ID；驗證失敗或對應不到時為 null。
   */
  async handleBrowser(providerCode: string, payload: Record<string, unknown>, source: "customer" | "return"): Promise<string | null> {
    const provider = this.router.byCode(providerCode);
    const trade = provider?.parseCallback(payload ?? {});
    if (!provider || !trade) return null;
    const outcome = await this.apply(provider, trade, source);
    if (outcome === "unknown_trade" || outcome === "rejected_binding") return null;
    const attempt = await getDb().query.paymentAttempts.findFirst({ where: eq(paymentAttempts.merchantTradeNo, trade.merchantTradeNo) });
    return attempt?.orderId ?? null;
  }

  /** 客人已從付款頁返回，或供應商回報編號重複（代表供應商確實有這筆交易） */
  async hasReturned(attemptId: string): Promise<boolean> {
    const event = await getDb().query.paymentEvents.findFirst({ where: and(eq(paymentEvents.attemptId, attemptId), or(inArray(paymentEvents.source, ["return", "customer"]), eq(paymentEvents.outcome, "duplicate_order_no"))) });
    return Boolean(event);
  }

  /**
   * 客人在訂單頁要求更新付款狀態。只查詢確定存在的交易，避免消耗查無交易的額度；
   * 結果不明時維持原狀。
   */
  async refresh(order: Pick<Order, "merchantTradeNo">) {
    const attempt = await getDb().query.paymentAttempts.findFirst({ where: eq(paymentAttempts.merchantTradeNo, order.merchantTradeNo) });
    const provider = attempt && this.router.byCode(attempt.provider);
    if (!attempt || !provider || !["created", "failed"].includes(attempt.status)) return;
    if (attempt.lastCheckedAt && Date.now() - attempt.lastCheckedAt.getTime() < 20_000) return;
    if (provider.checkoutLifetimeMs !== null && !attempt.instructions && !(await this.hasReturned(attempt.id))) return;
    try {
      await this.reconcile(attempt, 20);
    } catch (err) {
      if (!(err instanceof TradeUnknownError)) throw err;
    }
  }

  /**
   * 以原供應商查詢並套用結果；結果不明時丟出 TradeUnknownError。
   * minIntervalSec：距上次查詢不足此秒數時不再查，避免多個執行個體或分頁重複查同一筆。
   */
  async reconcile(attempt: PaymentAttempt, minIntervalSec = 0): Promise<Outcome> {
    const provider = this.router.byCode(attempt.provider);
    if (!provider?.enabled || (attempt.mode && attempt.mode !== provider.mode)) {
      throw new TradeUnknownError(`原付款供應商 ${attempt.provider} 目前無法查詢`);
    }
    const claimed = await getDb()
      .update(paymentAttempts)
      .set({ checkCount: sql`${paymentAttempts.checkCount} + 1`, lastCheckedAt: new Date() })
      .where(
        and(
          eq(paymentAttempts.id, attempt.id),
          minIntervalSec ? or(isNull(paymentAttempts.lastCheckedAt), lt(paymentAttempts.lastCheckedAt, new Date(Date.now() - minIntervalSec * 1000))) : undefined,
        ),
      )
      .returning({ id: paymentAttempts.id });
    if (!claimed.length) throw new TradeDeferredError("剛查詢過，稍後再查");
    let trade: TradeResult;
    try {
      trade = await provider.queryTrade(attempt);
    } catch (err) {
      // 沒有真的送出查詢，不計入次數
      if (err instanceof TradeDeferredError) {
        await getDb().update(paymentAttempts).set({ checkCount: sql`greatest(${paymentAttempts.checkCount} - 1, 0)` }).where(eq(paymentAttempts.id, attempt.id));
      }
      throw err;
    }
    if (trade.merchantTradeNo !== attempt.merchantTradeNo) throw new TradeUnknownError("查詢回應的訂單編號不符");
    if (trade.state === "refunded" && !["paid", "exception"].includes(attempt.status)) {
      throw new TradeUnknownError("供應商顯示此交易已退款，但系統沒有收款紀錄");
    }
    return this.apply(provider, trade, "query");
  }

  /** 補查遺漏通知的付款，最多查 4 次。藍新等付款頁失效後才查，避免消耗查無交易的額度 */
  async reconcileOpen() {
    const due = await getDb().query.paymentAttempts.findMany({
      where: and(
        eq(paymentAttempts.status, "created"),
        inArray(paymentAttempts.provider, ["ecpay", "newebpay"]),
        lt(paymentAttempts.checkCount, 4),
        // created_at 為無時區的 UTC
        sql`${paymentAttempts.createdAt} < (now() AT TIME ZONE 'UTC') - (CASE WHEN ${paymentAttempts.provider} = 'newebpay' THEN interval '23 minutes' ELSE interval '15 minutes' END) * power(4, ${paymentAttempts.checkCount})`,
        sql`${paymentAttempts.createdAt} > (now() AT TIME ZONE 'UTC') - interval '3 days'`,
      ),
      limit: 20,
    });
    for (const attempt of due) {
      await this.reconcile(attempt, 60).catch((err) => this.logger.warn(`對帳 ${attempt.merchantTradeNo}：${(err as Error).message}`));
    }
  }

  private async record(db: DbOrTx, provider: string, attemptId: string | null, source: string, outcome: string, trade?: Partial<TradeResult>) {
    await db.insert(paymentEvents).values({
      provider,
      attemptId,
      source,
      outcome,
      summary: trade
        ? { code: trade.code, state: trade.state, amount: Number.isFinite(trade.amount) ? trade.amount : null, tradeNo: trade.providerTradeNo, type: trade.paymentType, simulated: trade.simulated }
        : {},
    });
  }

  private async apply(provider: PaymentProvider, trade: TradeResult, source: Source): Promise<Outcome> {
    const db = getDb();
    const found = trade.merchantTradeNo
      ? await db.query.paymentAttempts.findFirst({ where: eq(paymentAttempts.merchantTradeNo, trade.merchantTradeNo) })
      : undefined;
    if (!found) {
      await this.record(db, provider.code, null, source, "unknown_trade", trade);
      this.logger.warn(`${provider.code} 通知對應不到付款紀錄`);
      return "unknown_trade";
    }
    let outcome: Outcome;
    try {
      outcome = await db.transaction((tx) => this.applyLocked(tx, provider, trade, source, found));
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      await this.record(db, provider.code, found.id, source, "trade_no_conflict", trade);
      outcome = "trade_no_conflict";
    }
    const log = `付款 ${found.merchantTradeNo}（${provider.code}/${source}）：${outcome}`;
    if (["paid", "duplicate", ...UNPAID_OUTCOMES].includes(outcome)) this.logger.log(log);
    else this.logger.warn(log);
    if (outcome === "paid" || outcome === "oversold") this.jobs.kick();
    return outcome;
  }

  private async applyLocked(tx: Tx, provider: PaymentProvider, trade: TradeResult, source: Source, found: PaymentAttempt): Promise<Outcome> {
    // 固定加鎖順序：訂單 → 付款 → 商品
    const [order] = await tx.select().from(orders).where(eq(orders.id, found.orderId)).for("update");
    const [attempt] = await tx.select().from(paymentAttempts).where(eq(paymentAttempts.id, found.id)).for("update");
    const finish = async (outcome: Outcome, review = false) => {
      await this.record(tx, provider.code, attempt.id, source, outcome, trade);
      if (review) await this.flag(tx, order.id, outcome as ReviewReason);
      return outcome;
    };

    // 交易必須屬於同一供應商、同一環境、同一商店
    if (
      attempt.provider !== provider.code ||
      (attempt.mode && attempt.mode !== provider.mode) ||
      trade.merchantId !== provider.merchantId ||
      (attempt.merchantId && attempt.merchantId !== trade.merchantId)
    ) {
      return finish("rejected_binding");
    }
    // 另一頁已使用這組編號：只說明這一頁沒有成立，不影響原本的付款
    if (trade.duplicateOrderNo) return finish("duplicate_order_no");
    // 供應商確實有這筆交易：記下序號，之後查詢不受查無額度限制
    if (trade.providerTradeNo && !attempt.providerTradeNo && provider.checkoutLifetimeMs !== null) {
      await tx.update(paymentAttempts).set({ providerTradeNo: trade.providerTradeNo }).where(eq(paymentAttempts.id, attempt.id));
    }
    if (source === "customer" || source === "return") {
      if (source === "customer" && trade.state === "pending") await this.saveInstructions(tx, order, attempt, trade);
      return finish("pending");
    }
    // 正式環境不接受模擬付款
    if (trade.simulated && provider.mode === "production") return finish("rejected_simulated");
    if (trade.settlement) await tx.update(paymentAttempts).set({ settlement: trade.settlement }).where(eq(paymentAttempts.id, attempt.id));
    // 已收款交易的例行查詢只更新請退款狀態，不逐次留下事件
    if (attempt.status === "paid" && trade.state === "paid" && trade.providerTradeNo && attempt.providerTradeNo && trade.providerTradeNo !== attempt.providerTradeNo) {
      // 同一組編號出現第二筆收款：沒有對應的付款紀錄可退款，須到供應商後台處理。每筆只標記一次
      const known = await tx.query.paymentEvents.findFirst({
        where: and(eq(paymentEvents.attemptId, attempt.id), eq(paymentEvents.outcome, "second_charge"), sql`${paymentEvents.summary}->>'tradeNo' = ${trade.providerTradeNo}`),
      });
      if (known) return "duplicate";
      return finish("second_charge", true);
    }
    if (attempt.status === "paid") return source === "query" ? "duplicate" : finish("duplicate");

    if (trade.state !== "paid") {
      const lifetime = provider.checkoutLifetimeMs;
      if (trade.state === "not_found" && lifetime !== null && ["created", "failed"].includes(attempt.status) && Date.now() - attempt.createdAt.getTime() > lifetime) {
        await tx.update(paymentAttempts).set({ status: "expired" }).where(eq(paymentAttempts.id, attempt.id));
        return finish("expired");
      }
      // CustomerURL 可能遺失，由查詢補回繳費資訊
      await this.saveInstructions(tx, order, attempt, trade);
      const failed = trade.state === "failed";
      if (failed && attempt.status === "created") {
        await tx.update(paymentAttempts).set({ status: "failed" }).where(eq(paymentAttempts.id, attempt.id));
      }
      return finish(failed ? "failed" : "pending");
    }

    const paid = { method: this.actualMethod(attempt, trade), providerTradeNo: trade.providerTradeNo ?? null, paymentType: trade.paymentType?.slice(0, 50) ?? null, paidAt: trade.paidAt ?? new Date() };
    if (trade.currency !== attempt.currency || trade.amount !== (attempt.amount ?? order.totalAmount)) {
      await tx.update(paymentAttempts).set({ ...paid, status: "exception" }).where(eq(paymentAttempts.id, attempt.id));
      return finish("amount_mismatch", true);
    }

    await tx.update(paymentAttempts).set({ ...paid, status: "paid", amount: trade.amount }).where(eq(paymentAttempts.id, attempt.id));

    // 已收到錢但訂單無法正常轉為已付款：保留款項紀錄，轉人工處理
    if (order.status === "cancelled") return finish("paid_after_cancel", true);
    if (order.isPaid) return finish("duplicate_payment", true);
    if (order.status !== "pending" || order.paymentType === "CVS_COD") return finish("unexpected_payment", true);

    const complete = await this.settle(tx, order, {
      paymentType: paid.paymentType ?? provider.code,
      paidAt: paid.paidAt,
      // 顯示實際完成付款的那組編號
      merchantTradeNo: attempt.merchantTradeNo,
    });
    return complete ? finish("paid") : finish("oversold", true);
  }

  /** 沿用編號時，客人可能在舊付款頁以先前選的方式付款；錢包付款回報為信用卡，維持原選擇 */
  private actualMethod(attempt: PaymentAttempt, trade: TradeResult): string | null {
    if (!trade.method || (trade.method === "credit" && methodInfo(attempt.method).cardRefund)) return attempt.method;
    return trade.method;
  }

  /** 儲存繳費帳號，並把庫存保留延長到繳費期限之後 */
  private async saveInstructions(tx: Tx, order: Order, attempt: PaymentAttempt, trade: TradeResult) {
    const info = trade.instructions;
    if (!info || attempt.status !== "created" || trade.amount !== attempt.amount) return;
    const payableUntil = new Date(info.expiresAt);
    const method = this.actualMethod(attempt, trade);
    await tx
      .update(paymentAttempts)
      .set({ method, instructions: info, payableUntil, providerTradeNo: trade.providerTradeNo ?? attempt.providerTradeNo })
      .where(eq(paymentAttempts.id, attempt.id));
    const hold = new Date(payableUntil.getTime() + methodInfo(method).bufferMinutes * 60_000);
    if (order.status === "pending" && order.stockHoldExpiresAt && order.stockHoldExpiresAt < hold) {
      await tx.update(orders).set({ stockHoldExpiresAt: hold, updatedAt: new Date() }).where(eq(orders.id, order.id));
    }
  }

  /** 訂單轉為已付款、扣庫存並排入後續作業。庫存不足時仍保留付款，但不自動建立物流 */
  private async settle(tx: Tx, order: Order, values: { paymentType: string; paidAt: Date; merchantTradeNo?: string }) {
    await tx.update(orders).set({ ...values, isPaid: true, status: "paid", updatedAt: new Date() }).where(eq(orders.id, order.id));
    const complete = await this.inventory.deductForOrder(tx, order.id);
    await this.jobs.enqueuePaid(tx, order, complete);
    return complete;
  }

  /** 管理員人工確認收款（例如臨櫃匯款）；需已鎖定訂單 */
  async settleManually(tx: Tx, order: Order, adminId: string) {
    const complete = await this.settle(tx, order, { paymentType: order.paymentType ?? "Manual", paidAt: new Date() });
    await tx.insert(paymentEvents).values({ provider: "manual", source: "manual", outcome: "paid", summary: { orderId: order.id, adminId } });
    if (!complete) await this.flag(tx, order.id, "oversold");
  }

  async flag(db: DbOrTx, orderId: string, reason: ReviewReason) {
    await db.update(orders).set({ reviewReason: reason, reviewAt: new Date(), updatedAt: new Date() }).where(eq(orders.id, orderId));
  }
}
