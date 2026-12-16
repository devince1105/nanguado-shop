import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { getDb, orderJobs, orders, type DbOrTx, type Order, type OrderItem, type OrderJob, type OrderJobType } from "@repo/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { EcpayInvoiceService } from "../ecpay/ecpay-invoice.service";
import { EcpayLogisticsService, type LogisticsOrder } from "../ecpay/ecpay-logistics.service";
import { MailService } from "../mail/mail.service";
import { paidEmail } from "./paid-email";
import { isFullyRefunded } from "./refund-state";

const BACKOFF_MINUTES = [1, 5, 30, 120, 360];
const MAX_ATTEMPTS = BACKOFF_MINUTES.length + 1;

/**
 * 付款後的外部作業（outbox）。
 * 作業與付款在同一交易寫入，程序中斷也不會遺失；每個訂單每種作業只有一筆。
 * 重試前會先向供應商回查，避免重複開發票或重複建物流單。
 */
@Injectable()
export class OrderJobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrderJobsService.name);
  private timer?: NodeJS.Timeout;
  private draining?: Promise<void>;

  constructor(
    private readonly invoices: EcpayInvoiceService,
    private readonly logistics: EcpayLogisticsService,
    private readonly mail: MailService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === "test") return;
    this.timer = setInterval(() => this.kick(), 60_000);
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async enqueue(db: DbOrTx, orderId: string, type: OrderJobType, delayMs = 0) {
    await db
      .insert(orderJobs)
      .values({ orderId, type, nextRunAt: new Date(Date.now() + delayMs) })
      .onConflictDoNothing();
  }

  /** 已付款訂單的後續作業 */
  async enqueuePaid(db: DbOrTx, order: Pick<Order, "id" | "shippingType">, shippable: boolean) {
    await this.enqueue(db, order.id, this.invoices.enabled ? "invoice" : "paid_email");
    if (shippable && order.shippingType === "cvs") await this.enqueue(db, order.id, "logistics");
  }

  /** 交易提交後呼叫；不等待結果 */
  kick() {
    if (process.env.NODE_ENV === "test") return;
    void this.drain().catch((err) => this.logger.error("背景作業執行失敗", (err as Error).stack));
  }

  async retry(jobId: string) {
    const [job] = await getDb()
      .update(orderJobs)
      .set({ status: "pending", nextRunAt: new Date() })
      .where(and(eq(orderJobs.id, jobId), eq(orderJobs.status, "failed")))
      .returning();
    if (job) this.kick();
    return job ?? null;
  }

  drain(): Promise<void> {
    this.draining ??= this.loop().finally(() => (this.draining = undefined));
    return this.draining;
  }

  private async loop() {
    for (let i = 0; i < 100; i++) {
      const job = await this.claim();
      if (!job) return;
      await this.run(job);
    }
  }

  /** SKIP LOCKED：多個執行個體不會取到同一筆；執行中斷 10 分鐘後可重新取得 */
  private async claim(): Promise<OrderJob | undefined> {
    const [job] = await getDb()
      .update(orderJobs)
      .set({ status: "running", lockedAt: new Date(), attempts: sql`${orderJobs.attempts} + 1` })
      .where(
        eq(
          orderJobs.id,
          sql`(SELECT id FROM order_jobs
               WHERE (status = 'pending' AND next_run_at <= now())
                  OR (status = 'running' AND locked_at < now() - interval '10 minutes')
               ORDER BY next_run_at LIMIT 1 FOR UPDATE SKIP LOCKED)`,
        ),
      )
      .returning();
    return job;
  }

  private async run(job: OrderJob) {
    const db = getDb();
    try {
      const order = await db.query.orders.findFirst({ where: eq(orders.id, job.orderId), with: { items: true } });
      if (order && order.status !== "cancelled") await this.handle(job, order);
      await db.update(orderJobs).set({ status: "done", lockedAt: null, lastError: null }).where(eq(orderJobs.id, job.id));
    } catch (err) {
      const giveUp = job.attempts >= MAX_ATTEMPTS;
      const wait = BACKOFF_MINUTES[Math.min(job.attempts - 1, BACKOFF_MINUTES.length - 1)];
      this.logger.error(`訂單 ${job.orderId} 的 ${job.type} 作業第 ${job.attempts} 次失敗`, (err as Error).stack);
      await db
        .update(orderJobs)
        .set({
          status: giveUp ? "failed" : "pending",
          lockedAt: null,
          nextRunAt: new Date(Date.now() + wait * 60_000),
          lastError: (err as Error).message.slice(0, 300),
        })
        .where(eq(orderJobs.id, job.id));
      if (giveUp) {
        await db
          .update(orders)
          .set({ reviewReason: "job_failed", reviewAt: new Date() })
          .where(and(eq(orders.id, job.orderId), isNull(orders.reviewReason)));
      }
    }
  }

  private async handle(job: OrderJob, order: Order & { items: OrderItem[] }) {
    if (job.type === "paid_email") {
      const { sent } = await this.mail.sendMail(paidEmail(order, order.items));
      if (!sent) throw new Error("付款通知信寄送失敗");
    } else if (job.type === "invoice") {
      await this.issueInvoice(job, order);
    } else {
      await this.createShipment(job, order);
    }
  }

  private async issueInvoice(job: OrderJob, order: Order & { items: OrderItem[] }) {
    const db = getDb();
    if (order.invoiceStatus !== "issued" && order.invoiceStatus !== "voided" && this.invoices.enabled) {
      // 前一次結果不明時先回查，避免同一訂單開出兩張
      const existing = job.attempts > 1 ? await this.invoices.findByOrder(order) : null;
      const result = existing ?? (await this.invoices.issueInvoice(order, order.items));
      await db
        .update(orders)
        .set(
          result.success
            ? { invoiceNo: result.invoiceNo, invoiceDate: result.invoiceDate ?? null, invoiceStatus: "issued", invoiceRtnCode: result.rtnCode }
            : { invoiceStatus: "failed", invoiceRtnCode: result.rtnCode },
        )
        .where(eq(orders.id, order.id));
      // 發票失敗也要通知付款成功；重試不會重複寄
      await this.enqueue(db, order.id, "paid_email");
      if (!result.success) throw new Error(`發票開立失敗（代碼 ${result.rtnCode}）`);
      return;
    }
    await this.enqueue(db, order.id, "paid_email");
  }

  private async createShipment(job: OrderJob, order: Order & { items: OrderItem[] }) {
    if (order.logisticsId) return;
    const cod = order.paymentType === "CVS_COD";
    if (!cod && !order.isPaid) return;
    // 重試可能晚於退款：已全額退款或退款處理中的訂單不再建立物流單
    if (await isFullyRefunded(getDb(), order.id)) return;
    const existing = job.attempts > 1 || cod ? await this.logistics.findByOrder(order) : null;
    const info = existing ?? (await this.logistics.createLogisticsOrder(order, order.items, cod ? "Y" : "N"));
    await this.saveShipment(getDb(), order.id, info);
  }

  async saveShipment(db: DbOrTx, orderId: string, info: LogisticsOrder) {
    await db
      .update(orders)
      .set({
        logisticsId: info.logisticsId,
        logisticsNo: info.logisticsNo,
        logisticsValidationNo: info.logisticsValidationNo || null,
        logisticsStatus: "0",
        updatedAt: new Date(),
      })
      .where(eq(orders.id, orderId));
  }
}
