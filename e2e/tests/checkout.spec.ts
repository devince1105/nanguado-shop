import type { BrowserContext, Page } from "@playwright/test";
import { getDb, orders, paymentAttempts, products } from "@repo/db";
import { EcpayService } from "@repo/ecpay";
import { desc, eq } from "drizzle-orm";
import { API, BUYER } from "../env";
import { expect, login, test } from "./helpers";

// 綠界官方文件公開的測試商店
const sign = (params: Record<string, string>) => ({
  ...params,
  CheckMacValue: new EcpayService({ hashKey: "5294y06JbISpM5x9", hashIV: "v77hoKGq4kWxNNIS" }).generateCheckMacValue(params, "sha256"),
});
const stockOf = async (slug: string) => (await getDb().query.products.findFirst({ where: eq(products.slug, slug) }))!.stock;
const latestOrder = async () => (await getDb().query.orders.findFirst({ orderBy: desc(orders.createdAt) }))!;

/** 以假頁面取代綠界：地圖頁把選好的門市 POST 回 API，收銀台只顯示文字 */
async function fakeEcpay(context: BrowserContext) {
  const payments: URLSearchParams[] = [];
  await context.route("https://logistics-stage.ecpay.com.tw/**", (route) => {
    const sent = new URLSearchParams(route.request().postData() ?? "");
    const fields = { MerchantID: sent.get("MerchantID") ?? "", LogisticsSubType: sent.get("LogisticsSubType") ?? "", CVSStoreID: "131386", CVSStoreName: "測試門市", CVSAddress: "台北市門市路 2 號" };
    const inputs = Object.entries(fields).map(([k, v]) => `<input name="${k}" value="${v}">`).join("");
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<form method="post" action="${sent.get("ServerReplyURL")}">${inputs}</form><script>document.forms[0].submit()</script>` });
  });
  await context.route("https://payment-stage.ecpay.com.tw/**", (route) => {
    payments.push(new URLSearchParams(route.request().postData() ?? ""));
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: "<h1>測試收銀台</h1>" });
  });
  return payments;
}

async function toCheckout(page: Page, slug: string) {
  await login(page, BUYER, `/products/${slug}`);
  await page.getByRole("button", { name: "立即購買" }).first().click();
  await page.waitForURL(/\/(cart|checkout)/);
  if (!page.url().includes("/checkout")) await page.goto("/checkout");
  await expect(page.getByRole("heading", { name: "結帳" })).toBeVisible();
}

async function pickStore(page: Page) {
  await page.getByText("超商取貨", { exact: true }).click();
  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: /選擇超商門市/ }).click();
  await popup;
  await expect(page.getByText("測試門市 (131386)")).toBeVisible();
}

test("超商取貨、線上付款：選門市 → 付款 → 通知 → 訂單成立", async ({ page, context, request }) => {
  const payments = await fakeEcpay(context);
  const before = await stockOf("e2e-bag");
  await toCheckout(page, "e2e-bag");
  await pickStore(page);
  await page.getByRole("button", { name: "確認付款" }).click();
  await expect(page.getByRole("heading", { name: "測試收銀台" })).toBeVisible();

  const order = await latestOrder();
  expect(order).toMatchObject({ status: "pending", isPaid: false, totalAmount: 1200, cvsStoreId: "131386" });
  expect(payments[0].get("TotalAmount")).toBe("1200");

  const tradeNo = payments[0].get("MerchantTradeNo")!;
  const paid = { MerchantID: "2000132", MerchantTradeNo: tradeNo, RtnCode: "1", RtnMsg: "交易成功", TradeNo: "2612150000000001", TradeAmt: "1200", PaymentDate: "2026/12/15 10:00:00", PaymentType: "Credit_CreditCard", SimulatePaid: "0" };
  const notify = async (form: Record<string, string>) => (await request.post(`${API}/api/v1/ecpay/callback`, { form })).text();

  // 偽造簽章與竄改金額都不會讓訂單變成已付款
  expect(await notify({ ...paid, CheckMacValue: "0".repeat(64) })).not.toBe("1|OK");
  await notify(sign({ ...paid, TradeAmt: "1" }));
  expect((await latestOrder()).isPaid).toBe(false);

  expect(await notify(sign(paid))).toBe("1|OK");
  expect(await notify(sign(paid))).toBe("1|OK");
  expect(await latestOrder()).toMatchObject({ status: "paid", isPaid: true });
  expect(await stockOf("e2e-bag")).toBe(before - 1);

  await page.goto(`/orders/${order.id}/success`);
  await expect(page.getByText("已付款").first()).toBeVisible();
});

test("超商貨到付款", async ({ page, context }) => {
  await fakeEcpay(context);
  await toCheckout(page, "e2e-mug");
  await pickStore(page);
  await page.getByText("超商貨到付款", { exact: true }).click();
  const created = page.waitForResponse((r) => r.url() === `${API}/api/v1/orders` && r.request().method() === "POST");
  await page.getByRole("button", { name: "確認付款" }).click();
  const res = await created;
  expect(res.status(), await res.text()).toBe(201);
  await page.waitForURL(/\/orders\/.+\/success/);
  const order = await latestOrder();
  expect(order).toMatchObject({ shippingType: "cvs", totalAmount: 360, isPaid: false });
  const attempts = await getDb().query.paymentAttempts.findMany({ where: eq(paymentAttempts.orderId, order.id) });
  expect(attempts).toMatchObject([{ provider: "cod", amount: 360, status: "created" }]);
});

test("他人無法查看訂單", async ({ request }) => {
  const res = await request.get(`${API}/api/v1/orders/${(await latestOrder()).id}`);
  expect([401, 403, 404]).toContain(res.status());
});
