import { cartItems, getDb, orders, products } from "@repo/db";
import { eq } from "drizzle-orm";
import { randomUUID } from "crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_CONFIG, type AppConfig, loadConfig } from "../src/config/app-config";
import { EcpayLogisticsService, LogisticsRejectedError } from "../src/ecpay/ecpay-logistics.service";
import { createApp, createProduct, createUser, recipient, store, tokenFor, type TestApp } from "./helpers";

let t: TestApp;
let admin: string;
let config: AppConfig;
beforeAll(async () => {
  t = await createApp();
  admin = await tokenFor(t, await createUser({ role: "admin" }));
  config = t.app.get(APP_CONFIG);
});
afterAll(() => t.close());
const shipped = { logisticsId: "1", logisticsNo: "2", logisticsValidationNo: "3" };
beforeEach(() => void vi.spyOn(t.app.get(EcpayLogisticsService), "createLogisticsOrder").mockResolvedValue(shipped));
afterEach(() => {
  Object.assign(config.orderLimits, { perHour: 1000, openCod: 1000 });
  vi.restoreAllMocks();
});

const login = async () => {
  const u = await createUser();
  return { id: u.id, token: await tokenFor(t, u) };
};
const phone = () => `09${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
const order = (token: string, over: object) => t.call("post", "/orders", { token, body: { ...recipient, recipientPhone: phone(), ...over } });
const cod = { ...store, paymentMethod: "cvs_cod" };
const stock = async (id: string) => (await getDb().query.products.findFirst({ where: eq(products.id, id) }))!.stock;
const fill = async (token: string, productId: string) => {
  const sessionId = randomUUID();
  expect((await t.call("post", "/cart/items", { token, body: { sessionId, productId, quantity: 1 } })).status).toBe(201);
  return sessionId;
};

describe("購物車結帳", () => {
  it.each([["線上付款", {}], ["貨到付款", cod]])("%s：並行送出同一份購物車只成立一筆訂單", async (_, over) => {
    const me = await login();
    const p = await createProduct();
    const sessionId = await fill(me.token, p.id);
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => order(me.token, { sessionId, ...over })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.every((r) => [201, 400, 409].includes(r.status))).toBe(true);
    expect(await getDb().query.orders.findMany({ where: eq(orders.userId, me.id) })).toHaveLength(1);
  });
  it("庫存不足或物流拒絕時保留購物車", async () => {
    const me = await login();
    const p = await createProduct({ stock: 1 });
    const sessionId = await fill(me.token, p.id);
    const inCart = () => getDb().query.cartItems.findMany({ where: eq(cartItems.productId, p.id) });
    vi.spyOn(t.app.get(EcpayLogisticsService), "createLogisticsOrder").mockRejectedValue(new LogisticsRejectedError("x"));
    expect((await order(me.token, { sessionId, ...cod })).status).toBeGreaterThanOrEqual(400);
    expect(await inCart()).toHaveLength(1);
    expect(await stock(p.id)).toBe(1);
    await getDb().update(products).set({ stock: 0 }).where(eq(products.id, p.id));
    expect((await order(me.token, { sessionId })).status).toBe(400);
    expect(await inCart()).toHaveLength(1);
  });
});

describe("下單限制", () => {
  it("並行下單也不能超過貨到付款上限，完成取貨後釋出名額", async () => {
    config.orderLimits.openCod = 2;
    const me = await login();
    const p = await createProduct({ stock: 100 });
    const body = { items: [{ productId: p.id, quantity: 1 }], ...cod };
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => order(me.token, body)));
    const ok = rs.filter((r) => r.status === 201);
    expect(ok).toHaveLength(2);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(3);
    expect(await stock(p.id)).toBe(98);
    // 線上付款不受影響
    expect((await order(me.token, { items: body.items })).status).toBe(201);
    expect((await t.call("patch", `/admin/orders/${ok[0].body.id}/status`, { token: admin, body: { status: "completed" } })).status).toBe(200);
    expect((await order(me.token, body)).status).toBe(201);
  });
  it("不同帳號使用同一收件電話也受限", async () => {
    config.orderLimits.openCod = 1;
    const p = await createProduct({ stock: 100 });
    const body = { items: [{ productId: p.id, quantity: 1 }], ...cod, recipientPhone: phone() };
    const users = await Promise.all([login(), login(), login()]);
    const rs = await Promise.all(users.map((u) => order(u.token, body)));
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });
  it("限制每小時下單次數", async () => {
    config.orderLimits.perHour = 2;
    const me = await login();
    const p = await createProduct({ stock: 100 });
    const items = [{ productId: p.id, quantity: 1 }];
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await order(me.token, { items })).status);
    expect(statuses).toEqual([201, 201, 429]);
  });
  it("上限設定錯誤時拒絕啟動，不會變成沒有限制", () => {
    for (const v of ["0", "-1", "abc", "1e9"]) expect(() => loadConfig({ ...process.env, COD_MAX_OPEN_ORDERS: v })).toThrow("COD_MAX_OPEN_ORDERS");
  });
});

describe("後台修改庫存", () => {
  const patch = (id: string, body: object) => t.call("patch", `/admin/products/${id}`, { token: admin, body });

  it("不能蓋掉編輯期間新訂單扣減的庫存", async () => {
    const p = await createProduct({ stock: 10 });
    const opened = p.updatedAt.toISOString();
    expect((await order((await login()).token, { items: [{ productId: p.id, quantity: 3 }], ...cod })).status).toBe(201);
    expect((await patch(p.id, { stock: 20, expectedUpdatedAt: opened })).status).toBe(409);
    expect(await stock(p.id)).toBe(7);
    // 沒有改庫存時不受影響，也不會動到庫存
    const renamed = await patch(p.id, { name: "新名稱" });
    expect(renamed.body).toMatchObject({ name: "新名稱", stock: 7 });
    expect((await patch(p.id, { stock: 20, expectedUpdatedAt: renamed.body.updatedAt })).body.stock).toBe(20);
  });
  it("修改庫存必須附上版本", async () => {
    const p = await createProduct();
    for (const body of [{ stock: 5 }, { variantStock: {} }, { variants: [] }, { stock: 5, expectedUpdatedAt: "x" }]) expect((await patch(p.id, body)).status).toBe(400);
  });
});
