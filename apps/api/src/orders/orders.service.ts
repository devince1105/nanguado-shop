import {
  BadRequestException,
  Injectable,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  getDb,
  orders,
  orderItems,
  paymentAttempts,
  refunds,
  type Order,
  type SelectedVariant,
  type Tx,
} from "@repo/db";
import { and, count, desc, eq, type SQL } from "drizzle-orm";
import { CartService } from "../cart/cart.service";
import { LogisticsRejectedError, EcpayLogisticsService } from "../ecpay/ecpay-logistics.service";
import { InventoryService, type StockLine } from "../inventory/inventory.service";
import { OrderJobsService } from "../payments/order-jobs.service";
import { PaymentTransactionService } from "../payments/payment-transaction.service";
import { generateMerchantTradeNo } from "../payments/trade-no";
import { EcpayInvoiceService } from "../ecpay/ecpay-invoice.service";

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

export type CreateOrderDto = {
  /** 會員 ID */
  userId?: string;
  /** 提供 sessionId 時，從該購物車取得下單商品並於成功後清空 */
  sessionId?: string;
  /** 或直接指定商品（直接購買） */
  items?: {
    productId: string;
    quantity: number;
    selectedVariant?: SelectedVariant | null;
  }[];
  recipientName: string;
  recipientPhone: string;
  recipientEmail: string;
  recipientAddress?: string;
  shippingType?: "home" | "cvs";
  cvsStoreId?: string;
  cvsStoreName?: string;
  cvsStoreAddress?: string;
  cvsSubType?: string;
  invoiceType?: "individual" | "carrier" | "company" | "donate";
  carrierType?: "member" | "mobile" | "natural";
  carrierNum?: string;
  companyTaxId?: string;
  companyTitle?: string;
  donationCode?: string;
  paymentMethod?: "credit_card" | "cvs_cod";
};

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
  ) {}

  async create(dto: CreateOrderDto) {
    const shippingType = dto.shippingType || "home";
    const requiredFields = ["recipientName", "recipientPhone", "recipientEmail"] as const;
    for (const field of requiredFields) {
      if (!dto?.[field]) {
        throw new BadRequestException(`缺少必填欄位：${field}`);
      }
    }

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
    if (dto.paymentMethod !== "cvs_cod") {
      this.payments.assertAvailable();
    }
    if (shippingType === "cvs" && !this.ecpayLogisticsService.enabled) {
      throw new ServiceUnavailableException("超商取貨目前暫停服務");
    }

    const db = getDb();

    // 取得下單商品清單（購物車或直接購買）
    const fromCart = !dto.items?.length;
    let lineItems: StockLine[];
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
      lineItems = cart.items.map((item) => ({
        productId: item.productId,
        quantity: item.quantity,
        selectedVariant: item.selectedVariant ?? null,
      }));
    } else {
      throw new BadRequestException("請提供 userId、sessionId 或 items");
    }
    if (lineItems.some((i) => !Number.isInteger(i.quantity) || i.quantity < 1)) {
      throw new BadRequestException("商品數量不正確");
    }

    const isCod = dto.paymentMethod === "cvs_cod";
    const { order, attempt } = await db.transaction(async (tx) => {
      // 鎖定商品後才檢查庫存與取價，並合併相同商品規格，避免拆列繞過或並行超賣
      const locked = await this.inventory.lock(tx, lineItems.map((i) => i.productId));
      const lines = this.inventory.assertAvailable(locked, lineItems);
      const subtotal = lines.reduce((sum, i) => sum + i.quantity * locked.get(i.productId)!.price, 0);
      const merchantTradeNo = generateMerchantTradeNo();

      const [order] = await tx
        .insert(orders)
        .values({
          merchantTradeNo,
          userId: dto.userId || null,
          totalAmount: subtotal + calcShippingFee(subtotal),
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
        return { order, attempt: null };
      }
      return { order, attempt: await this.payments.createAttempt(tx, order, merchantTradeNo) };
    });

    const created = await this.getById(order.id);
    if (attempt) {
      if (fromCart) await this.cartService.clearCart(dto.sessionId || "", dto.userId);
      return { ...created, payment: this.payments.checkoutForm(created, created.items, attempt) };
    }

    try {
      const info = await this.ecpayLogisticsService.createLogisticsOrder(created, created.items, "Y");
      await this.jobs.saveShipment(db, order.id, info);
    } catch (err) {
      if (err instanceof LogisticsRejectedError || err instanceof ServiceUnavailableException) {
        // 確定沒有建單：回補庫存並移除訂單，購物車保留讓使用者重試
        await db.transaction(async (tx) => {
          await this.inventory.restockForOrder(tx, order.id);
          await tx.delete(orders).where(eq(orders.id, order.id));
        });
        throw err;
      }
      // 逾時等結果不明的情況：保留訂單，由背景作業先回查再決定是否建單，避免重複
      await this.jobs.enqueue(db, order.id, "logistics", 60_000);
    }
    if (fromCart) await this.cartService.clearCart(dto.sessionId || "", dto.userId);
    return { ...(await this.getById(order.id)), payment: null };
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

  async getByUserId(userId: string) {
    const db = getDb();
    const rows = await db.query.orders.findMany({
      where: eq(orders.userId, userId),
      with: { items: true },
      orderBy: (order, { desc }) => desc(order.createdAt),
    });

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

      // 貨到付款訂單已扣庫存並建立物流，不可再線上付款
      const canRepay = order.status === "pending" && order.paymentType !== "CVS_COD" && this.payments.available;
      return { ...enhancedOrder, canRepay };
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
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));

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
      await tx.update(orders).set({ status: next, updatedAt: new Date() }).where(eq(orders.id, id));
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

  async repay(orderId: string, userId: string) {
    const order = await getDb().query.orders.findFirst({ where: eq(orders.id, orderId) });
    if (!order || order.userId !== userId) throw new NotFoundException(`找不到訂單：${orderId}`);
    if (order.status !== "pending" || order.paymentType === "CVS_COD") {
      throw new BadRequestException("只有待付款的訂單才能重新付款");
    }
    return { success: true, payment: await this.payments.repay(orderId) };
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
      throw new BadRequestException(`發票作廢失敗：${result.message}`);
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
