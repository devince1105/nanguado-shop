import { getDb, orderItems, orderJobs, orders, paymentAttempts, paymentEvents, products, rateLimits, refunds, type Order } from "@repo/db";
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_CONFIG, loadConfig, type AppConfig } from "../src/config/app-config";
import { EcpayLogisticsService } from "../src/ecpay/ecpay-logistics.service";
import { MailService } from "../src/mail/mail.service";
import { OrderExpiryService } from "../src/orders/order-expiry.service";
import { checkCode, checkValue, decryptTradeInfo, encryptTradeInfo, tradeSha } from "../src/payments/newebpay-crypto";
import { NewebpayProvider, parseReply } from "../src/payments/newebpay.provider";
import { OrderJobsService } from "../src/payments/order-jobs.service";
import { PaymentAlertService } from "../src/payments/payment-alert.service";
import { PaymentTransactionService } from "../src/payments/payment-transaction.service";
import { RefundService } from "../src/payments/refund.service";
import { createApp, createProduct, createUser, recipient, tokenFor, type TestApp } from "./helpers";

/** 官方手冊 NDNF-1.2.6〔4.1〕的公開範例金鑰 */
const keys = { hashKey: "Fs5cX1TGqYM2PpdbE14a9H83YQSQF5jn", hashIV: "C6AcmfqJILwgnhIP" };
const MID = "MS127874575";
const NOTIFY_VECTOR =
  "ee11d1501e6dc8433c75988258f2343d11f4d0a423be672e8e02aaf373c53c2363aeffdb4992579693277359b3e449ebe644d2075fdfbc10150b1c40e7d24cb215febefdb85b16a5cde449f6b06c58a5510d31e8d34c95284d459ae4b52afc1509c2800976a5c0b99ef24cfd28a2dfc8004215a0c98a1d3c77707773c2f2132f9a9a4ce3475cb888c2ad372485971876f8e2fec0589927544c3463d30c785c2d3bd947c06c8c33cf43e131f57939e1f7e3b3d8c3f08a84f34ef1a67a08efe177f1e663ecc6bedc7f82640a1ced807b548633cfa72d060864271ec79854ee2f5a170aa902000e7c61d1269165de330fce7d10663d1668c711571776365bfdcd7ddc915dcb90d31a9f27af9b79a443ca8302e508b0dbaac817d44cfc44247ae613075dde4ac960f1bdff4173b915e4344bc4567bd32e86be7d796e6d9b9cf20476e4996e98ccc315f1ed03a34139f936797d971f2a3f90bc18f8a155a290bcbcf04f4277171c305bf554f5cba243154b30082748a81f2e5aa432ef9950cc9668cd4330ef7c37537a6dcb5e6ef01b4eca9705e4b097cf6913ee96e81d0389e5f775";

let t: TestApp;
let admin: string;
let config: AppConfig;
let provider: NewebpayProvider;
const cfg = () => config.newebpay as Extract<AppConfig["newebpay"], { enabled: true }>;

beforeAll(async () => {
  t = await createApp();
  config = t.app.get(APP_CONFIG);
  provider = t.app.get(NewebpayProvider);
  admin = await tokenFor(t, await createUser({ role: "admin" }));
});
afterAll(() => t.close());
beforeEach(async () => {
  vi.restoreAllMocks();
  await getDb().delete(rateLimits);
  config.orderLimits.stockHoldMinutes = 30;
  Object.assign(config, {
    paymentProvider: "newebpay",
    newebpay: { enabled: true, mode: "sandbox", merchantId: MID, baseUrl: "https://ccore.newebpay.com", methods: ["credit", "atm", "cvs_code"], expireDays: 1, refundApi: true, reuseOrderNo: true, ...keys },
  });
});

const order = async (id: string) => (await getDb().query.orders.findFirst({ where: eq(orders.id, id) }))!;
const attemptOf = async (id: string) => (await getDb().query.paymentAttempts.findFirst({ where: eq(paymentAttempts.orderId, id) }))!;
const stock = async (id: string) => (await getDb().query.products.findFirst({ where: eq(products.id, id) }))!.stock;

async function place(paymentMethod = "credit", price = 1000) {
  const token = await tokenFor(t, await createUser());
  const p = await createProduct({ price, stock: 5 });
  const res = await t.call("post", "/orders", { token, body: { ...recipient, paymentMethod, items: [{ productId: p.id, quantity: 1 }] } });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const o = res.body as Order & { payment: { action: string; params: Record<string, string> } };
  const fields = Object.fromEntries(new URLSearchParams(decryptTradeInfo(o.payment.params.TradeInfo, keys)));
  return { o, token, p, fields };
}
type Placed = Awaited<ReturnType<typeof place>>["o"];

const sealed = (data: object) => {
  const TradeInfo = encryptTradeInfo(JSON.stringify(data), keys);
  return { Status: "SUCCESS", MerchantID: MID, Version: "2.3", TradeInfo, TradeSha: tradeSha(TradeInfo, keys) };
};
const send = (path: "notify" | "return" | "customer", payload: object) => request(t.server).post(`/api/v1/payments/newebpay/${path}`).set("x-test-ip", "10.9.9.9").type("form").send(payload);
const result = (o: Placed, over: object = {}) => ({ MerchantID: MID, MerchantOrderNo: o.merchantTradeNo, Amt: o.totalAmount, TradeNo: `Q${o.merchantTradeNo}`.slice(0, 20), PaymentType: "CREDIT", RespondType: "JSON", ...over });
const paid = (o: Placed, over: object = {}, outer: object = {}) => sealed({ Status: "SUCCESS", Message: "授權成功", Result: result(o, { PayTime: "2026-12-15 10:00:00", ...over }), ...outer });

const taipeiDate = (days: number) => new Date(Date.now() + 8 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
const issued = (o: Placed, over: object = {}) =>
  sealed({ Status: "SUCCESS", Message: "取號成功", Result: result(o, { PaymentType: "VACC", BankCode: "031", CodeNo: "9900012345678", ExpireDate: taipeiDate(1), ExpireTime: "235959", ...over }) });

/** 模擬藍新 API；依路徑回應並記錄送出的內容 */
function gateway(reply: (path: string, body: Record<string, string>) => object | Error) {
  const calls: { path: string; body: Record<string, string> }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const path = new URL(String(url)).pathname;
    const raw = Object.fromEntries(new URLSearchParams(String(init!.body)));
    const body = raw.PostData_ ? Object.fromEntries(new URLSearchParams(decryptTradeInfo(raw.PostData_, keys))) : raw;
    calls.push({ path, body });
    const r = reply(path, body);
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r));
  });
  return calls;
}
const queried = (body: Record<string, string>, over: Record<string, unknown> = {}) => {
  const r = { MerchantID: MID, MerchantOrderNo: body.MerchantOrderNo, Amt: Number(body.Amt), TradeNo: `Q${body.MerchantOrderNo}`.slice(0, 20), TradeStatus: "1", PaymentType: "CREDIT", PayTime: "2026-12-15 10:00:00", FundTime: "2026-12-25", CloseAmt: body.Amt, CloseStatus: "3", BackBalance: body.Amt, BackStatus: "0", ...over };
  return { Status: "SUCCESS", Message: "查詢成功", Result: { ...r, CheckCode: checkCode({ ...r, Amt: String(r.Amt) } as never, keys) } };
};
const NOT_FOUND = { Status: "TRA10021", Message: "查無該筆交易", Result: [] };
const age = (id: string, minutes: number) => getDb().update(paymentAttempts).set({ createdAt: new Date(Date.now() - minutes * 60_000) }).where(eq(paymentAttempts.orderId, id));
/** 讓保留期限到期，並清除「剛查過」的紀錄 */
const lapse = async (id: string) => {
  await getDb().update(paymentAttempts).set({ lastCheckedAt: null }).where(eq(paymentAttempts.orderId, id));
  await getDb().update(orders).set({ stockHoldExpiresAt: new Date(Date.now() - 10 * 60_000) }).where(eq(orders.id, id));
};
const expiry = () => t.app.get(OrderExpiryService).run();

describe("官方向量", () => {
  it("付款通知：驗簽並解出 String 格式", () => {
    expect(tradeSha(NOTIFY_VECTOR, keys)).toBe("C80876AEBAC0036268C0E240E5BFF69C0470DE9606EEE083C5C8DD64FDB3347A");
    const trade = provider.parseCallback({ TradeInfo: NOTIFY_VECTOR, TradeSha: tradeSha(NOTIFY_VECTOR, keys) });
    expect(trade).toMatchObject({ merchantId: MID, merchantTradeNo: "Vanespl_ec_1695795668", amount: 30, state: "paid", providerTradeNo: "23092714215835071" });
    expect(trade!.paidAt!.toISOString()).toBe("2023-09-27T06:21:59.000Z");
  });
  it("回應格式：JSON 與 String 皆可，其他內容視為無效", () => {
    expect(parseReply('{"Status":"TRA10021","Message":"x","Result":[]}')).toEqual({ status: "TRA10021", message: "x", result: {} });
    expect(parseReply("Status=SUCCESS&Message=ok&Amt=30")).toEqual({ status: "SUCCESS", message: "ok", result: { Amt: "30" } });
    expect(parseReply("<html>502</html>")).toBeNull();
    expect(parseReply("{broken")).toBeNull();
  });
});

describe("設定", () => {
  const base = { NODE_ENV: "production", DATABASE_URL: "postgresql://u:p@db.example.com/x", JWT_SECRET: "q7Wm2Zk9Lx4Vb8Nc3Rt6Yp1Hs5Dg0FjA", API_BASE_URL: "https://api.example.com", WEB_BASE_URL: "https://shop.example.com", SSR_API_KEY: "test-only-storefront-key-0123456789" };
  const live = { NEWEBPAY_MODE: "production", NEWEBPAY_PRODUCTION_ENABLED: "true", NEWEBPAY_MERCHANT_ID: "MS1", NEWEBPAY_HASH_KEY: "k".repeat(32), NEWEBPAY_HASH_IV: "v".repeat(16) };
  const load = (over: object = {}, env: object = base) => loadConfig({ ...env, ...live, ...over }).newebpay;
  it("預設停用；正式環境須兩個開關、完整且非範例金鑰", () => {
    expect(loadConfig(base).newebpay.enabled).toBe(false);
    expect(loadConfig(base).paymentProvider).toBe("ecpay");
    expect(load()).toMatchObject({ enabled: true, baseUrl: "https://core.newebpay.com", methods: ["credit"], expireDays: 1, refundApi: false, reuseOrderNo: true });
    for (const over of [
      { NEWEBPAY_PRODUCTION_ENABLED: undefined },
      { NEWEBPAY_PRODUCTION_ENABLED: "1" },
      { NEWEBPAY_MODE: undefined },
      { NEWEBPAY_MODE: "sandbox" },
      { NEWEBPAY_MERCHANT_ID: undefined },
      { NEWEBPAY_HASH_KEY: undefined },
      { NEWEBPAY_HASH_IV: "short" },
      { NEWEBPAY_HASH_KEY: keys.hashKey },
      { NEWEBPAY_HASH_IV: keys.hashIV },
      { NEWEBPAY_METHODS: "credit,bitcoin" },
    ]) expect(load(over), JSON.stringify(over)).toMatchObject({ enabled: false });
  });
  it("後台環境資訊顯示狀態但不含金鑰與商店代號", async () => {
    const { body } = await t.call("get", "/admin/environment", { token: admin }).expect(200);
    expect(body.payment).toEqual({ provider: "newebpay", newebpay: { enabled: true, mode: "sandbox", methods: ["credit", "atm", "cvs_code"], refundApi: true } });
    expect(JSON.stringify(body)).not.toMatch(/Fs5cX1|C6Acmf|MS127874575/);
  });
  it("非正式環境不可連正式端點；停用原因不含金鑰", () => {
    expect(load({}, { ...base, APP_ENV: "staging" })).toMatchObject({ enabled: false });
    expect(load({ NEWEBPAY_MODE: "sandbox", NEWEBPAY_METHODS: "credit, atm" }, { ...base, APP_ENV: "staging" })).toMatchObject({ enabled: true, mode: "sandbox", baseUrl: "https://ccore.newebpay.com", methods: ["credit", "atm"] });
    // 沙箱不可連接正式庫
    const prodDb = { ...base, APP_ENV: "staging", DATABASE_URL: "postgresql://u:p@ep-noisy-hall-aobrkw7a-pooler.ap-southeast-1.aws.neon.tech/x" };
    expect(load({ NEWEBPAY_MODE: "sandbox" }, prodDb)).toMatchObject({ enabled: false, reason: expect.stringContaining("正式資料庫") });
    const off = load({ NEWEBPAY_HASH_IV: "leaky-value" });
    expect(JSON.stringify(off)).not.toContain("leaky-value");
  });
});

describe("建立付款", () => {
  it("信用卡：只啟用一種方式，網址與限時正確", async () => {
    const { o, fields } = await place();
    expect(o.payment.action).toBe("https://ccore.newebpay.com/MPG/mpg_gateway");
    expect(o.payment.params.TradeSha).toBe(tradeSha(o.payment.params.TradeInfo, keys));
    expect(fields).toMatchObject({ MerchantID: MID, Version: "2.3", Amt: "1000", CREDIT: "1", TradeLimit: "900", NotifyURL: "http://localhost:4000/api/v1/payments/newebpay/notify", ReturnURL: "http://localhost:4000/api/v1/payments/newebpay/return" });
    expect(fields).not.toHaveProperty("VACC");
    expect(fields).not.toHaveProperty("CustomerURL");
    expect(JSON.stringify(o)).not.toContain(keys.hashKey);
    expect(await attemptOf(o.id)).toMatchObject({ provider: "newebpay", method: "credit", status: "created" });
  });
  it("ATM：帶入 CustomerURL 與繳費期限", async () => {
    const { fields } = await place("atm");
    expect(fields).toMatchObject({ VACC: "1", ExpireDate: taipeiDate(1).replaceAll("-", ""), CustomerURL: "http://localhost:4000/api/v1/payments/newebpay/customer" });
    expect(fields).not.toHaveProperty("CREDIT");
  });
  it("未開放的方式與超出金額上限由後端拒絕，不留下訂單或庫存異動", async () => {
    const token = await tokenFor(t, await createUser());
    const p = await createProduct({ price: 50_000, stock: 5 });
    const buy = (paymentMethod: string) => t.call("post", "/orders", { token, body: { ...recipient, paymentMethod, items: [{ productId: p.id, quantity: 1 }] } });
    await buy("linepay").expect(400);
    expect((await buy("atm").expect(400)).body.message).toContain("49,999");
    expect(await stock(p.id)).toBe(5);
    await buy("credit").expect(201);
  });
  it("選項只列出已啟用的方式，不透露供應商", async () => {
    const { body } = await t.call("get", "/payments/options").expect(200);
    expect(body.methods.map((m: { id: string }) => m.id)).toEqual(["credit", "atm", "cvs_code"]);
    expect(JSON.stringify(body)).not.toMatch(/newebpay|藍新/);
    Object.assign(config, { paymentProvider: "ecpay" });
    expect((await t.call("get", "/payments/options")).body.methods.map((m: { id: string }) => m.id)).toEqual(["credit"]);
  });
});

describe("付款通知", () => {
  it("付款成功；重送與並行只入帳一次", async () => {
    const { o, p } = await place();
    const payload = paid(o);
    const rs = await Promise.all(Array.from({ length: 8 }, () => send("notify", payload)));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(await order(o.id)).toMatchObject({ status: "paid", isPaid: true, reviewReason: null });
    expect(await stock(p.id)).toBe(4);
  });
  it("簽章、商店不符或服務停用時回 400，讓藍新重送並通知", async () => {
    const { o } = await place();
    const good = paid(o);
    await send("notify", { ...good, TradeSha: "0".repeat(64) }).expect(400);
    await send("notify", { ...good, TradeInfo: `${good.TradeInfo.slice(0, -2)}00` }).expect(400);
    await send("notify", {}).expect(400);
    await send("notify", paid(o, { MerchantID: "MS999" })).expect(400);
    Object.assign(config, { newebpay: { enabled: false, reason: "x" } });
    await send("notify", good).expect(400);
    expect((await order(o.id)).isPaid).toBe(false);
  });
  it("金額不符轉人工；綠界交易不可由藍新通知入帳", async () => {
    const { o } = await place();
    await send("notify", paid(o, { Amt: 1 })).expect(200);
    expect(await order(o.id)).toMatchObject({ isPaid: false, reviewReason: "amount_mismatch" });
    Object.assign(config, { paymentProvider: "ecpay" });
    const token = await tokenFor(t, await createUser());
    const e = (await t.call("post", "/orders", { token, body: { ...recipient, items: [{ productId: (await createProduct()).id, quantity: 1 }] } }).expect(201)).body;
    await send("notify", paid(e)).expect(400);
    expect((await order(e.id)).isPaid).toBe(false);
  });
  it("事件不含卡號與授權碼", async () => {
    const { o } = await place();
    await send("notify", paid(o, { Card6No: "400022", Card4No: "1111", Auth: "115468", IP: "1.2.3.4" })).expect(200);
    const events = await getDb().query.paymentEvents.findMany({ where: eq(paymentEvents.attemptId, (await attemptOf(o.id)).id) });
    expect(JSON.stringify([events, await attemptOf(o.id)])).not.toMatch(/400022|115468|1\.2\.3\.4/);
  });
});

describe("瀏覽器導回", () => {
  it("ReturnURL 即使內容為已付款也不入帳，只導回訂單頁", async () => {
    const { o } = await place();
    for (const path of ["return", "customer"] as const) {
      const r = await send(path, paid(o)).expect(303);
      expect(r.headers.location).toBe(`http://localhost:3000/orders/${o.id}/success`);
    }
    expect(await order(o.id)).toMatchObject({ status: "pending", isPaid: false });
    expect((await attemptOf(o.id)).status).toBe("created");
  });
  it("偽造內容與直接開啟時導回訂單列表", async () => {
    for (const r of [await send("return", { TradeInfo: "aa", returnUrl: "https://evil.example" }), await send("customer", {}), await request(t.server).get("/api/v1/payments/newebpay/return")]) {
      expect(r.status).toBe(303);
      expect(r.headers.location).toBe("http://localhost:3000/member/orders");
    }
  });
});

describe("ATM 取號", () => {
  it("儲存帳號並延長庫存保留；重送不變；入帳後完成", async () => {
    const { o, token, p } = await place("atm");
    const payload = issued(o);
    await send("customer", payload).expect(303);
    await send("customer", payload).expect(303);
    const a = await attemptOf(o.id);
    expect(a).toMatchObject({ status: "created", instructions: { bankCode: "031", account: "9900012345678" } });
    expect(a.payableUntil!.toISOString()).toBe(`${taipeiDate(1)}T15:59:59.000Z`);
    expect((await order(o.id)).stockHoldExpiresAt!.getTime()).toBe(a.payableUntil!.getTime() + 30 * 60_000);

    // 帳號有效期間不可再建立付款
    gateway((_, b) => queried(b, { TradeStatus: "0", PaymentType: "VACC", PayTime: "", PayInfo: "(031)9900012345678", ExpireDate: `${taipeiDate(1)} 23:59:59` }));
    expect((await t.call("post", `/orders/${o.id}/repay`, { token, body: { paymentMethod: "credit" } }).expect(409)).body.message).toContain("繳費資訊");

    await send("notify", paid(o, { PaymentType: "VACC", PayBankCode: "004", PayerAccount5Code: "12345" })).expect(200);
    expect(await order(o.id)).toMatchObject({ status: "paid", paymentType: "VACC" });
    expect(await stock(p.id)).toBe(4);
    expect(JSON.stringify(await getDb().query.paymentEvents.findMany({ where: eq(paymentEvents.attemptId, a.id) }))).not.toContain("12345\"");
  });
  it("金額或商店不符的取號資料不採用", async () => {
    const { o } = await place("atm");
    await send("customer", issued(o, { Amt: 1 }));
    await send("customer", issued(o, { MerchantID: "MS999" })).expect("Location", "http://localhost:3000/member/orders");
    expect((await attemptOf(o.id)).instructions).toBeNull();
  });
  it("沙箱的測試帳號含英文字母：取號與查詢都要能顯示；正式環境只接受數字", async () => {
    const CodeNo = "TestAccount12345";
    const { o } = await place("atm");
    await send("customer", issued(o, { BankCode: "004", CodeNo })).expect(303);
    expect((await attemptOf(o.id)).instructions).toMatchObject({ bankCode: "004", account: CodeNo });

    const { o: lost } = await place("atm");
    gateway((_, b) => queried(b, { TradeStatus: "0", PaymentType: "VACC", PayTime: "0000-00-00 00:00:00", PayInfo: `(004)${CodeNo}`, ExpireDate: `${taipeiDate(1)} 23:59:59` }));
    await t.call("post", `/admin/payments/${(await attemptOf(lost.id)).id}/reconcile`, { token: admin }).expect(201);
    expect((await attemptOf(lost.id)).instructions).toMatchObject({ bankCode: "004", account: CodeNo });

    cfg().mode = "production";
    expect(provider.parseCallback(issued(o, { BankCode: "004", CodeNo }))!.instructions).toBeUndefined();
    expect(provider.parseCallback(issued(o))!.instructions).toMatchObject({ account: "9900012345678" });
  });
  it("CustomerURL 遺失：逾期處理時由查詢補回，不取消訂單", async () => {
    const { o, p } = await place("atm");
    await age(o.id, 40);
    await lapse(o.id);
    gateway((_, b) => queried(b, { TradeStatus: "0", PaymentType: "VACC", PayTime: "0000-00-00 00:00:00", PayInfo: "(031)9900012345678", ExpireDate: `${taipeiDate(1)} 23:59:59` }));
    await expiry();
    expect(await order(o.id)).toMatchObject({ status: "pending" });
    expect((await attemptOf(o.id)).instructions).toMatchObject({ bankCode: "031", account: "9900012345678" });
    expect(await stock(p.id)).toBe(4);
  });
  it("繳費期限已過且確認未付款：取消並釋出庫存", async () => {
    const { o, p } = await place("atm");
    await send("customer", issued(o));
    await lapse(o.id);
    gateway((_, b) => queried(b, { TradeStatus: "0", PaymentType: "VACC", PayTime: "", PayInfo: "(031)9900012345678", ExpireDate: `${taipeiDate(-1)} 23:59:59` }));
    await expiry();
    expect(await order(o.id)).toMatchObject({ status: "cancelled", cancelReason: "payment_expired" });
    expect(await stock(p.id)).toBe(5);
    // 取消後才入帳：保留款項並轉人工退款
    await send("notify", paid(o, { PaymentType: "VACC" })).expect(200);
    expect(await order(o.id)).toMatchObject({ status: "cancelled", reviewReason: "paid_after_cancel" });
  });
  it("已取號但內容無法解讀：不可取消訂單", async () => {
    const { o } = await place("atm");
    await age(o.id, 40);
    await lapse(o.id);
    gateway((_, b) => queried(b, { TradeStatus: "0", PaymentType: "VACC", PayTime: "", PayInfo: "new-format", ExpireDate: `${taipeiDate(1)} 23:59:59` }));
    await expiry();
    expect((await order(o.id)).status).toBe("pending");
  });
  it("期限剛過的緩衝期間不可重新付款，也不縮短庫存保留", async () => {
    const { o, token } = await place("atm");
    await send("customer", issued(o));
    const hold = (await order(o.id)).stockHoldExpiresAt;
    await getDb().update(paymentAttempts).set({ payableUntil: new Date(Date.now() - 60_000), instructions: null }).where(eq(paymentAttempts.orderId, o.id));
    gateway((_, b) => queried(b, { TradeStatus: "0", PaymentType: "VACC", PayTime: "" , ExpireDate: "" }));
    expect((await t.call("post", `/orders/${o.id}/repay`, { token }).expect(409)).body.message).toContain("剛過");
    expect((await order(o.id)).stockHoldExpiresAt).toEqual(hold);
  });
  it("超商代碼格式", async () => {
    const { o } = await place("cvs_code");
    await send("customer", issued(o, { PaymentType: "CVS", BankCode: undefined, CodeNo: "LLL24112900001" }));
    expect((await attemptOf(o.id)).instructions).toMatchObject({ code: "LLL24112900001" });
  });
});

describe("訂單頁付款狀態", () => {
  const view = async (o: Placed, token: string) => (await t.call("get", `/orders/${o.id}`, { token }).expect(200)).body;
  const refresh = (o: Placed, token: string) => t.call("post", `/orders/${o.id}/payment/refresh`, { token });

  it("信用卡：待付款 → 確認中 → 已付款；不透露供應商", async () => {
    const { o, token } = await place();
    const states: unknown[] = [];
    const look = async () => {
      const v = await view(o, token);
      states.push([v.paymentInfo.state, v.canRepay]);
      expect(JSON.stringify(v)).not.toMatch(/newebpay|MS127874575/);
    };
    await look();
    await send("return", paid(o));
    await look();
    await send("notify", paid(o));
    await look();
    expect(states).toEqual([["awaiting", true], ["confirming", false], ["paid", false]]);
  });
  it("ATM：顯示繳費資訊，列表與明細一致；付款失敗可重試", async () => {
    const { o, token } = await place("atm");
    await send("customer", issued(o));
    expect(await view(o, token)).toMatchObject({ canRepay: false, paymentInfo: { state: "issued", label: "ATM 轉帳", instructions: { bankCode: "031", account: "9900012345678" } } });
    expect((await t.call("get", "/orders", { token })).body[0]).toMatchObject({ canRepay: false, paymentInfo: { state: "issued" } });
    const card = await place();
    await send("notify", sealed({ Status: "MPG03009", Message: "授權失敗", Result: result(card.o) })).expect(200);
    expect(await view(card.o, card.token)).toMatchObject({ canRepay: true, paymentInfo: { state: "failed" } });
  });
  it("更新狀態：未到過付款頁的訂單不查詢；已返回者查詢後入帳；他人不可使用", async () => {
    const { o, token } = await place();
    const calls = gateway((_, b) => queried(b));
    expect((await refresh(o, token).expect(200)).body.paymentInfo.state).toBe("awaiting");
    expect(calls).toHaveLength(0);
    await send("return", paid(o));
    await refresh(o, await tokenFor(t, await createUser())).expect(404);
    expect((await refresh(o, token).expect(200)).body.paymentInfo.state).toBe("paid");
    expect(calls).toHaveLength(1);
  });
  it("取消後的款項顯示退款中，全額退回後為已退款", async () => {
    const { o, token } = await place();
    await send("notify", paid(o));
    await t.call("patch", `/admin/orders/${o.id}/status`, { token: admin, body: { status: "cancelled" } }).expect(200);
    expect((await view(o, token)).paymentInfo.state).toBe("refunding");
    await getDb().update(paymentAttempts).set({ refundedAmount: 1000 }).where(eq(paymentAttempts.orderId, o.id));
    expect((await view(o, token)).paymentInfo.state).toBe("refunded");
  });
});

describe("重複付款", () => {
  const all = (id: string) => getDb().query.paymentAttempts.findMany({ where: eq(paymentAttempts.orderId, id), orderBy: (a, { asc }) => asc(a.createdAt) });
  const repay = (o: Placed, token: string, paymentMethod = "credit") => t.call("post", `/orders/${o.id}/repay`, { token, body: { paymentMethod } });
  const form = (body: { payment: { params: Record<string, string> } }) => Object.fromEntries(new URLSearchParams(decryptTradeInfo(body.payment.params.TradeInfo, keys)));

  it("未送出的付款頁沿用同一組編號，並行與換付款方式也只有一筆", async () => {
    const { o, token } = await place();
    const calls = gateway(() => NOT_FOUND);
    const rs = await Promise.all([repay(o, token), repay(o, token, "atm"), repay(o, token)]);
    for (const r of rs) {
      expect(r.status).toBe(201);
      expect(form(r.body).MerchantOrderNo).toBe(o.merchantTradeNo);
    }
    const last = form((await repay(o, token, "atm").expect(201)).body);
    expect(last).toMatchObject({ VACC: "1", MerchantOrderNo: o.merchantTradeNo });
    expect(await all(o.id)).toHaveLength(1);
    expect(calls).toHaveLength(0);
  });
  it("另一頁已付款：藍新回報編號重複，不視為失敗；退款依實際付款方式", async () => {
    const { o, token, p } = await place();
    await repay(o, token, "atm").expect(201);
    await send("notify", sealed({ Status: "MPG03008", Message: "已存在相同的商店訂單編號", Result: { MerchantID: MID, MerchantOrderNo: o.merchantTradeNo, Amt: 1000 } })).expect(200);
    expect((await attemptOf(o.id)).status).toBe("created");
    // 客人其實在舊的信用卡頁完成付款
    await send("notify", paid(o)).expect(200);
    expect(await attemptOf(o.id)).toMatchObject({ status: "paid", method: "credit" });
    expect(await stock(p.id)).toBe(4);
  });
  it("舊頁先取得 ATM 帳號：不可再開新付款頁，庫存保留到繳費期限", async () => {
    const { o, token } = await place("atm");
    await repay(o, token, "credit").expect(201);
    await send("customer", issued(o));
    const a = await attemptOf(o.id);
    expect(a).toMatchObject({ method: "atm", instructions: { account: "9900012345678" } });
    expect((await order(o.id)).stockHoldExpiresAt!.getTime()).toBe(a.payableUntil!.getTime() + 30 * 60_000);
    gateway((_, b) => queried(b, { TradeStatus: "0", PaymentType: "VACC", PayTime: "", PayInfo: "(031)9900012345678", ExpireDate: `${taipeiDate(1)} 23:59:59` }));
    await repay(o, token).expect(409);
  });
  it("反覆重新付款不能無限延長庫存保留", async () => {
    const { o, token } = await place();
    const start = Date.now() - 80 * 60_000;
    await getDb().update(orders).set({ createdAt: new Date(start), stockHoldExpiresAt: new Date(Date.now() + 60_000) }).where(eq(orders.id, o.id));
    await repay(o, token).expect(201);
    expect((await order(o.id)).stockHoldExpiresAt!.getTime()).toBe(start + 90 * 60_000);
  });

  /** 授權失敗後改用新編號，之後兩組都收到款項 */
  async function paidTwice(price = 1000) {
    const placed = await place("credit", price);
    const { o, token } = placed;
    await send("notify", sealed({ Status: "MPG03009", Message: "授權失敗", Result: result(o) })).expect(200);
    gateway((_, b) => queried(b, { TradeStatus: "2", PayTime: "" }));
    const second = form((await repay(o, token).expect(201)).body).MerchantOrderNo;
    expect(second).not.toBe(o.merchantTradeNo);
    const other = { ...o, merchantTradeNo: second } as Placed;
    await Promise.all([send("notify", paid(o)), send("notify", paid(other)), send("notify", paid(o)), send("notify", paid(other))]);
    return placed;
  }
  it("兩筆都入帳：只扣一次庫存、只有一組後續作業，並標記重複付款", async () => {
    const { o, p } = await paidTwice();
    expect((await all(o.id)).map((a) => a.status)).toEqual(["paid", "paid"]);
    expect(await order(o.id)).toMatchObject({ status: "paid", isPaid: true, reviewReason: "duplicate_payment" });
    expect(await stock(p.id)).toBe(4);
    const jobs = await getDb().query.orderJobs.findMany({ where: (j, { eq }) => eq(j.orderId, o.id) });
    expect(new Set(jobs.map((j) => j.type)).size).toBe(jobs.length);
    expect(jobs.filter((j) => ["invoice", "paid_email"].includes(j.type))).toHaveLength(1);
  });
  it("退回其中一筆後自動結案，訂單仍為已付款；留下操作紀錄", async () => {
    const { o, token } = await paidTwice();
    const current = (await order(o.id)).merchantTradeNo;
    const target = (await all(o.id)).find((a) => a.merchantTradeNo === current)!;
    gateway((path, b) => (path.endsWith("QueryTradeInfo") ? queried(b, { CloseStatus: "0" }) : { Status: "SUCCESS", Message: "", Result: { MerchantOrderNo: b.MerchantOrderNo } }));
    const r = await t.call("post", `/admin/orders/${o.id}/refunds`, { token: admin, body: { attemptId: target.id, amount: 1000, idempotencyKey: randomUUID() } }).expect(201);
    expect(r.body.status).toBe("succeeded");
    expect(await order(o.id)).toMatchObject({ status: "paid", reviewReason: null });
    expect((await t.call("get", `/orders/${o.id}`, { token })).body.paymentInfo.state).toBe("paid");
    const logs = await getDb().query.adminAuditLog.findMany({ where: (l, { eq }) => eq(l.targetId, o.id) });
    expect(logs.some((l) => l.action === "POST /orders/:id/refunds" && l.result === "success")).toBe(true);
  });
  it("同時缺貨又重複付款：退款後仍保留缺貨標記", async () => {
    const { o } = await paidTwice();
    await getDb().update(orderItems).set({ stockDeducted: 0 }).where(eq(orderItems.orderId, o.id));
    gateway((path, b) => (path.endsWith("QueryTradeInfo") ? queried(b, { CloseStatus: "0" }) : { Status: "SUCCESS", Message: "", Result: { MerchantOrderNo: b.MerchantOrderNo } }));
    await t.call("post", `/admin/orders/${o.id}/refunds`, { token: admin, body: { attemptId: (await all(o.id))[0].id, amount: 1000, idempotencyKey: randomUUID() } }).expect(201);
    expect((await order(o.id)).reviewReason).toBe("oversold");
  });
  const DUP = (o: Placed) => sealed({ Status: "MPG03008", Message: "已存在相同的商店訂單編號", Result: { MerchantID: MID, MerchantOrderNo: o.merchantTradeNo, Amt: 1000, TradeNo: "OTHER1" } });
  it.each(["return", "notify"])("編號重複（%s）：原付款頁仍可能付款，不可換新編號", async (via) => {
    const { o, token } = await place();
    await repay(o, token).expect(201);
    await send(via, DUP(o));
    expect(await attemptOf(o.id)).toMatchObject({ status: "created", providerTradeNo: null });
    gateway((_, b) => queried(b, { TradeStatus: "0", PayTime: "" }));
    await repay(o, token).expect(409);
    expect(await all(o.id)).toHaveLength(1);
    await getDb().update(paymentAttempts).set({ lastCheckedAt: null }).where(eq(paymentAttempts.orderId, o.id));
    gateway((_, b) => queried(b, { TradeStatus: "2", PayTime: "" }));
    expect(form((await repay(o, token).expect(201)).body).MerchantOrderNo).not.toBe(o.merchantTradeNo);
  });
  it("編號重複的通知不會讓未付款訂單永久占用庫存", async () => {
    const { o, p } = await place();
    await send("notify", DUP(o)).expect(200);
    await getDb().update(orders).set({ stockHoldExpiresAt: new Date(Date.now() - 60 * 60_000) }).where(eq(orders.id, o.id));
    await age(o.id, 90);
    gateway((_, b) => queried(b, { TradeStatus: "0", PayTime: "" }));
    await t.app.get(OrderExpiryService).run();
    expect((await order(o.id)).status).toBe("cancelled");
    expect(await stock(p.id)).toBe(5);
  });
  it("同一組編號收到第二筆收款：標記一次，不重複入帳", async () => {
    const { o, p } = await place();
    await send("notify", paid(o, { TradeNo: "FIRST1" })).expect(200);
    const again = () => send("notify", paid(o, { TradeNo: "SECOND2" })).expect(200);
    await again();
    expect((await order(o.id)).reviewReason).toBe("second_charge");
    await t.call("post", `/admin/orders/${o.id}/review/resolve`, { token: admin });
    await again();
    expect((await order(o.id)).reviewReason).toBeNull();
    expect((await attemptOf(o.id)).providerTradeNo).toBe("FIRST1");
    expect(await stock(p.id)).toBe(4);
  });
  it("人工確認收款後又有兩筆線上付款：退一筆後仍標記重複", async () => {
    const { o } = await paidTwice();
    await getDb().insert(paymentEvents).values({ provider: "manual", source: "manual", outcome: "paid", summary: { orderId: o.id } });
    gateway((path, b) => (path.endsWith("QueryTradeInfo") ? queried(b, { CloseStatus: "0" }) : { Status: "SUCCESS", Message: "", Result: { MerchantOrderNo: b.MerchantOrderNo } }));
    await t.call("post", `/admin/orders/${o.id}/refunds`, { token: admin, body: { attemptId: (await all(o.id))[0].id, amount: 1000, idempotencyKey: randomUUID() } }).expect(201);
    expect((await order(o.id)).reviewReason).toBe("duplicate_payment");
  });
  it("警示信每件事只寄一次，失敗會重試，且不含客人資料", async () => {
    const { o } = await paidTwice();
    const alerts = t.app.get(PaymentAlertService);
    const mail = vi.spyOn(t.app.get(MailService), "sendMail").mockResolvedValue({ sent: false });
    config.alertEmail = null;
    expect(await alerts.run()).toBe(0);
    expect(mail).not.toHaveBeenCalled();
    config.alertEmail = "owner@example.com";
    expect(await alerts.run()).toBe(0);
    mail.mockClear().mockResolvedValue({ sent: true });
    await Promise.all([alerts.run(), alerts.run()]);
    expect(await alerts.run()).toBe(0);
    const sent = mail.mock.calls.map(([m]) => m.html).join("");
    expect(sent.split(o.id).length - 1).toBe(1);
    expect(sent).toContain("重複付款");
    expect(sent).not.toMatch(new RegExp(`${recipient.recipientPhone}|${recipient.recipientEmail}`));
    config.alertEmail = null;
  });
});

describe("查詢與額度", () => {
  it("多個執行個體同時對帳：同一筆只查一次，且不超過查無額度", async () => {
    const a = await place();
    await age(a.o.id, 25);
    const calls = gateway(() => NOT_FOUND);
    const svc = t.app.get(PaymentTransactionService);
    await Promise.all([svc.reconcileOpen(), svc.reconcileOpen(), svc.reconcileOpen()]);
    expect(calls.filter((c) => c.body.MerchantOrderNo === a.o.merchantTradeNo)).toHaveLength(1);

    await getDb().delete(rateLimits);
    const unknown = await attemptOf((await place()).o.id);
    const burst = gateway(() => NOT_FOUND);
    await Promise.allSettled(Array.from({ length: 25 }, () => provider.queryTrade(unknown)));
    expect(burst).toHaveLength(10);
    expect((await t.call("get", "/admin/payments/summary?month=2026-12", { token: admin })).body.query).toMatchObject({ lockedUntil: null, unknownUsed: 10, unknownMax: 10 });
  });
  it("付款頁失效後查無交易：標為 expired 且不再查詢", async () => {
    const { o, p, token } = await place();
    const calls = gateway(() => NOT_FOUND);
    await t.call("post", `/orders/${o.id}/repay`, { token }).expect(201);
    expect(calls).toHaveLength(0);
    await age(o.id, 40);
    await lapse(o.id);
    await expiry();
    expect(await order(o.id)).toMatchObject({ status: "cancelled" });
    expect(await stock(p.id)).toBe(5);
    expect((await getDb().query.paymentAttempts.findMany({ where: eq(paymentAttempts.orderId, o.id) })).every((a) => a.status === "expired")).toBe(true);
    const before = calls.length;
    await t.app.get(PaymentTransactionService).reconcileOpen();
    expect(calls).toHaveLength(before);
    expect(calls[0].body.CheckValue).toBe(checkValue({ Amt: "1000", MerchantID: MID, MerchantOrderNo: o.merchantTradeNo }, keys));
  });
  it("查無交易達上限或遭鎖定時停止查詢，且不釋出庫存", async () => {
    const { o } = await place();
    const a = await attemptOf(o.id);
    const misses = gateway(() => NOT_FOUND);
    for (let i = 0; i < 10; i++) expect((await provider.queryTrade(a)).state).toBe("not_found");
    await expect(provider.queryTrade(a)).rejects.toThrow("上限");
    expect(misses).toHaveLength(10);
    await age(o.id, 40);
    await lapse(o.id);
    await expiry();
    expect((await order(o.id)).status).toBe("pending");

    await getDb().delete(rateLimits);
    const locked = gateway(() => ({ Status: "TRA10071", Message: "鎖定", Result: [] }));
    await expect(provider.queryTrade(a)).rejects.toThrow("TRA10071");
    await expect(provider.queryTrade(a)).rejects.toThrow("上限");
    expect(locked).toHaveLength(1);
  });
  it("查無額度用完時：已知交易仍可查詢；排隊中的不計次數，也不提早轉人工", async () => {
    const known = await place();
    await send("return", paid(known.o));
    const { o, token } = await place();
    gateway(() => NOT_FOUND);
    const a = await attemptOf(o.id);
    for (let i = 0; i < 10; i++) await provider.queryTrade(a);
    await age(o.id, 25);
    await t.call("post", `/orders/${o.id}/repay`, { token }).expect(409);
    expect((await attemptOf(o.id)).checkCount).toBe(0);
    await age(o.id, 60);
    await getDb().update(orders).set({ stockHoldExpiresAt: new Date(Date.now() - 30 * 3600_000) }).where(eq(orders.id, o.id));
    await getDb().update(paymentAttempts).set({ lastCheckedAt: null }).where(eq(paymentAttempts.orderId, o.id));
    await expiry();
    expect(await order(o.id)).toMatchObject({ status: "pending", reviewReason: null });
    gateway((_, b) => queried(b));
    expect((await provider.queryTrade(await attemptOf(known.o.id))).state).toBe("paid");
  });
  it("不沿用編號時：未送出的付款頁有上限，並行重新付款只成立一筆", async () => {
    cfg().reuseOrderNo = false;
    const { o, token } = await place();
    const calls = gateway(() => NOT_FOUND);
    const again = () => t.call("post", `/orders/${o.id}/repay`, { token });
    expect((await Promise.all([again(), again()])).map((r) => r.status).sort()).toEqual([201, 409]);
    await again().expect(201);
    const before = calls.length;
    expect((await again().expect(409)).body.message).toContain("付款頁");
    expect(calls).toHaveLength(before);
  });
  it.each<[string, (b: Record<string, string>) => object | Error]>([
    ["逾時", () => new Error("timeout")],
    ["待銀行確認", (b) => queried(b, { TradeStatus: "0", OrderStatus: "9" })],
    ["簽章不符", (b) => { const r = queried(b); r.Result.Amt = 999; return r; }],
    ["未知狀態", (b) => queried(b, { TradeStatus: "8" })],
    ["已退款但沒有收款紀錄", (b) => queried(b, { TradeStatus: "6" })],
  ])("結果不明（%s）：不可重新付款，也不取消訂單", async (_, reply) => {
    const { o, token } = await place();
    gateway((_p, b) => reply(b));
    await send("return", sealed({ Status: "SUCCESS", Message: "", Result: result(o) }));
    await t.call("post", `/orders/${o.id}/repay`, { token }).expect(409);
    await age(o.id, 40);
    await lapse(o.id);
    await expiry();
    expect(await order(o.id)).toMatchObject({ status: "pending", isPaid: false });
  });
  it("通知遺失：自動對帳補入帳並記錄請款狀態", async () => {
    const { o } = await place();
    await age(o.id, 25);
    gateway((_, b) => queried(b, { CloseStatus: "1" }));
    await t.app.get(PaymentTransactionService).reconcileOpen();
    expect((await order(o.id)).status).toBe("paid");
    expect((await attemptOf(o.id)).settlement).toMatchObject({ capture: "requested", refund: "none", refundable: 1000, fundDate: "2026-12-25", voided: false });
  });
  it("同一會員每小時重新付款次數有限", async () => {
    const { o, token } = await place();
    gateway(() => NOT_FOUND);
    for (let i = 0; i < 5; i++) await t.call("post", `/orders/${o.id}/repay`, { token }).expect(201);
    await t.call("post", `/orders/${o.id}/repay`, { token }).expect(429);
  });
});

describe("信用卡退款", () => {
  const CLOSE = "/API/CreditCard/Close";
  const CANCEL = "/API/CreditCard/Cancel";
  async function paidOrder(method = "credit") {
    const { o, p } = await place(method);
    await send("notify", paid(o, method === "atm" ? { PaymentType: "VACC" } : {})).expect(200);
    return { o, p, attempt: await attemptOf(o.id) };
  }
  const ask = (o: Placed, attemptId: string, amount: number) => t.call("post", `/admin/orders/${o.id}/refunds`, { token: admin, body: { attemptId, amount, idempotencyKey: randomUUID() } });
  const reply = (b: Record<string, string>, Status = "SUCCESS") => ({ Status, Message: "", Result: { MerchantID: MID, Amt: b.Amt, MerchantOrderNo: b.MerchantOrderNo, TradeNo: b.TradeNo } });
  const flow = (capture: string, on: (path: string, b: Record<string, string>) => object | Error = (_, b) => reply(b)) =>
    gateway((path, b) => (path.endsWith("QueryTradeInfo") ? queried(b, { CloseStatus: capture }) : on(path, b)));

  it("未請款：全額取消授權即完成", async () => {
    const { o, attempt } = await paidOrder();
    const calls = flow("0");
    expect((await ask(o, attempt.id, 1000).expect(201)).body.status).toBe("succeeded");
    expect(calls.map((c) => c.path).slice(1)).toEqual([CANCEL]);
    expect(calls[1].body).toMatchObject({ Version: "1.0", Amt: "1000", IndexType: "1", MerchantOrderNo: o.merchantTradeNo });
    expect(calls[1].body).not.toHaveProperty("TradeNo");
    expect((await attemptOf(o.id)).refundedAmount).toBe(1000);
  });
  const ship = (id: string, status = "shipped") => t.call("patch", `/admin/orders/${id}/status`, { token: admin, body: { status } });
  it("全額退款後不可出貨或完成，只能取消；取消後回補庫存", async () => {
    const { o, attempt, p } = await paidOrder();
    flow("0");
    await ask(o, attempt.id, 1000).expect(201);
    for (const status of ["shipped", "completed"]) expect((await ship(o.id, status).expect(409)).body.message).toContain("退款");
    expect(await stock(p.id)).toBe(4);
    await ship(o.id, "cancelled").expect(200);
    expect(await stock(p.id)).toBe(5);
    expect(await order(o.id)).toMatchObject({ status: "cancelled", reviewReason: null });
  });
  it("全額退款結果未定時不可出貨；部分退款或退款失敗仍可出貨", async () => {
    const pending = await paidOrder();
    flow("3");
    expect((await ask(pending.o, pending.attempt.id, 1000).expect(201)).body.status).toBe("submitted");
    await ship(pending.o.id).expect(409);
    const part = await paidOrder();
    await ask(part.o, part.attempt.id, 400).expect(201);
    await ship(part.o.id).expect(200);
    const failed = await paidOrder();
    flow("1");
    expect((await ask(failed.o, failed.attempt.id, 300).expect(201)).body.status).toBe("failed");
    await ship(failed.o.id).expect(200);
  });
  it("全額退款後，重試中的物流作業不可再建立物流單", async () => {
    const { o, attempt } = await paidOrder();
    const create = vi.spyOn(t.app.get(EcpayLogisticsService), "createLogisticsOrder").mockResolvedValue({ logisticsId: "L1", logisticsNo: "N1", logisticsValidationNo: "" });
    vi.spyOn(t.app.get(EcpayLogisticsService), "findByOrder").mockResolvedValue(null);
    flow("0");
    await ask(o, attempt.id, 1000).expect(201);
    const jobs = t.app.get(OrderJobsService);
    await getDb().delete(orderJobs).where(eq(orderJobs.orderId, o.id));
    await jobs.enqueue(getDb(), o.id, "logistics");
    await jobs.drain();
    expect(create).not.toHaveBeenCalled();
    expect((await order(o.id)).logisticsId).toBeNull();
  });
  it("同時有人工收款時，退掉線上付款後仍可出貨", async () => {
    const { o, attempt } = await paidOrder();
    await getDb().insert(paymentEvents).values({ provider: "manual", source: "manual", outcome: "paid", summary: { orderId: o.id } });
    flow("0");
    await ask(o, attempt.id, 1000).expect(201);
    await ship(o.id).expect(200);
  });
  it("等待請款：先取消請款再取消授權；部分退款不送出", async () => {
    const { o, attempt } = await paidOrder();
    const calls = flow("1");
    const part = await ask(o, attempt.id, 300).expect(201);
    expect(part.body).toMatchObject({ status: "failed", note: expect.stringContaining("9 點") });
    expect(calls).toHaveLength(1);
    expect((await ask(o, attempt.id, 1000).expect(201)).body.status).toBe("succeeded");
    expect(calls.slice(2).map((c) => [c.path, c.body.CloseType, c.body.Cancel])).toEqual([[CLOSE, "1", "1"], [CANCEL, undefined, undefined]]);
  });
  it("取消請款後取消授權失敗：轉人工確認，不當作未處理", async () => {
    const { o, attempt } = await paidOrder();
    flow("1", (path, b) => reply(b, path === CANCEL ? "TRA10050" : "SUCCESS"));
    expect((await ask(o, attempt.id, 1000).expect(201)).body.status).toBe("unknown");
  });
  it("已請款：受理後待銀行完成，確認餘額相符才算成功", async () => {
    const { o, attempt } = await paidOrder();
    const calls = flow("3");
    const r = (await ask(o, attempt.id, 400).expect(201)).body;
    expect(r.status).toBe("submitted");
    expect(calls[1]).toMatchObject({ path: CLOSE, body: { Version: "1.1", CloseType: "2", Amt: "400" } });
    expect((await attemptOf(o.id)).refundedAmount).toBe(0);
    await ask(o, attempt.id, 100).expect(409); // 前一筆尚未完成

    const sync = () => t.call("post", `/admin/refunds/${r.id}/sync`, { token: admin }).expect(201);
    const states = [{ BackStatus: "2" }, { BackStatus: "3", BackBalance: "1000" }, { BackStatus: "3", BackBalance: "600" }];
    const seen: string[] = [];
    for (const s of states) {
      gateway((_, b) => queried(b, s));
      seen.push((await sync()).body.status);
    }
    expect(seen).toEqual(["submitted", "submitted", "succeeded"]);
    expect((await attemptOf(o.id)).refundedAmount).toBe(400);
    await t.call("post", `/admin/refunds/${r.id}/sync`, { token: admin }).expect(409);
  });
  it("逾時為結果不明且不重送；查詢確認已受理後可繼續追蹤", async () => {
    const { o, attempt } = await paidOrder();
    const calls = flow("3", () => new Error("timeout"));
    const r = (await ask(o, attempt.id, 1000).expect(201)).body;
    expect(r.status).toBe("unknown");
    expect(calls.filter((c) => c.path === CLOSE)).toHaveLength(1);
    const later = gateway((_, b) => queried(b, { TradeStatus: "6", BackStatus: "1" }));
    expect((await t.call("post", `/admin/refunds/${r.id}/sync`, { token: admin }).expect(201)).body.status).toBe("submitted");
    gateway((_, b) => queried(b, { TradeStatus: "6", BackStatus: "3", BackBalance: "0" }));
    await getDb().update(refunds).set({ updatedAt: new Date(Date.now() - 7 * 3600_000) }).where(eq(refunds.id, r.id));
    await t.app.get(RefundService).syncSubmitted();
    expect((await getDb().query.refunds.findFirst({ where: eq(refunds.id, r.id) }))!.status).toBe("succeeded");
    expect(later.every((c) => c.path.endsWith("QueryTradeInfo"))).toBe(true);
  });
  it("送出後程式中斷：轉為結果不明，可查詢或登錄", async () => {
    const { o, attempt } = await paidOrder();
    flow("3");
    const r = (await ask(o, attempt.id, 1000).expect(201)).body;
    const stuck = (minutes: number) => getDb().update(refunds).set({ status: "processing", updatedAt: new Date(Date.now() - minutes * 60_000) }).where(eq(refunds.id, r.id));
    await stuck(1);
    await t.call("post", `/admin/refunds/${r.id}/resolve`, { token: admin, body: { succeeded: true } }).expect(409);
    await stuck(6);
    gateway((_, b) => queried(b, { TradeStatus: "6", BackStatus: "3", BackBalance: "0" }));
    expect((await t.call("post", `/admin/refunds/${r.id}/sync`, { token: admin }).expect(201)).body.status).toBe("succeeded");
    expect((await attemptOf(o.id)).refundedAmount).toBe(1000);
  });
  it("全額退款與付款通知重送並行時不會死結", async () => {
    for (let i = 0; i < 5; i++) {
      const { o, attempt } = await paidOrder();
      await getDb().update(orders).set({ reviewReason: "duplicate_payment" }).where(eq(orders.id, o.id));
      flow("0");
      const again = paid(o);
      const [refunded, ...notified] = await Promise.all([ask(o, attempt.id, 1000), ...Array.from({ length: 6 }, () => send("notify", again))]);
      expect(refunded.body.status).toBe("succeeded");
      expect(notified.every((n) => n.status === 200)).toBe(true);
      expect(await order(o.id)).toMatchObject({ reviewReason: null });
    }
  });
  it("明確拒絕為失敗並釋出額度；未列出的代碼視為不明", async () => {
    const { o, attempt } = await paidOrder();
    flow("3", (_, b) => reply(b, "TRA20028"));
    expect((await ask(o, attempt.id, 1000).expect(201)).body).toMatchObject({ status: "failed", note: "藍新回應 TRA20028" });
    flow("3", (_, b) => reply(b, "TRA20027"));
    expect((await ask(o, attempt.id, 1000).expect(201)).body.status).toBe("unknown");
  });
  it("查詢失敗時不送出退款；開關關閉或 ATM 一律人工", async () => {
    const { o, attempt } = await paidOrder();
    const calls = gateway(() => new Error("down"));
    expect((await ask(o, attempt.id, 1000).expect(201)).body.status).toBe("failed");
    expect(calls).toHaveLength(1);
    cfg().refundApi = false;
    expect((await ask(o, attempt.id, 1000).expect(201)).body.status).toBe("manual_required");
    cfg().refundApi = true;
    const atm = await paidOrder("atm");
    expect((await ask(atm.o, atm.attempt.id, 1000).expect(201)).body.status).toBe("manual_required");
    expect(calls).toHaveLength(1);
  });
});

describe("後台對帳", () => {
  const list = async (view: string) => (await t.call("get", `/admin/payments?view=${view}`, { token: admin }).expect(200)).body.items as { id: string; mismatch: boolean; methodLabel: string; settlement: object; status: string }[];
  async function paidWith(over: Record<string, unknown>) {
    const { o } = await place();
    await send("notify", paid(o)).expect(200);
    const attempt = await attemptOf(o.id);
    gateway((_, b) => queried(b, over));
    await t.call("post", `/admin/payments/${attempt.id}/reconcile`, { token: admin }).expect(201);
    return { o, id: attempt.id };
  }
  it("收款、請款與退款分開呈現；供應商狀態不一致列入待處理", async () => {
    const ok = await paidWith({});
    const waiting = await paidWith({ CloseStatus: "1" });
    const outside = await paidWith({ BackStatus: "3", BackBalance: "400" });
    const voided = await paidWith({ TradeStatus: "3" });
    const ids = async (view: string) => (await list(view)).map((r) => r.id);
    expect(await ids("paid")).toEqual(expect.arrayContaining([ok.id, waiting.id, outside.id, voided.id]));
    expect(await ids("capture")).toContain(waiting.id);
    expect(await ids("capture")).not.toContain(ok.id);
    const attention = await ids("attention");
    expect(attention).toEqual(expect.arrayContaining([outside.id, voided.id]));
    expect(attention).not.toContain(ok.id);
    // 訂單仍為已付款，不因請退款狀態而改變出貨狀態
    expect((await order(outside.o.id)).status).toBe("paid");
  });
  it("月報依台北時間與供應商彙總", async () => {
    const summary = async () => (await t.call("get", "/admin/payments/summary?month=2026-12", { token: admin }).expect(200)).body.providers.find((p: { provider: string }) => p.provider === "newebpay");
    const before = await summary();
    await paidWith({ CloseStatus: "1" });
    const after = await summary();
    expect(after.received - before.received).toBe(1000);
    expect(after.awaitingCapture - before.awaitingCapture).toBe(1000);
    await t.call("get", "/admin/payments/summary?month=2026-13", { token: admin }).expect(400);
    await t.call("get", "/admin/payments?view=drop", { token: admin }).expect(400);
  });
  it("請款：只在未請款時送出一次", async () => {
    const { id } = await paidWith({ CloseStatus: "0" });
    const capture = async () => (await t.call("post", `/admin/payments/${id}/capture`, { token: admin }).expect(201)).body.state;
    let status = "0";
    const calls = gateway((path, b) => {
      if (path.endsWith("QueryTradeInfo")) return queried(b, { CloseStatus: status });
      status = "1";
      return { Status: "SUCCESS", Message: "", Result: { MerchantOrderNo: b.MerchantOrderNo } };
    });
    expect(await capture()).toBe("submitted");
    expect(await capture()).toBe("failed");
    expect(calls.filter((c) => c.path.endsWith("Close")).map((c) => [c.body.CloseType, c.body.Cancel, c.body.Amt])).toEqual([["1", undefined, "1000"]]);
  });
  it("背景同步取得完整撥款資料後停止查詢", async () => {
    const { id } = await paidWith({ CloseStatus: "1", FundTime: "0000-00-00" });
    const stale = () => getDb().update(paymentAttempts).set({ lastCheckedAt: new Date(Date.now() - 30 * 3600_000) }).where(eq(paymentAttempts.id, id));
    const no = (await getDb().query.paymentAttempts.findFirst({ where: eq(paymentAttempts.id, id) }))!.merchantTradeNo;
    const calls = gateway((_, b) => queried(b));
    for (let i = 0; i < 2; i++) {
      await stale();
      await t.app.get(RefundService).syncSettlements();
    }
    expect(calls.filter((c) => c.body.MerchantOrderNo === no)).toHaveLength(1);
  });
});
