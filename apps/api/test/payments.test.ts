import { getDb, orderJobs, orders, paymentAttempts, paymentEvents, products, refunds, type Order } from "@repo/db";
import { eq } from "drizzle-orm";
import { randomUUID } from "crypto";
import { runInNewContext } from "vm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_CONFIG, type AppConfig } from "../src/config/app-config";
import { EcpayInvoiceService } from "../src/ecpay/ecpay-invoice.service";
import { EcpayLogisticsService, LogisticsRejectedError } from "../src/ecpay/ecpay-logistics.service";
import { EcpayProvider } from "../src/payments/ecpay.provider";
import { buildQuery, checkCode, decryptTradeInfo, encryptTradeInfo, tradeSha } from "../src/payments/newebpay-crypto";
import { OrderJobsService } from "../src/payments/order-jobs.service";
import { PaymentTransactionService } from "../src/payments/payment-transaction.service";
import { TradeUnknownError } from "../src/payments/payment.types";
import { createApp, createProduct, createUser, paidCallback, recipient, signEcpay, store, tokenFor, type TestApp } from "./helpers";

let t: TestApp;
let token: string;
let admin: string;
let config: AppConfig;
beforeAll(async () => {
  t = await createApp();
  token = await tokenFor(t, await createUser());
  admin = await tokenFor(t, await createUser({ role: "admin" }));
  config = t.app.get(APP_CONFIG);
});
afterAll(() => t.close());
beforeEach(() => void vi.restoreAllMocks());

const notify = (payload: object, path = "/ecpay/callback") =>
  request(t.server).post(`/api/v1${path}`).type("form").send(payload);
const place = async (items: object[], over: object = {}) => {
  const res = await t.call("post", "/orders", { token, body: { ...recipient, items, ...over } });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as Order & { payment: { provider: string; params: Record<string, string> } };
};
const order = (id: string) => getDb().query.orders.findFirst({ where: eq(orders.id, id) }).then((o) => o!);
const stock = (id: string) => getDb().query.products.findFirst({ where: eq(products.id, id) }).then((p) => p!.stock);
const attempts = (id: string) => getDb().query.paymentAttempts.findMany({ where: eq(paymentAttempts.orderId, id) });
const jobs = (id: string) => getDb().query.orderJobs.findMany({ where: eq(orderJobs.orderId, id) });

describe("綠界付款通知", () => {
  it("成功：轉為已付款、扣庫存、排入通知信，並記錄供應商", async () => {
    const p = await createProduct();
    const o = await place([{ productId: p.id, quantity: 2 }]);
    const res = await notify(paidCallback(o.merchantTradeNo, 2000)).expect(200);
    expect(res.text).toBe("1|OK");
    const after = await order(o.id);
    expect(after).toMatchObject({ status: "paid", isPaid: true, reviewReason: null });
    expect(after.paidAt!.toISOString()).toBe("2026-12-15T02:00:00.000Z");
    expect(await stock(p.id)).toBe(8);
    expect((await attempts(o.id))[0]).toMatchObject({ provider: "ecpay", mode: "sandbox", merchantId: "2000132", amount: 2000, status: "paid" });
    expect((await jobs(o.id)).map((j) => j.type)).toEqual(["paid_email"]);
  });
  it("並行重送 10 次只處理一次", async () => {
    const p = await createProduct();
    const o = await place([{ productId: p.id, quantity: 1 }]);
    const payload = paidCallback(o.merchantTradeNo, 1000);
    const rs = await Promise.all(Array.from({ length: 10 }, () => notify(payload)));
    expect(rs.every((r) => r.text === "1|OK")).toBe(true);
    expect(await stock(p.id)).toBe(9);
    expect(await jobs(o.id)).toHaveLength(1);
  });
  it("拒絕偽造、竄改、陣列參數與其他商店的通知", async () => {
    const p = await createProduct();
    const o = await place([{ productId: p.id, quantity: 1 }]);
    const good = paidCallback(o.merchantTradeNo, 1000);
    await notify({ ...good, TradeAmt: "1" }).expect("0|Rejected");
    await notify({ ...good, CheckMacValue: "A".repeat(64) }).expect("0|Rejected");
    await notify({ ...good, CheckMacValue: undefined }).expect("0|Rejected");
    await request(t.server).post("/api/v1/ecpay/callback").type("form").send(`${new URLSearchParams(good)}&RtnCode=1`).expect("0|Rejected");
    await notify(paidCallback(o.merchantTradeNo, 1000, { MerchantID: "9999999" })).expect("0|Rejected");
    expect(await order(o.id)).toMatchObject({ status: "pending", isPaid: false });
    expect(await stock(p.id)).toBe(10);
  });
  it("金額不符：不轉為已付款，列入人工處理", async () => {
    const p = await createProduct();
    const o = await place([{ productId: p.id, quantity: 1 }]);
    await notify(paidCallback(o.merchantTradeNo, 1)).expect("1|OK");
    expect(await order(o.id)).toMatchObject({ status: "pending", isPaid: false, reviewReason: "amount_mismatch" });
    expect(await stock(p.id)).toBe(10);
  });
  it("失敗與待確認的結果不會出貨；同一交易之後成功仍可入帳", async () => {
    const p = await createProduct();
    const o = await place([{ productId: p.id, quantity: 1 }]);
    await notify(paidCallback(o.merchantTradeNo, 1000, { RtnCode: "10300066" })).expect("1|OK");
    await notify(paidCallback(o.merchantTradeNo, 1000, { RtnCode: "10100058" })).expect("1|OK");
    expect((await order(o.id)).status).toBe("pending");
    await notify(paidCallback(o.merchantTradeNo, 1000)).expect("1|OK");
    expect((await order(o.id)).status).toBe("paid");
  });
  it("正式環境拒絕模擬付款，也不接受沙箱交易", async () => {
    const p = await createProduct();
    const o = await place([{ productId: p.id, quantity: 1 }]);
    const cfg = config.ecpay.payment as { mode: string };
    cfg.mode = "production";
    try {
      // 沙箱時期建立的交易
      await notify(paidCallback(o.merchantTradeNo, 1000)).expect("0|Rejected");
      await getDb().update(paymentAttempts).set({ mode: "production" }).where(eq(paymentAttempts.orderId, o.id));
      await notify(paidCallback(o.merchantTradeNo, 1000, { SimulatePaid: "1" })).expect("1|OK");
      expect((await order(o.id)).status).toBe("pending");
      await notify(paidCallback(o.merchantTradeNo, 1000)).expect("1|OK");
      expect((await order(o.id)).status).toBe("paid");
    } finally {
      cfg.mode = "sandbox";
    }
  });
  it("同一筆綠界交易編號不可用於兩張訂單", async () => {
    const p = await createProduct();
    const [a, b] = [await place([{ productId: p.id, quantity: 1 }]), await place([{ productId: p.id, quantity: 1 }])];
    await notify(paidCallback(a.merchantTradeNo, 1000, { TradeNo: "SAME-TRADE-NO" }));
    await notify(paidCallback(b.merchantTradeNo, 1000, { TradeNo: "SAME-TRADE-NO" }));
    expect((await order(b.id)).status).toBe("pending");
    expect(await stock(p.id)).toBe(9);
  });
  it("付款時庫存已不足：保留付款、標記人工處理、不建立物流", async () => {
    const p = await createProduct({ stock: 1 });
    const [a, b] = [await place([{ productId: p.id, quantity: 1 }], store), await place([{ productId: p.id, quantity: 1 }], store)];
    await Promise.all([notify(paidCallback(a.merchantTradeNo, 1000)), notify(paidCallback(b.merchantTradeNo, 1000))]);
    const result = [await order(a.id), await order(b.id)];
    expect(result.every((o) => o.isPaid)).toBe(true);
    expect(result.filter((o) => o.reviewReason === "oversold")).toHaveLength(1);
    expect(await stock(p.id)).toBe(0);
    const lost = result.find((o) => o.reviewReason)!;
    expect((await jobs(lost.id)).some((j) => j.type === "logistics")).toBe(false);
    // 取消時只回補實際扣到的數量
    await t.call("patch", `/admin/orders/${lost.id}/status`, { token: admin, body: { status: "cancelled" } }).expect(200);
    expect(await stock(p.id)).toBe(0);
  });
});

describe("訂單狀態與退款", () => {
  const paidOrder = async () => {
    const p = await createProduct();
    const o = await place([{ productId: p.id, quantity: 1 }]);
    await notify(paidCallback(o.merchantTradeNo, 1000)).expect("1|OK");
    return { p, o, attempt: (await attempts(o.id))[0] };
  };
  const setStatus = (id: string, status: string) => t.call("patch", `/admin/orders/${id}/status`, { token: admin, body: { status } });

  it("取消後才收到付款：不恢復訂單、不扣庫存、待退款", async () => {
    const p = await createProduct();
    const o = await place([{ productId: p.id, quantity: 1 }]);
    await setStatus(o.id, "cancelled").expect(200);
    await notify(paidCallback(o.merchantTradeNo, 1000)).expect("1|OK");
    expect(await order(o.id)).toMatchObject({ status: "cancelled", isPaid: false, reviewReason: "paid_after_cancel" });
    expect(await stock(p.id)).toBe(10);
  });
  it("已付款訂單取消：庫存只回補一次，且不可再轉回", async () => {
    const { p, o } = await paidOrder();
    expect(await stock(p.id)).toBe(9);
    await Promise.all([setStatus(o.id, "cancelled"), setStatus(o.id, "cancelled")]);
    expect(await stock(p.id)).toBe(10);
    expect((await order(o.id)).reviewReason).toBe("refund_required");
    await setStatus(o.id, "paid").expect(409);
  });
  it("已出貨後重送通知不影響訂單", async () => {
    const { p, o } = await paidOrder();
    await setStatus(o.id, "shipped").expect(200);
    await notify(paidCallback(o.merchantTradeNo, 1000)).expect("1|OK");
    expect((await order(o.id)).status).toBe("shipped");
    expect(await stock(p.id)).toBe(9);
  });
  it("人工標記已付款會扣庫存；未付款不可直接出貨", async () => {
    const p = await createProduct();
    const o = await place([{ productId: p.id, quantity: 3 }]);
    await setStatus(o.id, "shipped").expect(409);
    await setStatus(o.id, "paid").expect(200);
    expect(await stock(p.id)).toBe(7);
  });
  it("退款：冪等、不可超額、由原供應商處理、全額後結案", async () => {
    const { o, attempt } = await paidOrder();
    await setStatus(o.id, "cancelled").expect(200);
    const path = `/admin/orders/${o.id}/refunds`;
    const key = randomUUID();
    const body = { attemptId: attempt.id, amount: 600, idempotencyKey: key };
    const [a, b] = await Promise.all([t.call("post", path, { token: admin, body }), t.call("post", path, { token: admin, body })]);
    expect(a.body.id).toBe(b.body.id);
    await t.call("post", path, { token: admin, body: { ...body, amount: 1 } }).expect(409);
    await t.call("post", path, { token: admin, body: { ...body, amount: 401, idempotencyKey: randomUUID() } }).expect(400);
    await t.call("post", `/admin/refunds/${a.body.id}/resolve`, { token: admin, body: { succeeded: true, providerRef: "R1" } }).expect(201);
    await t.call("post", `/admin/refunds/${a.body.id}/resolve`, { token: admin, body: { succeeded: true } }).expect(409);
    expect((await order(o.id)).reviewReason).toBe("refund_required");
    const rest = await t.call("post", path, { token: admin, body: { ...body, amount: 400, idempotencyKey: randomUUID() } }).expect(201);
    await t.call("post", `/admin/refunds/${rest.body.id}/resolve`, { token: admin, body: { succeeded: true } }).expect(201);
    expect((await order(o.id)).reviewReason).toBeNull();
    expect((await attempts(o.id))[0].refundedAmount).toBe(1000);
  });
  it("退款結果不明時佔用額度，不會再次送出", async () => {
    const { o, attempt } = await paidOrder();
    const spy = vi.spyOn(t.app.get(EcpayProvider), "refund").mockRejectedValue(new Error("timeout"));
    const path = `/admin/orders/${o.id}/refunds`;
    const r = await t.call("post", path, { token: admin, body: { attemptId: attempt.id, amount: 1000, idempotencyKey: randomUUID() } }).expect(201);
    expect(r.body.status).toBe("unknown");
    await t.call("post", path, { token: admin, body: { attemptId: attempt.id, amount: 1000, idempotencyKey: randomUUID() } }).expect(400);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await getDb().query.refunds.findMany({ where: eq(refunds.orderId, o.id) })).toHaveLength(1);
  });
  it("一般會員不可使用退款與對帳端點", async () => {
    const { o, attempt } = await paidOrder();
    await t.call("post", `/admin/orders/${o.id}/refunds`, { token, body: { attemptId: attempt.id, amount: 1, idempotencyKey: randomUUID() } }).expect(403);
    await t.call("get", "/admin/payment-reviews", { token }).expect(403);
  });
});

describe("重新付款與對帳", () => {
  const trade = (no: string, state: "paid" | "not_found" | "pending") => ({
    merchantId: "2000132", merchantTradeNo: no, amount: state === "paid" ? 1000 : 0, currency: "TWD" as const, state,
    simulated: false, providerTradeNo: state === "paid" ? `Q${randomUUID().slice(0, 12)}` : undefined, code: "x",
  });
  it("確認前次未付款後才產生新編號", async () => {
    const o = await place([{ productId: (await createProduct()).id, quantity: 1 }]);
    vi.spyOn(t.app.get(EcpayProvider), "queryTrade").mockImplementation(async (a) => trade(a.merchantTradeNo, "not_found"));
    const r = await t.call("post", `/orders/${o.id}/repay`, { token }).expect(201);
    expect(r.body.payment.params.MerchantTradeNo).not.toBe(o.merchantTradeNo);
    expect(await attempts(o.id)).toHaveLength(2);
    // 舊編號之後才付款成功仍可入帳；新編號再付款則標記重複
    await notify(paidCallback(o.merchantTradeNo, 1000));
    expect((await order(o.id)).status).toBe("paid");
    await notify(paidCallback(r.body.payment.params.MerchantTradeNo, 1000));
    expect((await order(o.id)).reviewReason).toBe("duplicate_payment");
  });
  it("結果不明時拒絕重新付款", async () => {
    const o = await place([{ productId: (await createProduct()).id, quantity: 1 }]);
    vi.spyOn(t.app.get(EcpayProvider), "queryTrade").mockRejectedValue(new TradeUnknownError("timeout"));
    await t.call("post", `/orders/${o.id}/repay`, { token }).expect(409);
    expect(await attempts(o.id)).toHaveLength(1);
  });
  it("前次其實已付款：補入帳且不再收款", async () => {
    const p = await createProduct();
    const o = await place([{ productId: p.id, quantity: 1 }]);
    vi.spyOn(t.app.get(EcpayProvider), "queryTrade").mockImplementation(async (a) => trade(a.merchantTradeNo, "paid"));
    await t.call("post", `/orders/${o.id}/repay`, { token }).expect(409);
    expect((await order(o.id)).status).toBe("paid");
    expect(await stock(p.id)).toBe(9);
  });
  it("不可重新付款他人訂單", async () => {
    const o = await place([{ productId: (await createProduct()).id, quantity: 1 }]);
    await t.call("post", `/orders/${o.id}/repay`, { token: await tokenFor(t, await createUser()) }).expect(404);
  });
  it("自動對帳補上遺漏的通知", async () => {
    const o = await place([{ productId: (await createProduct()).id, quantity: 1 }]);
    await getDb().update(paymentAttempts).set({ createdAt: new Date(Date.now() - 20 * 60_000) }).where(eq(paymentAttempts.orderId, o.id));
    const spy = vi.spyOn(t.app.get(EcpayProvider), "queryTrade").mockImplementation(async (a) => trade(a.merchantTradeNo, "paid"));
    await t.app.get(PaymentTransactionService).reconcileOpen();
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await order(o.id)).status).toBe("paid");
  });
});

describe("藍新（mock）與供應商切換", () => {
  const keys = { hashKey: "Fs5cX1TGqYM2PpdbE14a9H83YQSQF5jn", hashIV: "C6AcmfqJILwgnhIP" };
  it("加解密與簽章符合公開測試向量", () => {
    const plain =
      "MerchantID=MS127874575&RespondType=String&TimeStamp=1695795410&Version=2.0&MerchantOrderNo=Vanespl_ec_1695795410&Amt=30&ItemDesc=test&NotifyURL=https%3A%2F%2Fwebhook.site%2Fd4db5ad1-2278-466a-9d66-78585c0dbadb";
    const info = encryptTradeInfo(plain, keys);
    expect(tradeSha(info, keys)).toBe("84E4D9F96537E029F8450BE1E759080F9AF6995921B7F6F9AAFDDD2C36E7B287");
    expect(decryptTradeInfo(info, keys)).toBe(plain);
    expect(checkCode({ Amt: 30, MerchantID: "MS127874575", MerchantOrderNo: "Vanespl_ec_1695795668", TradeNo: "23092714215835071" }, keys)).toBe(
      "79C5227AF869AE4F25FDF4E22B928D5B52E415D9905EC6912D7807E18C3FFACA",
    );
  });
  it("切換預設金流後，舊交易仍由原供應商處理", async () => {
    const p = await createProduct();
    const old = await place([{ productId: p.id, quantity: 1 }]);
    const before = { ...config };
    Object.assign(config, { paymentProvider: "newebpay" });
    // 預設金流未啟用：拒絕下單，不會偷偷改用綠界
    await t.call("post", "/orders", { token, body: { ...recipient, items: [{ productId: p.id, quantity: 1 }] } }).expect(503);
    Object.assign(config, { newebpay: { enabled: true, mode: "sandbox", merchantId: "MS100", baseUrl: "https://ccore.newebpay.com", methods: ["credit"], expireDays: 1, refundApi: false, ...keys } });
    try {
      await notify(paidCallback(old.merchantTradeNo, 1000)).expect("1|OK");
      expect((await order(old.id)).status).toBe("paid");

      const o = await place([{ productId: p.id, quantity: 1 }]);
      expect(o.payment.provider).toBe("newebpay");
      // 綠界的通知不可用於藍新交易
      await notify(paidCallback(o.merchantTradeNo, 1000)).expect("0|Rejected");
      const send = (result: object, over: object = {}) => {
        const TradeInfo = encryptTradeInfo(JSON.stringify({ Status: "SUCCESS", Message: "授權成功", Result: { MerchantID: "MS100", MerchantOrderNo: o.merchantTradeNo, Amt: 1000, TradeNo: "N1", PaymentType: "CREDIT", ...result } }), keys);
        return notify({ Status: "SUCCESS", MerchantID: "MS100", TradeInfo, TradeSha: tradeSha(TradeInfo, keys), ...over }, "/payments/newebpay/notify");
      };
      await send({ PayTime: "2026-12-15 10:00:00" }, { TradeSha: "0".repeat(64) }).expect("REJECTED");
      // 僅取號成功，尚未付款
      await send({}).expect("OK");
      expect((await order(o.id)).status).toBe("pending");
      await send({ PayTime: "2026-12-15 10:00:00" }).expect("OK");
      expect((await order(o.id)).status).toBe("paid");
      expect((await attempts(o.id))[0].provider).toBe("newebpay");
    } finally {
      Object.assign(config, before);
    }
  });
  it("buildQuery 採用 PHP 相容編碼", () => expect(buildQuery({ a: "x y", b: "中" })).toBe("a=x+y&b=%E4%B8%AD"));
});

describe("後續作業", () => {
  const drain = () => t.app.get(OrderJobsService).drain();
  const due = (id: string) => getDb().update(orderJobs).set({ nextRunAt: new Date(0) }).where(eq(orderJobs.orderId, id));
  beforeEach(async () => void (await getDb().delete(orderJobs)));

  it("付款通知信跳脫所有使用者內容", async () => {
    const p = await createProduct();
    const o = await place([{ productId: p.id, quantity: 1 }], { recipientName: '<img src=x onerror="1">', recipientAddress: "<a href=//evil>點我</a>" });
    await notify(paidCallback(o.merchantTradeNo, 1000));
    await drain();
    const mail = t.mails.find((m) => m.subject.includes(o.merchantTradeNo))!;
    expect(mail.html).not.toMatch(/<img|<a /);
    expect(mail.html).toContain("&lt;img");
  });
  it("物流建單逾時後先回查，不重複建單", async () => {
    const logistics = t.app.get(EcpayLogisticsService);
    const create = vi.spyOn(logistics, "createLogisticsOrder").mockRejectedValue(new Error("timeout"));
    const find = vi.spyOn(logistics, "findByOrder").mockResolvedValue({ logisticsId: "L1", logisticsNo: "N1", logisticsValidationNo: "" });
    const o = await place([{ productId: (await createProduct()).id, quantity: 1 }], store);
    await notify(paidCallback(o.merchantTradeNo, 1000));
    await drain();
    expect((await jobs(o.id)).find((j) => j.type === "logistics")).toMatchObject({ status: "pending", attempts: 1 });
    await due(o.id);
    await drain();
    expect(create).toHaveBeenCalledTimes(1);
    expect(find).toHaveBeenCalledTimes(1);
    expect((await order(o.id)).logisticsId).toBe("L1");
  });
  it("發票失敗仍寄通知信；重試前先查是否已開立", async () => {
    const invoices = t.app.get(EcpayInvoiceService);
    vi.spyOn(invoices, "enabled", "get").mockReturnValue(true);
    const issue = vi.spyOn(invoices, "issueInvoice").mockResolvedValue({ success: false, rtnCode: -1, message: "x" });
    vi.spyOn(invoices, "findByOrder").mockResolvedValue({ success: true, invoiceNo: "AB12345678", invoiceDate: "2026-12-15 10:00:00", rtnCode: 1, message: "" });
    const o = await place([{ productId: (await createProduct()).id, quantity: 1 }]);
    await notify(paidCallback(o.merchantTradeNo, 1000));
    await drain();
    expect(t.mails.filter((m) => m.subject.includes(o.merchantTradeNo))).toHaveLength(1);
    await due(o.id);
    await drain();
    expect(issue).toHaveBeenCalledTimes(1);
    expect(await order(o.id)).toMatchObject({ invoiceStatus: "issued", invoiceNo: "AB12345678" });
    expect(t.mails.filter((m) => m.subject.includes(o.merchantTradeNo))).toHaveLength(1);
  });
});

describe("貨到付款", () => {
  const cod = { ...store, paymentMethod: "cvs_cod" };
  const shipment = { logisticsId: "LC1", logisticsNo: "NC1", logisticsValidationNo: "1234" };
  it("物流明確拒絕：移除訂單並回補庫存", async () => {
    vi.spyOn(t.app.get(EcpayLogisticsService), "createLogisticsOrder").mockRejectedValue(new LogisticsRejectedError("門市關閉"));
    const p = await createProduct();
    await t.call("post", "/orders", { token, body: { ...recipient, ...cod, items: [{ productId: p.id, quantity: 2 }] } }).expect(400);
    expect(await stock(p.id)).toBe(10);
  });
  it("物流結果不明：保留訂單並交由背景作業復原", async () => {
    vi.spyOn(t.app.get(EcpayLogisticsService), "createLogisticsOrder").mockRejectedValue(new Error("timeout"));
    const o = await place([{ productId: (await createProduct()).id, quantity: 1 }], cod);
    expect((await jobs(o.id)).map((j) => j.type)).toEqual(["logistics"]);
  });
  it("取件付款完成一次入帳；不可線上重新付款；物流編號不符則拒絕", async () => {
    vi.spyOn(t.app.get(EcpayLogisticsService), "createLogisticsOrder").mockResolvedValue(shipment);
    const p = await createProduct();
    const o = await place([{ productId: p.id, quantity: 1 }], cod);
    expect(await stock(p.id)).toBe(9);
    await t.call("post", `/orders/${o.id}/repay`, { token }).expect(400);
    const pickup = (id: string) => signEcpay("logistics", { MerchantID: "2000933", MerchantTradeNo: o.merchantTradeNo, AllPayLogisticsID: id, RtnCode: "2067", RtnMsg: "取件成功" });
    await notify(pickup("OTHER"), "/ecpay/logistics-status").expect("0|Rejected");
    await Promise.all([1, 2, 3].map(() => notify(pickup("LC1"), "/ecpay/logistics-status").expect("1|OK")));
    expect(await order(o.id)).toMatchObject({ status: "completed", isPaid: true });
    expect(await jobs(o.id)).toHaveLength(1);
    // 付款通知不可套用於貨到付款訂單
    await notify(paidCallback(o.merchantTradeNo, 1000)).expect("0|Rejected");
    expect(await stock(p.id)).toBe(9);
  });
});

describe("下單", () => {
  it("同商品拆列無法繞過庫存；規格必須有效", async () => {
    const p = await createProduct({ stock: 5, variants: [{ name: "尺寸", options: ["S", "M"] }], variantStock: { S: 2, M: 3 } });
    const buy = (items: object[]) => t.call("post", "/orders", { token, body: { ...recipient, items } });
    const s = { productId: p.id, quantity: 2, selectedVariant: { 尺寸: "S" } };
    await buy([s, s]).expect(400);
    await buy([{ productId: p.id, quantity: 1 }]).expect(400);
    await buy([{ ...s, selectedVariant: { 尺寸: "XL" } }]).expect(400);
    await buy([{ ...s, quantity: -1 }]).expect(400);
    const o = await place([s]);
    await notify(paidCallback(o.merchantTradeNo, 2000));
    const after = await getDb().query.products.findFirst({ where: eq(products.id, p.id) });
    expect(after).toMatchObject({ stock: 3, variantStock: { S: 0, M: 3 } });
  });
  it("並行貨到付款不會超賣", async () => {
    vi.spyOn(t.app.get(EcpayLogisticsService), "createLogisticsOrder").mockResolvedValue({ logisticsId: "L", logisticsNo: "N", logisticsValidationNo: "" });
    const p = await createProduct({ stock: 3 });
    const buyers = await Promise.all(Array.from({ length: 8 }, async () => tokenFor(t, await createUser())));
    const rs = await Promise.all(buyers.map((tk) => t.call("post", "/orders", { token: tk, body: { ...recipient, ...store, paymentMethod: "cvs_cod", items: [{ productId: p.id, quantity: 1 }] } })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(3);
    expect(await stock(p.id)).toBe(0);
  });
  it("付款事件不含個資", async () => {
    const all = JSON.stringify(await getDb().query.paymentEvents.findMany());
    for (const v of [recipient.recipientName, recipient.recipientPhone, recipient.recipientEmail]) expect(all).not.toContain(v);
    expect(paymentEvents).toBeDefined();
  });
});

describe("門市回傳頁", () => {
  it("惡意內容不會成為可執行程式碼", async () => {
    const evil = '"});alert(1)//</script><script>alert(2)</script>';
    const r = await notify({ CVSStoreID: evil, CVSStoreName: evil, CVSAddress: evil }, "/ecpay/logistics-map-callback").expect(200);
    expect(r.text.match(/<script/g)).toHaveLength(1);
    // 實際執行頁面腳本：注入內容只會是字串，不會被執行
    const alert = vi.fn();
    const postMessage = vi.fn();
    runInNewContext(r.text.match(/<script[^>]*>([\s\S]*)<\/script>/)![1], { window: { opener: { postMessage } }, alert, setTimeout: () => 0 });
    expect(alert).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ cvsStoreName: evil }), "http://localhost:3000");
    expect(r.headers["content-security-policy"]).toContain("script-src 'nonce-");
  });
});
