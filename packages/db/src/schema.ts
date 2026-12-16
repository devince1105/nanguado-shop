import {
  pgTable,
  varchar,
  text,
  integer,
  boolean,
  timestamp,
  jsonb,
  bigint,
  unique,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { randomUUID } from "crypto";

/** 商品規格，例如 { name: "尺寸", options: ["S", "M", "L", "XL"] } */
export type ProductVariant = {
  name: string;
  options: string[];
};

/** 購物車 / 訂單項目選中的規格，例如 { "尺寸": "M" } */
export type SelectedVariant = Record<string, string>;

// ---------- 分類 ----------
export const categories = pgTable("categories", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  name: varchar("name", { length: 120 }).notNull(),
  slug: varchar("slug", { length: 120 }).notNull().unique(),
  description: text("description"),
  imageUrl: text("image_url"),
  icon: varchar("icon", { length: 60 }),
  bgColor: varchar("bg_color", { length: 60 }),
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ---------- 商品 ----------
export const products = pgTable("products", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  name: varchar("name", { length: 200 }).notNull(),
  slug: varchar("slug", { length: 200 }).notNull().unique(),
  description: text("description"),
  /** 售價，單位：新台幣（元） */
  price: integer("price").notNull(),
  /** 原價 / 劃線價，null 表示無折扣 */
  compareAtPrice: integer("compare_at_price"),
  categoryId: varchar("category_id", { length: 36 }).references(
    () => categories.id,
  ),
  /** 圖片 URL 陣列 */
  images: jsonb("images").$type<string[]>().notNull().default([]),
  /** 規格，例如 [{ name: "尺寸", options: ["S","M","L"] }] */
  variants: jsonb("variants").$type<ProductVariant[]>().notNull().default([]),
  variantStock: jsonb("variant_stock").$type<Record<string, number>>().notNull().default({}),
  stock: integer("stock").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ---------- 使用者 ----------
export const users = pgTable("users", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  email: varchar("email", { length: 255 }).notNull().unique(),
  passwordHash: varchar("password_hash", { length: 255 }).notNull(),
  /** customer / admin */
  role: varchar("role", { length: 20 }).notNull().default("customer"),
  name: varchar("name", { length: 120 }),
  phone: varchar("phone", { length: 30 }),
  address: text("address"),
  isEmailVerified: boolean("is_email_verified").notNull().default(false),
  /** 停用時間；非 null 即不可登入，既有 Session 一併失效 */
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  /** 人工解除貨到付款限制的時間；此前的未取貨不再計入 */
  codResetAt: timestamp("cod_reset_at", { withTimezone: true }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ---------- 購物車 ----------
export const carts = pgTable("carts", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  userId: varchar("user_id", { length: 36 }).references(() => users.id),
  /** 未登入訪客的識別碼（由前端 localStorage 產生） */
  sessionId: varchar("session_id", { length: 64 }).notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const cartItems = pgTable("cart_items", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  cartId: varchar("cart_id", { length: 36 })
    .notNull()
    .references(() => carts.id, { onDelete: "cascade" }),
  productId: varchar("product_id", { length: 36 })
    .notNull()
    .references(() => products.id),
  quantity: integer("quantity").notNull().default(1),
  /** 選中的規格，例如 { "尺寸": "M" } */
  selectedVariant: jsonb("selected_variant").$type<SelectedVariant>(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ---------- 訂單 ----------
export const orders = pgTable("orders", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  userId: varchar("user_id", { length: 36 }).references(() => users.id),
  /** 綠界訂單編號（唯一，最長 20 字元） */
  merchantTradeNo: varchar("merchant_trade_no", { length: 20 })
    .notNull()
    .unique(),
  /** 訂單總金額，單位：新台幣（元） */
  totalAmount: integer("total_amount").notNull(),
  /** pending / paid / shipped / completed / cancelled */
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  recipientName: varchar("recipient_name", { length: 120 }).notNull(),
  recipientPhone: varchar("recipient_phone", { length: 30 }).notNull(),
  recipientEmail: varchar("recipient_email", { length: 255 }).notNull(),
  recipientAddress: text("recipient_address").notNull(),
  shippingType: varchar("shipping_type", { length: 20 }).notNull().default("home"),
  cvsStoreId: varchar("cvs_store_id", { length: 20 }),
  cvsStoreName: varchar("cvs_store_name", { length: 100 }),
  cvsStoreAddress: text("cvs_store_address"),
  cvsSubType: varchar("cvs_sub_type", { length: 20 }),
  isPaid: boolean("is_paid").notNull().default(false),
  invoiceType: varchar("invoice_type", { length: 20 }).notNull().default("individual"),
  carrierType: varchar("carrier_type", { length: 20 }),
  carrierNum: varchar("carrier_num", { length: 50 }),
  companyTaxId: varchar("company_tax_id", { length: 8 }),
  companyTitle: varchar("company_title", { length: 100 }),
  donationCode: varchar("donation_code", { length: 10 }),
  invoiceNo: varchar("invoice_no", { length: 20 }),
  invoiceDate: varchar("invoice_date", { length: 30 }),
  invoiceStatus: varchar("invoice_status", { length: 20 }).notNull().default("unissued"),
  invoiceRtnCode: integer("invoice_rtn_code"),
  /** 綠界回傳的付款方式，例如 Credit_CreditCard */
  paymentType: varchar("payment_type", { length: 50 }),
  logisticsId: varchar("logistics_id", { length: 50 }),
  logisticsNo: varchar("logistics_no", { length: 50 }),
  /** 7-ELEVEN 出貨必須掃描的驗證碼（CVSValidationNo） */
  logisticsValidationNo: varchar("logistics_validation_no", { length: 50 }),
  logisticsStatus: varchar("logistics_status", { length: 50 }),
  paidAt: timestamp("paid_at"),
  /** 需要人工處理的原因；null 表示正常 */
  reviewReason: varchar("review_reason", { length: 40 }),
  reviewAt: timestamp("review_at", { withTimezone: true }),
  /** 未付款訂單的庫存保留期限；null 表示未保留，也不會自動取消 */
  stockHoldExpiresAt: timestamp("stock_hold_expires_at", { withTimezone: true }),
  /** payment_expired / uncollected；人工取消為 null */
  cancelReason: varchar("cancel_reason", { length: 40 }),
  uncollectedAt: timestamp("uncollected_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/** 客人繳費所需的資訊（ATM / 超商） */
export type PaymentInstructions = { bankCode?: string; account?: string; code?: string; barcodes?: string[]; expiresAt: string };
export type SettlementStage = "none" | "requested" | "processing" | "done";
/** 供應商回報的請款 / 退款 / 撥款狀態；收到付款不代表已撥款 */
export type PaymentSettlement = {
  /** 已取消授權，未向客人收款 */
  voided: boolean;
  capture: SettlementStage | null;
  capturedAmount: number | null;
  refund: SettlementStage | null;
  /** 尚可退款的餘額 */
  refundable: number | null;
  /** 預計撥款日 YYYY-MM-DD */
  fundDate: string | null;
  checkedAt: string;
};

// ---------- 付款嘗試（記錄每次重新產生的綠界 MerchantTradeNo，避免覆寫導致無法對帳） ----------
export const paymentAttempts = pgTable("payment_attempts", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  orderId: varchar("order_id", { length: 36 })
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  /** 該次付款嘗試使用的綠界 MerchantTradeNo */
  merchantTradeNo: varchar("merchant_trade_no", { length: 20 })
    .notNull()
    .unique(),
  /** 實際使用的供應商：ecpay / newebpay / cod；後續查詢、退款、通知都以此為準 */
  provider: varchar("provider", { length: 20 }).notNull().default("ecpay"),
  /** production / sandbox；舊資料為 null */
  mode: varchar("mode", { length: 12 }),
  merchantId: varchar("merchant_id", { length: 20 }),
  amount: integer("amount"),
  currency: varchar("currency", { length: 3 }).notNull().default("TWD"),
  status: varchar("status", { length: 20 })
    .$type<"created" | "failed" | "expired" | "paid" | "exception">()
    .notNull()
    .default("created"),
  providerTradeNo: varchar("provider_trade_no", { length: 64 }),
  paymentType: varchar("payment_type", { length: 50 }),
  paidAt: timestamp("paid_at", { withTimezone: true }),
  /** 客人選擇的付款方式；舊資料為 null */
  method: varchar("method", { length: 20 }),
  instructions: jsonb("instructions").$type<PaymentInstructions>(),
  /** 繳費期限；取得帳號後才有值 */
  payableUntil: timestamp("payable_until", { withTimezone: true }),
  settlement: jsonb("settlement").$type<PaymentSettlement>(),
  refundedAmount: integer("refunded_amount").notNull().default(0),
  checkCount: integer("check_count").notNull().default(0),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ---------- 付款事件（稽核用，不含個資）----------
export const paymentEvents = pgTable("payment_events", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  provider: varchar("provider", { length: 20 }).notNull(),
  attemptId: varchar("attempt_id", { length: 36 }).references(() => paymentAttempts.id, { onDelete: "set null" }),
  source: varchar("source", { length: 20 }).notNull(),
  outcome: varchar("outcome", { length: 40 }).notNull(),
  summary: jsonb("summary").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------- 退款 ----------
export type RefundStatus = "processing" | "submitted" | "succeeded" | "failed" | "unknown" | "manual_required";
export const refunds = pgTable("refunds", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  orderId: varchar("order_id", { length: 36 })
    .notNull()
    .references(() => orders.id),
  attemptId: varchar("attempt_id", { length: 36 })
    .notNull()
    .references(() => paymentAttempts.id),
  provider: varchar("provider", { length: 20 }).notNull(),
  amount: integer("amount").notNull(),
  status: varchar("status", { length: 20 }).$type<RefundStatus>().notNull(),
  reason: varchar("reason", { length: 200 }),
  idempotencyKey: varchar("idempotency_key", { length: 64 }).notNull().unique(),
  providerRef: varchar("provider_ref", { length: 64 }),
  /** 供應商結果的說明，供管理員判斷下一步 */
  note: varchar("note", { length: 200 }),
  requestedBy: varchar("requested_by", { length: 36 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------- 付款後的外部作業（可安全重試）----------
export type OrderJobType = "invoice" | "logistics" | "paid_email";
export const orderJobs = pgTable(
  "order_jobs",
  {
    id: varchar("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    orderId: varchar("order_id", { length: 36 })
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    type: varchar("type", { length: 20 }).$type<OrderJobType>().notNull(),
    status: varchar("status", { length: 20 })
      .$type<"pending" | "running" | "done" | "failed">()
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lastError: varchar("last_error", { length: 300 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("order_jobs_order_id_type_key").on(t.orderId, t.type)],
);

export const orderItems = pgTable("order_items", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  orderId: varchar("order_id", { length: 36 })
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  productId: varchar("product_id", { length: 36 })
    .notNull()
    .references(() => products.id),
  /** 下單當下的商品快照 */
  productName: varchar("product_name", { length: 200 }).notNull(),
  productImage: text("product_image"),
  unitPrice: integer("unit_price").notNull(),
  quantity: integer("quantity").notNull(),
  /** 實際已扣減的庫存數量（回補以此為準） */
  stockDeducted: integer("stock_deducted").notNull().default(0),
  selectedVariant: jsonb("selected_variant").$type<SelectedVariant>(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ---------- 商品評價 ----------
export const reviews = pgTable("reviews", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  productId: varchar("product_id", { length: 36 })
    .notNull()
    .references(() => products.id, { onDelete: "cascade" }),
  userId: varchar("user_id", { length: 36 })
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** 佐證此評價來自實際購買的已付款訂單 */
  orderId: varchar("order_id", { length: 36 })
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  /** 星等 1–5 */
  rating: integer("rating").notNull(),
  content: text("content").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ---------- Relations ----------
export const categoriesRelations = relations(categories, ({ many }) => ({
  products: many(products),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  category: one(categories, {
    fields: [products.categoryId],
    references: [categories.id],
  }),
  reviews: many(reviews),
}));

export const reviewsRelations = relations(reviews, ({ one }) => ({
  product: one(products, {
    fields: [reviews.productId],
    references: [products.id],
  }),
  user: one(users, { fields: [reviews.userId], references: [users.id] }),
  order: one(orders, { fields: [reviews.orderId], references: [orders.id] }),
}));

export const cartsRelations = relations(carts, ({ many, one }) => ({
  items: many(cartItems),
  user: one(users, { fields: [carts.userId], references: [users.id] }),
}));

export const cartItemsRelations = relations(cartItems, ({ one }) => ({
  cart: one(carts, { fields: [cartItems.cartId], references: [carts.id] }),
  product: one(products, {
    fields: [cartItems.productId],
    references: [products.id],
  }),
}));

export const ordersRelations = relations(orders, ({ many, one }) => ({
  items: many(orderItems),
  user: one(users, { fields: [orders.userId], references: [users.id] }),
  paymentAttempts: many(paymentAttempts),
}));

export const paymentAttemptsRelations = relations(paymentAttempts, ({ one }) => ({
  order: one(orders, {
    fields: [paymentAttempts.orderId],
    references: [orders.id],
  }),
}));

export const orderItemsRelations = relations(orderItems, ({ one }) => ({
  order: one(orders, {
    fields: [orderItems.orderId],
    references: [orders.id],
  }),
  product: one(products, {
    fields: [orderItems.productId],
    references: [products.id],
  }),
}));

// ---------- 媒體庫（Cloudflare R2 物件）----------
export const media = pgTable("media", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  /** R2 物件 key，例如 media/uuid.jpg（唯一） */
  key: varchar("key", { length: 512 }).notNull().unique(),
  /** 公開存取 URL */
  url: text("url").notNull(),
  /** 上傳時的原始檔名 */
  filename: varchar("filename", { length: 512 }).notNull(),
  mimeType: varchar("mime_type", { length: 100 }).notNull(),
  /** 檔案大小（bytes） */
  size: integer("size").notNull().default(0),
  /** key 的前綴分類，例如 media / products */
  prefix: varchar("prefix", { length: 64 }).notNull().default("media"),
  /** 資料夾 / 單一主分類（可自訂，null = 未分類） */
  folder: varchar("folder", { length: 120 }),
  /** 標籤（多個，可交叉篩選） */
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  /** 替代文字（無障礙 / SEO） */
  alt: text("alt"),
  /** 圖片說明 */
  caption: text("caption"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ---------- 內容頁面（關於我們 / 服務條款 / 聯絡我們 / 退換貨政策）----------
export const pages = pgTable("pages", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  /** 頁面代稱：about / terms / contact / returns */
  slug: varchar("slug", { length: 64 }).notNull().unique(),
  title: varchar("title", { length: 200 }).notNull(),
  /** Markdown 內容 */
  content: text("content").notNull().default(""),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ---------- 首頁輪播橫幅（Carousel / 活動主題）----------
export const banners = pgTable("banners", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  /** 背景圖 URL（可由媒體庫上傳） */
  imageUrl: text("image_url").notNull(),
  /** 主標題 */
  title: varchar("title", { length: 200 }).notNull().default(""),
  /** 副標題 / 描述 */
  subtitle: text("subtitle"),
  /** 按鈕連結（活動頁 / 商品）與文字 */
  linkUrl: varchar("link_url", { length: 500 }),
  linkLabel: varchar("link_label", { length: 100 }),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ---------- 網站設定（白牌：店名 / 標語 / Emoji 等鍵值）----------
export const settings = pgTable("settings", {
  key: varchar("key", { length: 64 }).primaryKey(),
  value: text("value").notNull().default(""),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ---------- 登入 Session（可撤銷）----------
export const sessions = pgTable("sessions", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  userId: varchar("user_id", { length: 36 })
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokedReason: varchar("revoked_reason", { length: 40 }),
  userAgent: varchar("user_agent", { length: 255 }),
  /** 最近一次通過兩步驟驗證的時間；管理員沒有此值即不可使用後台 */
  mfaAt: timestamp("mfa_at", { withTimezone: true }),
});

// ---------- 管理員安全 ----------
export const adminMfa = pgTable("admin_mfa", {
  userId: varchar("user_id", { length: 36 }).primaryKey().references(() => users.id, { onDelete: "cascade" }),
  secret: text("secret"),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  pendingSecret: text("pending_secret"),
  lastStep: bigint("last_step", { mode: "number" }).notNull().default(0),
  recoveryHashes: text("recovery_hashes").array().notNull().default([]),
});

export const adminAuditLog = pgTable("admin_audit_log", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  actorId: varchar("actor_id", { length: 36 }),
  action: varchar("action", { length: 120 }).notNull(),
  targetId: varchar("target_id", { length: 64 }),
  result: varchar("result", { length: 20 }).$type<"started" | "success" | "failed">().notNull(),
  changes: jsonb("changes").$type<Record<string, unknown>>(),
  ip: varchar("ip", { length: 64 }),
  requestId: varchar("request_id", { length: 36 }),
});

// ---------- 一次性驗證碼（只存 HMAC，不存明文）----------
export const authCodes = pgTable(
  "auth_codes",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    email: varchar("email", { length: 255 }).notNull(),
    purpose: varchar("purpose", { length: 20 }).$type<"register" | "reset" | "mfa">().notNull(),
    codeHash: varchar("code_hash", { length: 64 }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("auth_codes_email_purpose_key").on(t.email, t.purpose)],
);

// ---------- 頻率限制（key 為 HMAC，不含個資）----------
export const rateLimits = pgTable("rate_limits", {
  key: varchar("key", { length: 64 }).primaryKey(),
  count: integer("count").notNull(),
  resetAt: timestamp("reset_at", { withTimezone: true }).notNull(),
});

// ---------- 驗證碼（舊版，已停用，僅供回滾）----------
export const verificationCodes = pgTable("verification_codes", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  email: varchar("email", { length: 255 }).notNull(),
  code: varchar("code", { length: 6 }).notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ---------- 型別匯出 ----------
export type Category = typeof categories.$inferSelect;
export type NewCategory = typeof categories.$inferInsert;
export type Product = typeof products.$inferSelect;
export type NewProduct = typeof products.$inferInsert;
export type User = typeof users.$inferSelect;
export type Cart = typeof carts.$inferSelect;
export type CartItem = typeof cartItems.$inferSelect;
export type Order = typeof orders.$inferSelect;
export type NewOrder = typeof orders.$inferInsert;
export type OrderItem = typeof orderItems.$inferSelect;
export type VerificationCode = typeof verificationCodes.$inferSelect;
export type Review = typeof reviews.$inferSelect;
export type NewReview = typeof reviews.$inferInsert;
export type Media = typeof media.$inferSelect;
export type NewMedia = typeof media.$inferInsert;
export type Page = typeof pages.$inferSelect;
export type NewPage = typeof pages.$inferInsert;
export type Setting = typeof settings.$inferSelect;
export type NewSetting = typeof settings.$inferInsert;
export type Banner = typeof banners.$inferSelect;
export type NewBanner = typeof banners.$inferInsert;
export type PaymentAttempt = typeof paymentAttempts.$inferSelect;
export type NewPaymentAttempt = typeof paymentAttempts.$inferInsert;
export type Refund = typeof refunds.$inferSelect;
export type OrderJob = typeof orderJobs.$inferSelect;
