import { Logger } from "@nestjs/common";
import { getDb, orders, type Order } from "@repo/db";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AppLogger } from "../src/common/app-logger";
import { redact } from "../src/common/redact";
import { APP_CONFIG, type AppConfig } from "../src/config/app-config";
import { EcpayInvoiceService } from "../src/ecpay/ecpay-invoice.service";
import { EcpayLogisticsService } from "../src/ecpay/ecpay-logistics.service";
import { MailService } from "../src/mail/mail.service";
import { OrdersService } from "../src/orders/orders.service";
import { createApp, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => void (t = await createApp()));
afterAll(() => t.close());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** 擷取實際寫出的 log */
const capture = () => {
  const out: string[] = [];
  for (const stream of [process.stdout, process.stderr]) vi.spyOn(stream, "write").mockImplementation((s) => (out.push(String(s)), true));
  return () => out.join("");
};
const PII = { name: "王大明", phone: "0987654321", email: "real.person@mail.tw", address: "高雄市真實路 9 號" };

describe("遮罩", () => {
  it.each([
    [`寄給 ${PII.email}`, PII.email],
    [`電話 ${PII.phone} 或 0987-654-321`, "0987"],
    ["postgresql://u:pw123@host/db", "pw123"],
    ["Authorization: Bearer abc.def", "abc.def"],
    ["eyJhbGciOiJI.eyJzdWIiOiIx.sig", "eyJ"],
  ])("%s", (text, secret) => expect(redact(text)).not.toContain(secret));
  it("物件依欄位名稱遮罩", () => {
    const s = JSON.stringify(redact({ user: { ...PII, password: "p", code: "123456" }, orderId: "o1", status: 500 }));
    for (const v of [...Object.values(PII), "123456"]) expect(s).not.toContain(v);
    expect(s).toContain("o1");
  });
  it("保留訂單編號與堆疊位置", () => {
    expect(redact("付款 NGD17973046516040985 成功")).toBe("付款 NGD17973046516040985 成功");
    expect(redact("at x (/a/node_modules/.pnpm/@nestjs+core@11.1.27_abc/index.js:1:2)")).toContain("core@11.1.27_abc/index.js:1:2");
  });
  it("SQL 錯誤不會寫出參數", async () => {
    const err = await getDb().execute(sql`SELECT ${PII.name}::int, ${PII.address}::text`).catch((e) => e);
    expect(String(err.message) + String(err.cause?.message)).toContain(PII.name);
    const read = capture();
    new AppLogger().error(err);
    new AppLogger().error("失敗", err.stack);
    const out = read();
    expect(out).toContain("Failed query");
    expect(out).not.toContain(PII.address);
  });
});

it("每個回應都有請求編號，且不採用外部傳入的值", async () => {
  const res = await t.call("get", "/settings").set("X-Request-Id", "forged");
  expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
});

it("寄信成功或失敗都不記錄收件人", async () => {
  vi.stubEnv("RESEND_API_KEY", "re_test_0000000000");
  // 直接檢查服務傳給 logger 的原始內容，不依賴後續遮罩
  const raw: unknown[] = [];
  const record = (...args: unknown[]) => void raw.push(...args);
  Logger.overrideLogger({ log: record, error: record, warn: record });
  const mail = new MailService();
  for (const res of [new Response("{}"), new Response(JSON.stringify({ name: "validation_error", message: `Invalid ${PII.email}` }), { status: 422 })]) {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(res));
    await mail.sendMail({ to: PII.email, subject: "測試", html: "內容 654321" });
  }
  Logger.overrideLogger(false);
  const out = raw.map(String).join("\n");
  expect(out).toContain("validation_error");
  expect(out).not.toContain(PII.email);
  expect(out).not.toContain("654321");
});

describe("外部服務", () => {
  const order = (over: Partial<Order> = {}) =>
    ({ id: "o", merchantTradeNo: "NGD1", totalAmount: 100, recipientName: PII.name, recipientPhone: PII.phone, recipientEmail: PII.email, recipientAddress: PII.address, invoiceType: "carrier", carrierType: "mobile", carrierNum: "/REAL-99", cvsStoreId: "131386", ...over }) as Order;
  const serviceWith = <T>(Service: new (c: AppConfig) => T, kind: "invoice" | "logistics", mode: "sandbox" | "production") => {
    const base = t.app.get<AppConfig>(APP_CONFIG);
    const cfg = { enabled: true as const, mode, merchantId: "1", hashKey: "0123456789abcdef", hashIV: "0123456789abcdef", baseUrl: "https://ecpay.invalid" };
    return new Service({ ...base, ecpay: { ...base.ecpay, [kind]: cfg } });
  };
  const send = async (mode: "sandbox" | "production") => {
    vi.stubEnv("LOGISTICS_SENDER_NAME", "寄件人");
    vi.stubEnv("LOGISTICS_SENDER_PHONE", "0911111111");
    const fetched = vi.fn().mockImplementation(async () => new Response("0|x"));
    vi.stubGlobal("fetch", fetched);
    const invoices = serviceWith(EcpayInvoiceService, "invoice", mode);
    const call = vi.spyOn(invoices as never, "call" as never).mockResolvedValue({ rtnCode: 0, message: "" } as never);
    await invoices.issueInvoice(order(), []);
    await serviceWith(EcpayLogisticsService, "logistics", mode).createLogisticsOrder(order(), [], "N").catch(() => undefined);
    return JSON.stringify(call.mock.calls) + decodeURIComponent(fetched.mock.calls[0][1].body);
  };
  it("沙箱不送出真實客人資料", async () => {
    const sent = await send("sandbox");
    for (const v of [...Object.values(PII), "/REAL-99"]) expect(sent).not.toContain(v);
    expect(sent).toContain("131386");
  });
  it("正式環境送出訂單上的資料", async () => {
    const sent = await send("production");
    for (const v of [PII.name, PII.phone, PII.email, "/REAL-99"]) expect(sent).toContain(v);
  });
  it("作廢發票：前次已成功但未收到回應時，重試可完成", async () => {
    const [row] = await getDb()
      .insert(orders)
      .values({ merchantTradeNo: `V${Date.now()}`, totalAmount: 1, recipientName: "a", recipientPhone: "0912345678", recipientEmail: "a@example.com", recipientAddress: "x", invoiceStatus: "issued", invoiceNo: "AB12345678", invoiceDate: "2026-12-15" })
      .returning();
    const invoices = t.app.get(EcpayInvoiceService);
    vi.spyOn(invoices, "voidInvoice").mockResolvedValue({ success: false, rtnCode: 5070453, message: "已作廢" });
    const find = vi.spyOn(invoices, "findByOrder").mockResolvedValue({ success: true, rtnCode: 1, message: "", voided: false });
    await expect(t.app.get(OrdersService).voidInvoice(row.id)).rejects.toThrow("作廢失敗");
    find.mockResolvedValue({ success: true, rtnCode: 1, message: "", voided: true });
    expect((await t.app.get(OrdersService).voidInvoice(row.id)).invoiceStatus).toBe("voided");
  });
});
