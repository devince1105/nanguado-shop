import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { getDb, orders, refunds } from "@repo/db";
import { and, eq, gt, inArray, isNotNull } from "drizzle-orm";
import { RateLimitService, type Limit } from "../auth/rate-limit.service";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { MailService } from "../mail/mail.service";
import { NewebpayProvider } from "./newebpay.provider";
import { REVIEW_REASONS, type ReviewReason } from "./payment.types";

const DAY_MS = 86_400_000;

/**
 * 需人工處理的款項通知管理員。每件事只寄一次（以資料庫去重，多個執行個體也不會重複）；
 * 寄送失敗會在下次重試。信件只含訂單 ID 與原因，不含客人資料。
 */
@Injectable()
export class PaymentAlertService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentAlertService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly limits: RateLimitService,
    private readonly mail: MailService,
    private readonly newebpay: NewebpayProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === "test") return;
    this.timer = setInterval(() => void this.run().catch((err) => this.logger.error("付款警示失敗", (err as Error).stack)), 10 * 60_000);
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async run(): Promise<number> {
    const to = this.config.alertEmail;
    if (!to) return 0;
    const db = getDb();
    const since = new Date(Date.now() - DAY_MS);
    const [flagged, unresolved, health] = await Promise.all([
      db.select({ id: orders.id, reason: orders.reviewReason, at: orders.reviewAt }).from(orders).where(and(isNotNull(orders.reviewReason), gt(orders.reviewAt, since))),
      db.select({ id: refunds.id, orderId: refunds.orderId }).from(refunds).where(and(inArray(refunds.status, ["unknown"]), gt(refunds.updatedAt, since))),
      this.newebpay.queryHealth(),
    ]);
    const events = [
      ...flagged.map((o) => ({ subject: `order:${o.id}:${o.reason}:${o.at?.getTime()}`, text: `訂單 ${o.id}：${REVIEW_REASONS[o.reason as ReviewReason] ?? o.reason}` })),
      ...unresolved.map((r) => ({ subject: `refund:${r.id}`, text: `訂單 ${r.orderId}：退款結果不明，請先查詢進度，不要另外退款` })),
      ...(health?.lockedUntil ? [{ subject: `lock:${health.lockedUntil}`, text: "藍新查詢已遭鎖定約 4 小時，期間無法自動補查付款與退款" }] : []),
    ];
    const fresh: { limit: Limit; text: string }[] = [];
    for (const e of events) {
      const limit = { name: "payment-alert", subject: e.subject, max: 1, windowSec: 7 * 86_400 };
      if (await this.limits.consume(limit).then(() => true, () => false)) fresh.push({ limit, text: e.text });
    }
    if (!fresh.length) return 0;
    const { sent } = await this.mail.sendMail({
      to,
      subject: `【需處理】付款異常 ${fresh.length} 件`,
      html: `<ul>${fresh.map((f) => `<li>${f.text}</li>`).join("")}</ul><p><a href="${this.config.webBaseUrl}/admin/payments">開啟付款對帳</a></p>`,
    });
    if (!sent) await Promise.all(fresh.map((f) => this.limits.clear(f.limit)));
    return sent ? fresh.length : 0;
  }
}
