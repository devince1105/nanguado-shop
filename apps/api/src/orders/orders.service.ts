import {
  BadRequestException,
  Inject,
  Injectable,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  cartItems,
  getDb,
  orders,
  orderItems,
  paymentAttempts,
  refunds,
  users,
  type Order,
  type Tx,
} from "@repo/db";
import { and, count, desc, eq, gt, inArray, isNotNull, or, sql, type SQL } from "drizzle-orm";
import { RateLimitService } from "../auth/rate-limit.service";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { CartService } from "../cart/cart.service";
import { LogisticsRejectedError, EcpayLogisticsService } from "../ecpay/ecpay-logistics.service";
import { InventoryService, type StockLine } from "../inventory/inventory.service";
import { OrderJobsService } from "../payments/order-jobs.service";
import { PaymentTransactionService } from "../payments/payment-transaction.service";
import { isFullyRefunded } from "../payments/refund.service";
import { paymentView } from "../payments/payment-view";
import type { PaymentMethod } from "../payments/payment-methods";
import { generateMerchantTradeNo } from "../payments/trade-no";
import { EcpayInvoiceService } from "../ecpay/ecpay-invoice.service";

import type { CreateOrderDto } from "./dto/create-order.dto";
import { paging } from "../common/validation";

/** 滿 NT$1,000 免運，未滿收 NT$60 */
const FREE_SHIPPING_THRESHOLD = 1000;
const SHIPPING_FEE = 60;

export const ORDER_STATUSES = [
  "pending",
  "paid",
  "shipped",
  "completed",
  "cancelled",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export function calcShippingFee(subtotal: number): number {
  return subtotal >= FREE_SHIPPING_THRESHOLD ? 0 : SHIPPING_FEE;
}


/**
 * 後台可執行的狀態轉換。已取消為終點，需重新下單。
 * 貨到付款未經線上付款，可由待付款直接出貨 / 完成。
 */
const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending: ["paid", "cancelled"],
  paid: ["shipped", "completed", "cancelled"],
  shipped: ["completed", "cancelled"],
  completed: ["cancelled"],
  cancelled: [],
};
const COD_FROM_PENDING: OrderStatus[] = ["shipped", "completed"];

export function validateTaxId(taxId: string): boolean {
  if (!/^\d{8}$/.test(taxId)) return false;
  const multipliers = [1, 2, 1, 2, 1, 2, 4, 1];
  let sum = 0;
  let hasSeven = false;
  for (let i = 0; i < 8; i++) {
    const num = parseInt(taxId[i]);
    const product = num * multipliers[i];
    sum += Math.floor(product / 10) + (product % 10);
    if (i === 6 && num === 7) hasSeven = true;
  }
  if (sum % 5 === 0) return true;
  if (hasSeven && (sum - 9) % 5 === 0) return true;
  return false;
}

@Injectable()
export class OrdersService {
  constructor(
    private readonly cartService: CartService,
    private readonly payments: PaymentTransactionService,
    private readonly inventory: InventoryService,
    private readonly jobs: OrderJobsService,
    private readonly ecpayInvoiceService: EcpayInvoiceService,
    private readonly ecpayLogisticsService: EcpayLogisticsService,
    private readonly rateLimit: RateLimitService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async create(dto: CreateOrderDto & { userId: string }) {
    const shippingType = dto.shippingType || "home";

    // 發票校驗與格式校驗
    const invoiceType = dto.invoiceType || "individual";
    if (invoiceType === "carrier") {
      if (dto.carrierType === "mobile") {
        if (!dto.carrierNum || !/^\/[0-9A-Z.+-]{7}$/.test(dto.carrierNum)) {
          throw new BadRequestException("手機條碼格式錯誤，應為 / 開頭加 7 碼英數或符號");
        }
      } else if (dto.carrierType === "natural") {
        if (!dto.carrierNum || !/^[A-Z]{2}\d{14}$/.test(dto.carrierNum)) {
          throw new BadRequestException("自然人憑證格式錯誤，應為 2 碼大寫英文加 14 碼數字");
        }
      }
    } else if (invoiceType === "company") {
      if (!dto.companyTaxId || !validateTaxId(dto.companyTaxId)) {
        throw new BadRequestException("統一編號格式或檢查碼不正確");
      }
      if (!dto.companyTitle) {
        throw new BadRequestException("公司發票缺少公司抬頭");
      }
    } else if (invoiceType === "donate") {
      if (!dto.donationCode || !/^\d{3,7}$/.test(dto.donationCode)) {
        throw new BadRequestException("愛心碼格式錯誤，應為 3 至 7 碼數字");
      }
    }

    // 超商貨到付款僅限超商取貨（在建立訂單前先擋，避免產生孤兒訂單）
    if (dto.paymentMethod === "cvs_cod" && shippingType !== "cvs") {
      throw new BadRequestException("超商貨到付款僅限超商取貨使用");
    }

    if (shippingType === "home") {
      if (!dto?.recipientAddress) {
        throw new BadRequestException("缺少必填欄位：recipientAddress");
      }
    } else if (shippingType === "cvs") {
      if (!dto?.cvsStoreId || !dto?.cvsStoreName || !dto?.cvsStoreAddress) {
        throw new BadRequestException("缺少超商門市資訊 (cvsStoreId, cvsStoreName, cvsStoreAddress)");
      }
    } else {
      throw new BadRequestException(`不支援的配送方式：${shippingType}`);
    }

    // 服務停用時在建立任何資料前就拒絕，避免留下無法付款的訂單
    const method: PaymentMethod = !dto.paymentMethod || dto.paymentMethod === "credit_card" || dto.paymentMethod === "cvs_cod" ? "credit" : dto.paymentMethod;
    if (dto.paymentMethod !== "cvs_cod") {
      this.payments.assertAvailable(method);
    }
    if (shippingType === "cvs" && !this.ecpayLogisticsService.enabled) {
      throw new ServiceUnavailableException("超商取貨目前暫停服務");
    }

    const db = getDb();

    // 取得下單商品清單（購物車或直接購買）
    let lineItems: StockLine[] = [];
    let cartItemIds: string[] = [];
    if (dto.items?.length) {
      lineItems = dto.items.map((item) => ({
        productId: item.productId,
        quantity: item.quantity,
        selectedVariant: item.selectedVariant ?? null,
      }));
    } else if (dto.userId || dto.sessionId) {
      const cart = await this.cartService.getCart(dto.sessionId || "", dto.userId);
      if (!cart.items.length) {
        throw new BadRequestException("購物車是空的");
      }
      cartItemIds = cart.items.map((item) => item.id);
    } else {
      throw new BadRequestException("請提供 userId、sessionId 或 items");
    }

    const isCod = dto.paymentMethod === "cvs_cod";
    await this.rateLimit.consume({ name: "order", subject: dto.userId, max: this.config.orderLimits.perHour, windowSec: 3600 });
    const { order, attempt, taken } = await db.transaction(async (tx) => {
      if (isCod) await this.assertCodAllowed(tx, dto.userId, dto.recipientPhone);
      else await this.assertUnpaidAllowed(tx, dto.userId);
      // 在同一交易內取走購物車項目：連點或並行送出時，同一份購物車只會成立一筆訂單
      const taken = cartItemIds.length ? await tx.delete(cartItems).where(inArray(cartItems.id, cartItemIds)).returning() : [];
      if (taken.length !== cartItemIds.length) throw new ConflictException("購物車內容已變更，請重新確認後再送出");
      if (cartItemIds.length) lineItems = taken;

      // 鎖定商品後才檢查庫存與取價，並合併相同商品規格，避免拆列繞過或並行超賣
      const locked = await this.inventory.lock(tx, lineItems.map((i) => i.productId));
      const lines = this.inventory.assertAvailable(locked, lineItems);
      const subtotal = lines.reduce((sum, i) => sum + i.quantity * locked.get(i.productId)!.price, 0);
      const totalAmount = subtotal + calcShippingFee(subtotal);
      const { codMaxAmount } = this.config.orderLimits;
      if (isCod && totalAmount > codMaxAmount) {
        throw new BadRequestException(`貨到付款每筆上限為 NT$${codMaxAmount.toLocaleString("zh-TW")}，請改用線上付款`);
      }
      const stockHoldExpiresAt = isCod ? null : this.payments.holdUntil();
      const merchantTradeNo = generateMerchantTradeNo();

      const [order] = await tx
        .insert(orders)
        .values({
          merchantTradeNo,
          userId: dto.userId || null,
          totalAmount,
          stockHoldExpiresAt,
          status: "pending",
          recipientName: dto.recipientName,
          recipientPhone: dto.recipientPhone,
          recipientEmail: dto.recipientEmail,
          recipientAddress:
            shippingType === "cvs" ? `${dto.cvsStoreName} (${dto.cvsStoreId}) - ${dto.cvsStoreAddress}` : dto.recipientAddress || "",
          shippingType,
          cvsStoreId: dto.cvsStoreId || null,
          cvsStoreName: dto.cvsStoreName || null,
          cvsStoreAddress: dto.cvsStoreAddress || null,
          cvsSubType: dto.cvsSubType || null,
          paymentType: isCod ? "CVS_COD" : null,
          invoiceType,
          carrierType: dto.carrierType || null,
          carrierNum: dto.carrierNum || null,
          companyTaxId: dto.companyTaxId || null,
          companyTitle: dto.companyTitle || null,
          donationCode: dto.donationCode || null,
          invoiceStatus: "unissued",
        })
        .returning();
      await tx.insert(orderItems).values(
        lines.map((i) => {
          const product = locked.get(i.productId)!;
          return {
            orderId: order.id,
            productId: i.productId,
            productName: product.name,
            productImage: product.images[0] ?? null,
            unitPrice: product.price,
            quantity: i.quantity,
            selectedVariant: i.selectedVariant,
          };
        }),
      );

      if (isCod) {
        // 貨到付款下單即承諾出貨：同一交易內扣庫存；此編號供物流通知對應訂單
        await tx.insert(paymentAttempts).values({ orderId: order.id, merchantTradeNo, provider: "cod", amount: order.totalAmount });
        await this.inventory.deductForOrder(tx, order.id);
        return { order, attempt: null, taken };
      }
      // 下單即保留庫存；付款時不會重複扣，逾期由 OrderExpiryService 釋出
      if (stockHoldExpiresAt) await this.inventory.deductForOrder(tx, order.id);
      return { order, attempt: await this.payments.createAttempt(tx, order, merchantTradeNo, method), taken };
    });

    const created = await this.getById(order.id);
    if (attempt) {
      return { ...created, payment: this.payments.checkoutForm(created, created.items, attempt) };
    }

    try {
      const info = await this.ecpayLogisticsService.createLogisticsOrder(created, created.items, "Y");
      await this.jobs.saveShipment(db, order.id, info);
    } catch (err) {
      if (err instanceof LogisticsRejectedError || err instanceof ServiceUnavailableException) {
        // 確定沒有建單：回補庫存、移除訂單並還原購物車，讓使用者重試
        await db.transaction(async (tx) => {
          await this.inventory.restockForOrder(tx, order.id);
          await tx.delete(orders).where(eq(orders.id, order.id));
          if (taken.length) await tx.insert(cartItems).values(taken);
        });
        throw err;
      }
      // 逾時等結果不明的情況：保留訂單，由背景作業先回查再決定是否建單，避免重複
      await this.jobs.enqueue(db, order.id, "logistics", 60_000);
    }
    return { ...(await this.getById(order.id)), payment: null };
  }

  /**
   * 貨到付款未經付款就會扣庫存與建立物流，限制同一會員或同一收件電話未完成的筆數。
   * 以交易鎖排隊（先會員、後電話），避免並行下單繞過上限。
   */
  private async assertCodAllowed(tx: Tx, userId: string, phone: string) {
    const { openCod: max, codMaxUncollected } = this.config.orderLimits;
    const user = await tx.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user?.isEmailVerified) {
      throw new ForbiddenException("使用貨到付款前需先驗證 Email：請登出後以「忘記密碼」收取驗證碼並重設密碼，即完成驗證");
    }
    for (const [key, match] of [
      [`cod:user:${userId}`, eq(orders.userId, userId)],
      [`cod:phone:${phone}`, eq(orders.recipientPhone, phone)],
    ] as const) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
      const [{ open }] = await tx
        .select({ open: count() })
        .from(orders)
        .where(and(match, eq(orders.paymentType, "CVS_COD"), inArray(orders.status, ["pending", "shipped"])));
      if (open >= max) throw new ConflictException("尚有未完成取貨的貨到付款訂單，請完成取貨後再下單，或改用線上付款");
    }
    if ((await this.countUncollected(tx, user, phone)) >= codMaxUncollected) {
      throw new ForbiddenException("因先前有多次未取貨紀錄，目前無法使用貨到付款，請改用線上付款或聯絡客服");
    }
  }

  /** 以會員或收件電話計算；人工解除後重新起算 */
  private async countUncollected(tx: Tx, user: { id: string; codResetAt: Date | null }, phone: string) {
    const [{ total }] = await tx
      .select({ total: count() })
      .from(orders)
      .where(
        and(
          or(eq(orders.userId, user.id), eq(orders.recipientPhone, phone)),
          user.codResetAt ? gt(orders.uncollectedAt, user.codResetAt) : isNotNull(orders.uncollectedAt),
        ),
      );
    return total;
  }

  /** 未付款訂單會占用庫存，限制同一會員同時保留的筆數 */
  private async assertUnpaidAllowed(tx: Tx, userId: string) {
    const { openUnpaid, stockHoldMinutes } = this.config.orderLimits;
    if (!stockHoldMinutes) return;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`unpaid:${userId}`}, 0))`);
    const [{ open }] = await tx
      .select({ open: count() })
      .from(orders)
      .where(and(eq(orders.userId, userId), eq(orders.status, "pending"), isNotNull(orders.stockHoldExpiresAt)));
    if (open >= openUnpaid) throw new ConflictException("尚有未付款的訂單，請先到「我的訂單」完成付款，或等待逾期自動取消後再下單");
  }

  /** 超商退回未取貨的包裹：取消訂單並計入未取貨次數。商品須驗貨後再由管理員調整庫存 */
  async markUncollected(id: string) {
    await getDb().transaction(async (tx) => {
      const [order] = await tx.select().from(orders).where(eq(orders.id, id)).for("update");
      if (!order) throw new NotFoundException(`找不到訂單：${id}`);
      if (order.paymentType !== "CVS_COD" || order.status !== "shipped") throw new ConflictException("只有已出貨的貨到付款訂單可以標記未取貨");
      const now = new Date();
      await tx.update(orders).set({ status: "cancelled", cancelReason: "uncollected", uncollectedAt: now, updatedAt: now }).where(eq(orders.id, id));
    });
    return this.getById(id);
  }

  async getById(id: string) {
    const db = getDb();
    const order = await db.query.orders.findFirst({
      where: eq(orders.id, id),
      with: { items: true },
    });
    if (!order) {
      throw new NotFoundException(`找不到訂單：${id}`);
    }
    const subtotal = order.items.reduce(
      (sum, item) => sum + item.unitPrice * item.quantity,
      0,
    );
    return {
      ...order,
      subtotal,
      shippingFee: Math.max(0, order.totalAmount - subtotal),
    };
  }

  /** 貨到付款訂單已扣庫存並建立物流，不可再線上付款；帳號仍可繳費或結果確認中時也不可 */
  private canRepay(order: Order, state: string) {
    const lapsed = order.stockHoldExpiresAt && order.stockHoldExpiresAt.getTime() <= Date.now();
    return order.status === "pending" && ["awaiting", "failed"].includes(state) && this.payments.available && !lapsed;
  }

  /** 只能查看自己的訂單；回 404 而非 403，避免洩漏訂單是否存在 */
  async getForCustomer(id: string, userId: string) {
    const order = await this.getById(id);
    if (order.userId !== userId) throw new NotFoundException(`找不到訂單：${id}`);
    const attempts = await getDb().query.paymentAttempts.findMany({ where: eq(paymentAttempts.orderId, id) });
    const latest = attempts.find((a) => a.merchantTradeNo === order.merchantTradeNo);
    const paymentInfo = paymentView(order, attempts, latest?.status === "created" && (await this.payments.hasReturned(latest.id)));
    return { ...order, paymentInfo, canRepay: this.canRepay(order, paymentInfo.state) };
  }

  async refreshPayment(id: string, userId: string) {
    const order = await getDb().query.orders.findFirst({ where: eq(orders.id, id) });
    if (!order || order.userId !== userId) throw new NotFoundException(`找不到訂單：${id}`);
    if (order.status === "pending" && order.paymentType !== "CVS_COD") {
      await this.rateLimit.consume({ name: "payment-refresh", subject: userId, max: 30, windowSec: 3600 });
      await this.payments.refresh(order);
    }
    return this.getForCustomer(id, userId);
  }

  async getByUserId(userId: string) {
    const db = getDb();
    const rows = await db.query.orders.findMany({
      where: eq(orders.userId, userId),
      with: { items: true },
      orderBy: (order, { desc }) => desc(order.createdAt),
    });
    const attempts = rows.length ? await db.query.paymentAttempts.findMany({ where: inArray(paymentAttempts.orderId, rows.map((o) => o.id)) }) : [];

    return rows.map((order) => {
      const subtotal = order.items.reduce(
        (sum, item) => sum + item.unitPrice * item.quantity,
        0,
      );
      
      const enhancedOrder = {
        ...order,
        subtotal,
        shippingFee: Math.max(0, order.totalAmount - subtotal),
      };

      const paymentInfo = paymentView(order, attempts.filter((a) => a.orderId === order.id));
      return { ...enhancedOrder, paymentInfo, canRepay: this.canRepay(order, paymentInfo.state) };
    });
  }

  // ---------- 後台管理 ----------

  /** 後台訂單列表：分頁 + 狀態篩選 */
  async adminList(query: {
    status?: string;
    page?: number;
    limit?: number;
  }) {
    const db = getDb();
    const { page, limit } = paging(query.page, query.limit, 20, 100);

    const conditions: SQL[] = [];
    if (query.status) {
      if (!ORDER_STATUSES.includes(query.status as OrderStatus)) {
        throw new BadRequestException(`無效的訂單狀態：${query.status}`);
      }
      conditions.push(eq(orders.status, query.status));
    }
    const where = conditions.length ? and(...conditions) : undefined;

    const [rows, [{ total }]] = await Promise.all([
      db.query.orders.findMany({
        where,
        with: { items: true },
        orderBy: desc(orders.createdAt),
        limit,
        offset: (page - 1) * limit,
      }),
      db.select({ total: count() }).from(orders).where(where),
    ]);

    const items = rows.map((order) => {
      const subtotal = order.items.reduce(
        (sum, item) => sum + item.unitPrice * item.quantity,
        0,
      );
      return {
        ...order,
        subtotal,
        shippingFee: Math.max(0, order.totalAmount - subtotal),
      };
    });

    return {
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  /** 更新訂單狀態：鎖定訂單、檢查轉換是否合法，並同步處理庫存 */
  async updateStatus(id: string, status: string, adminId: string) {
    if (!ORDER_STATUSES.includes(status as OrderStatus)) {
      throw new BadRequestException(`無效的訂單狀態：${status}（允許：${ORDER_STATUSES.join(" / ")}）`);
    }
    const next = status as OrderStatus;
    await getDb().transaction(async (tx) => {
      const [order] = await tx.select().from(orders).where(eq(orders.id, id)).for("update");
      if (!order) throw new NotFoundException(`找不到訂單：${id}`);
      const current = order.status as OrderStatus;
      if (current === next) return;
      const allowed = [
        ...TRANSITIONS[current],
        ...(current === "pending" && order.paymentType === "CVS_COD" ? COD_FROM_PENDING : []),
      ];
      if (!allowed.includes(next)) throw new ConflictException(`訂單無法由「${current}」改為「${next}」`);

      if (next === "paid") return this.payments.settleManually(tx, order, adminId);
      if (current === "paid" && next !== "cancelled" && (await isFullyRefunded(tx, id))) {
        throw new ConflictException("這筆訂單已全額退款或退款處理中，不可出貨；請改為「已取消」");
      }
      await tx.update(orders).set({ status: next, updatedAt: new Date(), ...(next === "completed" ? { completedAt: new Date() } : {}) }).where(eq(orders.id, id));
      if (next === "cancelled") await this.onCancelled(tx, order);
    });
    this.jobs.kick();
    return this.getById(id);
  }

  /** 尚未出貨才自動回補庫存；已出貨的退貨需先驗貨，由管理員調整 */
  private async onCancelled(tx: Tx, order: Order) {
    if (order.status === "pending" || order.status === "paid") await this.inventory.restockForOrder(tx, order.id);
    const attempts = await tx.query.paymentAttempts.findMany({ where: eq(paymentAttempts.orderId, order.id) });
    const refunded = await tx.query.refunds.findMany({ where: and(eq(refunds.orderId, order.id), eq(refunds.status, "succeeded")) });
    const received = attempts.filter((a) => a.status === "paid").reduce((sum, a) => sum + (a.amount ?? 0), 0);
    if (received > refunded.reduce((sum, r) => sum + r.amount, 0)) await this.payments.flag(tx, order.id, "refund_required");
  }

  async repay(orderId: string, userId: string, method: PaymentMethod = "credit") {
    const order = await getDb().query.orders.findFirst({ where: eq(orders.id, orderId) });
    if (!order || order.userId !== userId) throw new NotFoundException(`找不到訂單：${orderId}`);
    if (order.status !== "pending" || order.paymentType === "CVS_COD") {
      throw new BadRequestException("只有待付款的訂單才能重新付款");
    }
    // 每次重新付款都會向金流商查詢，過多查無交易會鎖住整間商店
    await this.rateLimit.consume({ name: "repay", subject: userId, max: 5, windowSec: 3600 });
    return { success: true, payment: await this.payments.repay(orderId, method) };
  }

  async voidInvoice(id: string) {
    const db = getDb();
    const order = await db.query.orders.findFirst({
      where: eq(orders.id, id),
    });
    if (!order) {
      throw new NotFoundException(`找不到該訂單：${id}`);
    }
    if (order.invoiceStatus !== "issued" || !order.invoiceNo || !order.invoiceDate) {
      throw new BadRequestException("此訂單無已開立之電子發票或缺少發票日期，無法作廢");
    }

    const result = await this.ecpayInvoiceService.voidInvoice(order.invoiceNo, order.invoiceDate);
    if (!result.success) {
      // 可能是前次已作廢但未收到回應：回查確認，讓重試得以完成
      const current = await this.ecpayInvoiceService.findByOrder(order).catch(() => null);
      if (!current?.voided) throw new BadRequestException(`發票作廢失敗：${result.message}`);
    }

    await db
      .update(orders)
      .set({
        invoiceStatus: "voided",
        updatedAt: new Date(),
      })
      .where(eq(orders.id, id));

    return this.getById(id);
  }
}
