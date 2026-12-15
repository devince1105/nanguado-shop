import { Inject, Injectable, Logger } from "@nestjs/common";
import { getDb, orders, paymentAttempts } from "@repo/db";
import { eq } from "drizzle-orm";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { EcpayInvoiceService } from "./ecpay-invoice.service";
import { EcpayLogisticsService } from "./ecpay-logistics.service";
import { OrderJobsService } from "../payments/order-jobs.service";

/** 消費者成功取件（依綠界文件）：2067 = 7-ELEVEN、3022 = 全家 / 萊爾富 */
const PICKED_UP = ["2067", "3022"];

@Injectable()
export class LogisticsStatusService {
  private readonly logger = new Logger(LogisticsStatusService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly logistics: EcpayLogisticsService,
    private readonly invoices: EcpayInvoiceService,
    private readonly jobs: OrderJobsService,
  ) {}

  async handle(payload: Record<string, unknown>): Promise<string> {
    if (!this.logistics.verifyCallback(payload ?? {})) {
      this.logger.warn("物流通知驗證失敗，已忽略");
      return "0|Rejected";
    }
    const p = payload as Record<string, string>;
    const cfg = this.config.ecpay.logistics;
    if (!cfg.enabled || p.MerchantID !== cfg.merchantId || !p.MerchantTradeNo) return "0|Rejected";

    const attempt = await getDb().query.paymentAttempts.findFirst({ where: eq(paymentAttempts.merchantTradeNo, p.MerchantTradeNo) });
    if (!attempt) {
      this.logger.warn("物流通知對應不到訂單");
      return "1|OK";
    }

    const accepted = await getDb().transaction(async (tx) => {
      const [order] = await tx.select().from(orders).where(eq(orders.id, attempt.orderId)).for("update");
      if (order.logisticsId && p.AllPayLogisticsID && order.logisticsId !== p.AllPayLogisticsID) return false;

      const pickedUp = PICKED_UP.includes(p.RtnCode);
      const collected = pickedUp && order.paymentType === "CVS_COD" && !order.isPaid;
      const settles = collected && order.status !== "cancelled";
      await tx
        .update(orders)
        .set({
          logisticsStatus: `${p.RtnCode}:${p.RtnMsg ?? ""}`.slice(0, 50),
          updatedAt: new Date(),
          ...(settles && { isPaid: true, status: "completed", paidAt: new Date() }),
          ...(collected && !settles && { reviewReason: "cod_collected_after_cancel", reviewAt: new Date() }),
        })
        .where(eq(orders.id, order.id));
      // 貨到付款在取件收款後才開立發票；同一訂單只會有一筆作業
      if (settles) await this.jobs.enqueue(tx, order.id, this.invoices.enabled ? "invoice" : "paid_email");
      return true;
    });
    this.logger.log(`物流 ${p.MerchantTradeNo} 狀態 ${String(p.RtnCode).slice(0, 10)}${accepted ? "" : "（物流編號不符，已忽略）"}`);
    if (accepted) this.jobs.kick();
    return accepted ? "1|OK" : "0|Rejected";
  }
}
