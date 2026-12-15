import { adminAuditLog, getDb, orders, paymentAttempts, products, users } from "@repo/db";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AuditService } from "../src/auth/audit.service";
import { APP_CONFIG, type AppConfig, loadConfig } from "../src/config/app-config";
import { EcpayLogisticsService } from "../src/ecpay/ecpay-logistics.service";
import { OrderExpiryService } from "../src/orders/order-expiry.service";
import { EcpayProvider } from "../src/payments/ecpay.provider";
import { TradeUnknownError } from "../src/payments/payment.types";
import { createApp, createProduct, createUser, paidCallback, recipient, store, tokenFor, type TestApp } from "./helpers";

let t: TestApp;
let admin: string;
let config: AppConfig;
const RULES = { perHour: 1000, openUnpaid: 3, openCod: 2, codMaxAmount: 3000, codMaxUncollected: 2, stockHoldMinutes: 30 };
beforeAll(async () => {
  t = await createApp();
  config = t.app.get(APP_CONFIG);
  admin = await tokenFor(t, await createUser({ role: "admin" }));
});
afterAll(() => t.close());
beforeEach(() => {
  Object.assign(config.orderLimits, RULES);
  vi.spyOn(t.app.get(EcpayLogisticsService), "createLogisticsOrder").mockResolvedValue({ logisticsId: "1", logisticsNo: "2", logisticsValidationNo: "3" });
});
afterEach(() => void vi.restoreAllMocks());

type State = "paid" | "pending" | "failed" | "not_found";
const queried = (state: State) =>
  vi.spyOn(t.app.get(EcpayProvider), "queryTrade").mockImplementation(async (a) => ({
    merchantId: "2000132", merchantTradeNo: a.merchantTradeNo, amount: state === "paid" ? a.amount! : 0, currency: "TWD", state, simulated: false,
    providerTradeNo: state === "paid" ? `Q${a.merchantTradeNo}`.slice(0, 20) : undefined, code: "x",
  }));
const phone = () => `09${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
const member = async (over: Partial<typeof users.$inferInsert> = {}) => {
  const u = await createUser({ isEmailVerified: true, ...over });
  return { id: u.id, token: await tokenFor(t, u) };
};
const place = (token: string, productId: string, over: object = {}, quantity = 1) =>
  t.call("post", "/orders", { token, body: { ...recipient, recipientPhone: phone(), items: [{ productId, quantity }], ...over } });
const cod = { ...store, paymentMethod: "cvs_cod" };
const get = async (id: string) => (await getDb().query.orders.findFirst({ where: eq(orders.id, id) }))!;
const stock = async (id: string) => (await getDb().query.products.findFirst({ where: eq(products.id, id) }))!.stock;
const expire = (id: string, minutes = 10) => getDb().update(orders).set({ stockHoldExpiresAt: new Date(Date.now() - minutes * 60_000) }).where(eq(orders.id, id));
const run = () => t.app.get(OrderExpiryService).run();
const notify = (payload: object) => t.call("post", "/ecpay/callback", { body: payload });

describe("線上付款保留庫存", () => {
  it("下單即保留，付款後不重複扣", async () => {
    const p = await createProduct({ stock: 1 });
    const [a, b] = [await member(), await member()];
    const o = (await place(a.token, p.id).expect(201)).body;
    expect(await stock(p.id)).toBe(0);
    expect((await get(o.id)).stockHoldExpiresAt!.getTime() - Date.now()).toBeGreaterThan(29 * 60_000);
    await place(b.token, p.id).expect(400);
    await notify(paidCallback(o.merchantTradeNo, o.totalAmount)).expect("1|OK");
    expect(await get(o.id)).toMatchObject({ status: "paid", reviewReason: null });
    expect(await stock(p.id)).toBe(0);
  });

  it.each<State>(["not_found", "pending", "failed"])("逾期且供應商確認未付款（%s）：取消並只回補一次", async (state) => {
    const p = await createProduct({ stock: 5 });
    const o = (await place((await member()).token, p.id, {}, 2).expect(201)).body;
    queried(state);
    await run();
    expect((await get(o.id)).status).toBe("pending"); // 未到期不處理
    await expire(o.id);
    await Promise.all([run(), run()]);
    await run();
    expect(await get(o.id)).toMatchObject({ status: "cancelled", cancelReason: "payment_expired" });
    expect(await stock(p.id)).toBe(5);
  });

  it("逾期但其實已付款：入帳而不取消", async () => {
    const p = await createProduct({ stock: 5 });
    const o = (await place((await member()).token, p.id).expect(201)).body;
    queried("paid");
    await expire(o.id);
    await run();
    expect((await get(o.id)).status).toBe("paid");
    expect(await stock(p.id)).toBe(4);
  });

  it("查詢結果不明：不釋出庫存，逾 24 小時轉人工", async () => {
    const p = await createProduct({ stock: 5 });
    const o = (await place((await member()).token, p.id).expect(201)).body;
    const spy = vi.spyOn(t.app.get(EcpayProvider), "queryTrade").mockRejectedValue(new TradeUnknownError("timeout"));
    await expire(o.id);
    await run();
    await run();
    expect(spy.mock.calls.filter(([a]) => a.orderId === o.id)).toHaveLength(1); // 10 分鐘內不重複查詢
    expect(await get(o.id)).toMatchObject({ status: "pending", reviewReason: null });
    expect(await stock(p.id)).toBe(4);
    await expire(o.id, 25 * 60);
    await getDb().update(paymentAttempts).set({ lastCheckedAt: null }).where(eq(paymentAttempts.orderId, o.id));
    await run();
    expect(await get(o.id)).toMatchObject({ status: "pending", reviewReason: "payment_unknown" });
    expect(await stock(p.id)).toBe(4);
  });

  it("供應商通知結果待確認時，不會因查詢顯示未付款就取消", async () => {
    const p = await createProduct();
    const o = (await place((await member()).token, p.id).expect(201)).body;
    await notify(paidCallback(o.merchantTradeNo, o.totalAmount, { RtnCode: "10300066" }));
    queried("pending");
    await expire(o.id);
    await run();
    expect((await get(o.id)).status).toBe("pending");
  });

  it("查詢期間收到付款通知：以付款為準", async () => {
    const p = await createProduct({ stock: 5 });
    const o = (await place((await member()).token, p.id).expect(201)).body;
    await expire(o.id);
    const provider = t.app.get(EcpayProvider);
    vi.spyOn(provider, "queryTrade").mockImplementation(async (a) => {
      await notify(paidCallback(a.merchantTradeNo, a.amount!)).expect("1|OK");
      return { merchantId: "2000132", merchantTradeNo: a.merchantTradeNo, amount: 0, currency: "TWD", state: "pending", simulated: false, code: "0" };
    });
    await run();
    expect((await get(o.id)).status).toBe("paid");
    expect(await stock(p.id)).toBe(4);
  });

  it("取消後才付款：保留款項並轉人工退款，不重新扣庫存", async () => {
    const p = await createProduct({ stock: 5 });
    const o = (await place((await member()).token, p.id).expect(201)).body;
    queried("not_found");
    await expire(o.id);
    await run();
    await notify(paidCallback(o.merchantTradeNo, o.totalAmount)).expect("1|OK");
    expect(await get(o.id)).toMatchObject({ status: "cancelled", reviewReason: "paid_after_cancel" });
    expect(await stock(p.id)).toBe(5);
  });

  it("重新付款可延長期限但次數有限；逾期後不可再付", async () => {
    const me = await member();
    const o = (await place(me.token, (await createProduct()).id).expect(201)).body;
    queried("not_found");
    const soon = () => getDb().update(orders).set({ stockHoldExpiresAt: new Date(Date.now() + 60_000) }).where(eq(orders.id, o.id));
    const left = async () => (await get(o.id)).stockHoldExpiresAt!.getTime() - Date.now();
    for (let i = 0; i < 2; i++) {
      await soon();
      await t.call("post", `/orders/${o.id}/repay`, { token: me.token }).expect(201);
      expect(await left()).toBeGreaterThan(29 * 60_000);
    }
    await soon();
    await t.call("post", `/orders/${o.id}/repay`, { token: me.token }).expect(201);
    expect(await left()).toBeLessThan(61_000);
    await expire(o.id, 1);
    await t.call("post", `/orders/${o.id}/repay`, { token: me.token }).expect(409);
  });

  it("同一會員同時保留的未付款訂單有上限，並行也無法超過", async () => {
    const me = await member();
    const p = await createProduct({ stock: 50 });
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => place(me.token, p.id)));
    expect(rs.map((r) => r.status).sort()).toEqual([201, 201, 201, 409, 409]);
    expect(await stock(p.id)).toBe(47);
  });

  it("沒有保留期限的既有訂單不會被自動取消", async () => {
    config.orderLimits.stockHoldMinutes = 0;
    const o = (await place((await member()).token, (await createProduct()).id).expect(201)).body;
    const spy = queried("not_found");
    await run();
    expect(spy.mock.calls.filter(([a]) => a.orderId === o.id)).toHaveLength(0);
    expect((await get(o.id)).status).toBe("pending");
  });
});

describe("貨到付款", () => {
  it("單筆上限含運費，超過時不留下任何資料", async () => {
    const me = await member();
    const p = await createProduct({ price: 3000, stock: 5 });
    await place(me.token, p.id, cod).expect(201);
    await getDb().update(products).set({ price: 3001 }).where(eq(products.id, p.id));
    const r = await place(me.token, p.id, cod).expect(400);
    expect(r.body.message).toContain("3,000");
    expect(await stock(p.id)).toBe(4);
    expect((await t.call("get", "/payments/options").expect(200)).body.codMaxAmount).toBe(3000);
  });

  it("最多 2 筆未完成", async () => {
    const me = await member();
    const p = await createProduct();
    const rs = await Promise.all([1, 2, 3].map(() => place(me.token, p.id, cod)));
    expect(rs.map((r) => r.status).sort()).toEqual([201, 201, 409]);
  });

  it("未驗證 Email 不可使用，線上付款不受影響", async () => {
    const me = await member({ isEmailVerified: false });
    const p = await createProduct();
    await place(me.token, p.id, cod).expect(403);
    await place(me.token, p.id).expect(201);
  });

  it("累計 2 次未取貨即暫停，換帳號用同一電話也一樣；人工解除後恢復", async () => {
    const me = await member();
    const p = await createProduct({ stock: 20 });
    const same = { ...cod, recipientPhone: phone() };
    for (let i = 0; i < 2; i++) {
      const o = (await place(me.token, p.id, same).expect(201)).body;
      await t.call("post", `/admin/orders/${o.id}/uncollected`, { token: admin }).expect(409); // 尚未出貨
      await t.call("patch", `/admin/orders/${o.id}/status`, { token: admin, body: { status: "shipped" } }).expect(200);
      await t.call("post", `/admin/orders/${o.id}/uncollected`, { token: admin }).expect(201);
      await t.call("post", `/admin/orders/${o.id}/uncollected`, { token: admin }).expect(409); // 不重複計次
      expect(await get(o.id)).toMatchObject({ status: "cancelled", cancelReason: "uncollected" });
    }
    expect(await stock(p.id)).toBe(18); // 驗貨後才由管理員調整
    await place(me.token, p.id, cod).expect(403);
    await place((await member()).token, p.id, same).expect(403);
    await place(me.token, p.id).expect(201);
    await t.call("post", `/admin/users/${me.id}/cod-reset`, { token: admin }).expect(201);
    await place(me.token, p.id, same).expect(201);
    const log = await getDb().query.adminAuditLog.findMany({ where: eq(adminAuditLog.targetId, me.id) });
    expect(log.map((l) => l.action)).toContain("POST /users/:id/cod-reset");
  });
});

describe("設定與保存期限", () => {
  const base = { NODE_ENV: "development", DATABASE_URL: "postgresql://x@localhost/x", JWT_SECRET: "test-only-0123456789-abcdefghijklmnopqrstuv" };
  it("預設值符合規格，錯誤設定拒絕啟動", () => {
    const c = loadConfig(base);
    expect(c.orderLimits).toEqual({ ...RULES, perHour: 20 });
    expect(c.retention).toEqual({ auditLogDays: 180, orderPiiDays: 180 });
    expect(loadConfig({ ...base, STOCK_HOLD_MINUTES: "0" }).orderLimits.stockHoldMinutes).toBe(0);
    for (const [k, v] of [["AUDIT_LOG_RETENTION_DAYS", "1"], ["COD_MAX_AMOUNT", "0"], ["STOCK_HOLD_MINUTES", "-1"], ["COD_MAX_UNCOLLECTED", "x"]]) {
      expect(() => loadConfig({ ...base, [k]: v }), k).toThrow(new RegExp(k));
    }
  });
  it("只清除逾期的操作紀錄", async () => {
    const [old, recent] = await getDb()
      .insert(adminAuditLog)
      .values([181, 179].map((d) => ({ action: "test", result: "success" as const, createdAt: new Date(Date.now() - d * 86400_000) })))
      .returning();
    await t.app.get(AuditService).purge();
    const ids = (await getDb().query.adminAuditLog.findMany({ where: eq(adminAuditLog.action, "test") })).map((r) => r.id);
    expect(ids).toContain(recent.id);
    expect(ids).not.toContain(old.id);
  });
});
