import { Body, Controller, Get, Header, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Query, Res, UseGuards, ConflictException } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { getDb, orderJobs, orders, paymentAttempts, paymentEvents, refunds } from "@repo/db";
import { IsBoolean, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, IsIn } from "class-validator";
import { Type } from "class-transformer";
import { desc, eq, inArray, isNotNull } from "drizzle-orm";
import type { Response } from "express";
import { AdminGuard, RequireRecentMfa } from "../auth/admin.guard";
import { CurrentUser } from "../auth/current-user.decorator";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { EcpayLogisticsService } from "../ecpay/ecpay-logistics.service";
import { OrderJobsService } from "./order-jobs.service";
import { PAYMENT_VIEWS, PaymentReportService } from "./payment-report.service";
import { PaymentTransactionService } from "./payment-transaction.service";
import { REVIEW_REASONS, TradeUnknownError } from "./payment.types";
import { RefundService } from "./refund.service";

class RefundDto {
  @IsUUID() attemptId!: string;
  @IsInt() @Min(1) @Max(100_000_000) amount!: number;
  @IsOptional() @IsString() @MaxLength(200) reason?: string;
  /** 前端每次操作產生一個，重送時沿用 */
  @IsUUID() idempotencyKey!: string;
}
class ResolveRefundDto {
  @IsBoolean() succeeded!: boolean;
  @IsOptional() @IsString() @MaxLength(64) providerRef?: string;
}

class PaymentListQuery {
  @IsOptional() @IsIn(PAYMENT_VIEWS) view?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100_000) page?: number;
}
class PaymentSummaryQuery {
  @Matches(/^20\d{2}-(0[1-9]|1[0-2])$/) month!: string;
}

@ApiTags("Payments")
@Controller("payments")
export class PaymentsController {
  constructor(
    private readonly payments: PaymentTransactionService,
    private readonly logistics: EcpayLogisticsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** 藍新 NotifyURL */
  @Post("newebpay/notify")
  @SkipThrottle()
  @HttpCode(200)
  @Header("Content-Type", "text/plain")
  async newebpayNotify(@Body() payload: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const reply = await this.payments.handleCallback("newebpay", payload);
    // 非 200 會讓藍新重送並寄信通知商店，金鑰設定錯誤時才不會無聲遺失付款
    if (reply === "REJECTED") res.status(400);
    return reply;
  }

  /** 藍新 ReturnURL：客人付款後由瀏覽器送達，只導回訂單頁，不改變付款狀態 */
  @Post("newebpay/return")
  async newebpayReturn(@Body() payload: Record<string, unknown>, @Res() res: Response) {
    this.backToOrder(res, await this.payments.handleBrowser("newebpay", payload, "return"));
  }

  /** 藍新 CustomerURL：取得 ATM 帳號或超商代碼後由瀏覽器送達 */
  @Post("newebpay/customer")
  async newebpayCustomer(@Body() payload: Record<string, unknown>, @Res() res: Response) {
    this.backToOrder(res, await this.payments.handleBrowser("newebpay", payload, "customer"));
  }

  /** 客人重新整理或直接開啟時沒有內容，導回訂單列表 */
  @Get(["newebpay/return", "newebpay/customer"])
  newebpayLanding(@Res() res: Response) {
    this.backToOrder(res, null);
  }

  /** 目的地固定為本站前台，不使用請求內容組成網址 */
  private backToOrder(res: Response, orderId: string | null) {
    res.set("Cache-Control", "no-store").redirect(303, `${this.config.webBaseUrl}${orderId ? `/orders/${orderId}/success` : "/member/orders"}`);
  }

  /** 結帳頁可用的付款 / 配送方式 */
  @Get("options")
  options() {
    return { onlinePayment: this.payments.available, methods: this.payments.methods, storePickup: this.logistics.enabled, codMaxAmount: this.config.orderLimits.codMaxAmount };
  }
}

@ApiTags("Admin - Payments")
@ApiBearerAuth()
@Controller("admin")
@UseGuards(AdminGuard)
export class AdminPaymentsController {
  constructor(
    private readonly payments: PaymentTransactionService,
    private readonly refundService: RefundService,
    private readonly jobs: OrderJobsService,
    private readonly report: PaymentReportService,
  ) {}

  /** 付款對帳列表 */
  @Get("payments")
  list(@Query() query: PaymentListQuery) {
    return this.report.list(query);
  }

  @Get("payments/summary")
  summary(@Query() query: PaymentSummaryQuery) {
    return this.report.summary(query.month);
  }

  /** 需要人工處理的訂單 */
  @Get("payment-reviews")
  async reviews() {
    const rows = await getDb()
      .select({ id: orders.id, merchantTradeNo: orders.merchantTradeNo, status: orders.status, totalAmount: orders.totalAmount, reviewReason: orders.reviewReason, reviewAt: orders.reviewAt })
      .from(orders)
      .where(isNotNull(orders.reviewReason))
      .orderBy(desc(orders.reviewAt))
      .limit(200);
    return rows.map((r) => ({ ...r, reviewText: REVIEW_REASONS[r.reviewReason as keyof typeof REVIEW_REASONS] ?? r.reviewReason }));
  }

  @Get("orders/:id/payments")
  async detail(@Param("id", ParseUUIDPipe) id: string) {
    const db = getDb();
    const attempts = await db.query.paymentAttempts.findMany({ where: eq(paymentAttempts.orderId, id) });
    const [events, refundRows, jobs] = await Promise.all([
      attempts.length
        ? db.query.paymentEvents.findMany({ where: inArray(paymentEvents.attemptId, attempts.map((a) => a.id)), orderBy: desc(paymentEvents.createdAt), limit: 50 })
        : [],
      db.query.refunds.findMany({ where: eq(refunds.orderId, id) }),
      db.query.orderJobs.findMany({ where: eq(orderJobs.orderId, id) }),
    ]);
    return { attempts, events, refunds: refundRows, jobs };
  }

  /** 以原供應商查詢付款結果 */
  @Post("payments/:attemptId/reconcile")
  async reconcile(@Param("attemptId", ParseUUIDPipe) attemptId: string) {
    const attempt = await getDb().query.paymentAttempts.findFirst({ where: eq(paymentAttempts.id, attemptId) });
    if (!attempt) throw new NotFoundException("找不到付款紀錄");
    try {
      return { outcome: await this.payments.reconcile(attempt) };
    } catch (err) {
      if (err instanceof TradeUnknownError) throw new ConflictException(`結果不明：${err.message}`);
      throw err;
    }
  }

  /** 商店未開啟自動請款時，由管理員請款 */
  @Post("payments/:attemptId/capture")
  @RequireRecentMfa()
  capture(@Param("attemptId", ParseUUIDPipe) attemptId: string) {
    return this.refundService.capture(attemptId);
  }

  @Post("orders/:id/refunds")
  @RequireRecentMfa()
  refund(@Param("id", ParseUUIDPipe) id: string, @Body() dto: RefundDto, @CurrentUser() admin: { userId: string }) {
    return this.refundService.request(id, admin.userId, dto);
  }

  @Post("refunds/:id/resolve")
  @RequireRecentMfa()
  resolveRefund(@Param("id", ParseUUIDPipe) id: string, @Body() dto: ResolveRefundDto) {
    return this.refundService.resolve(id, dto.succeeded, dto.providerRef);
  }

  /** 向供應商查詢已受理或結果不明的退款 */
  @Post("refunds/:id/sync")
  async syncRefund(@Param("id", ParseUUIDPipe) id: string) {
    try {
      return await this.refundService.sync(id);
    } catch (err) {
      if (err instanceof TradeUnknownError) throw new ConflictException(`結果不明：${err.message}`);
      throw err;
    }
  }

  /** 人工處理完成後結案 */
  @Post("orders/:id/review/resolve")
  async resolveReview(@Param("id", ParseUUIDPipe) id: string) {
    const [row] = await getDb().update(orders).set({ reviewReason: null, reviewAt: null }).where(eq(orders.id, id)).returning({ id: orders.id });
    if (!row) throw new NotFoundException("找不到訂單");
    return row;
  }

  @Post("jobs/:id/retry")
  async retryJob(@Param("id", ParseUUIDPipe) id: string) {
    const job = await this.jobs.retry(id);
    if (!job) throw new NotFoundException("找不到可重試的作業");
    return job;
  }
}
