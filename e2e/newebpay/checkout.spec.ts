import type { APIRequestContext, BrowserContext, Page } from "@playwright/test";
import { getDb, orders } from "@repo/db";
import { desc } from "drizzle-orm";
import { decryptTradeInfo, encryptTradeInfo, tradeSha } from "../../apps/api/src/payments/newebpay-crypto";
import { API, BUYER, NEWEBPAY, WEB } from "../env";
import { expect, login, test } from "../tests/helpers";

const latestOrder = async () => (await getDb().query.orders.findFirst({ orderBy: desc(orders.createdAt) }))!;
const seal = (Result: object, Status = "SUCCESS") => {
  const TradeInfo = encryptTradeInfo(JSON.stringify({ Status, Message: "測試", Result }), NEWEBPAY);
  return { Status, MerchantID: NEWEBPAY.merchantId, Version: "2.3", TradeInfo, TradeSha: tradeSha(TradeInfo, NEWEBPAY) };
};
const base = (f: Record<string, string>) => ({ MerchantID: NEWEBPAY.merchantId, MerchantOrderNo: f.MerchantOrderNo, Amt: Number(f.Amt), TradeNo: `N${f.MerchantOrderNo}`.slice(0, 20) });
const paid = (f: Record<string, string>, type: string) => seal({ ...base(f), PaymentType: type, PayTime: "2026-12-15 10:00:00" });

/** 以假頁面取代藍新付款頁：付款後由瀏覽器 POST 回 ReturnURL 或 CustomerURL */
async function fakeGateway(context: BrowserContext) {
  const sent: Record<string, string>[] = [];
  await context.route("https://ccore.newebpay.com/**", (route) => {
    const outer = new URLSearchParams(route.request().postData() ?? "");
    const f = Object.fromEntries(new URLSearchParams(decryptTradeInfo(outer.get("TradeInfo")!, NEWEBPAY)));
    sent.push(f);
    const reply = f.VACC
      ? seal({ ...base(f), PaymentType: "VACC", BankCode: "031", CodeNo: "9900012345678", ExpireDate: f.ExpireDate.replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3"), ExpireTime: "23:59:59" })
      : paid(f, "CREDIT");
    const inputs = Object.entries(reply).map(([k, v]) => `<input type="hidden" name="${k}" value="${v}">`).join("");
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<h1>測試付款頁</h1><a href="${f.ClientBackURL}">返回商店</a><form method="post" action="${f.CustomerURL ?? f.ReturnURL}">${inputs}<button>完成</button></form>`,
    });
  });
  return sent;
}

async function order(page: Page, slug: string, method?: string) {
  await login(page, BUYER, `/products/${slug}`);
  await page.getByRole("button", { name: "立即購買" }).first().click();
  await page.waitForURL(/\/(cart|checkout)/);
  if (!page.url().includes("/checkout")) await page.goto("/checkout");
  await page.getByPlaceholder("王小明").waitFor();
  await page.getByPlaceholder(/市|路|地址/).first().fill("台北市測試路 1 號");
  if (method) await page.getByText(method, { exact: true }).click();
  await page.getByRole("button", { name: "確認付款" }).click();
  await expect(page.getByRole("heading", { name: "測試付款頁" })).toBeVisible();
}
const notify = (request: APIRequestContext, form: Record<string, string>) => request.post(`${API}/api/v1/payments/newebpay/notify`, { form });

test("信用卡：返回商店不會視為已付款，收到通知後頁面自動更新", async ({ page, context, request }) => {
  const sent = await fakeGateway(context);
  await order(page, "e2e-bag");
  expect(sent[0]).toMatchObject({ CREDIT: "1", Amt: "1200" });
  await page.getByRole("button", { name: "完成" }).click();
  await page.waitForURL(`${WEB}/orders/*/success`);
  await expect(page.getByRole("heading", { name: "付款結果確認中" })).toBeVisible();
  expect(await latestOrder()).toMatchObject({ status: "pending", isPaid: false });

  const forged = { ...paid(sent[0], "CREDIT"), TradeSha: "0".repeat(64) };
  expect((await notify(request, forged)).status()).toBe(400);
  expect((await notify(request, paid(sent[0], "CREDIT"))).status()).toBe(200);
  await expect(page.getByRole("heading", { name: "付款成功！" })).toBeVisible();
  expect(await latestOrder()).toMatchObject({ status: "paid", isPaid: true });
});

test("手機版 ATM：取號 → 顯示繳費資訊 → 入帳", async ({ page, context, request }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const sent = await fakeGateway(context);
  await order(page, "e2e-mug", "ATM 轉帳");
  expect(sent[0]).toMatchObject({ VACC: "1" });
  expect(sent[0].CREDIT).toBeUndefined();
  await page.getByRole("button", { name: "完成" }).click();
  await expect(page.getByRole("heading", { name: "請完成繳費" })).toBeVisible();
  const info = page.getByRole("region", { name: "繳費資訊" });
  await expect(info).toContainText("9900012345678");
  await expect(info).toContainText("031");
  await expect(page.getByRole("button", { name: "前往付款" })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: "test-results/atm-mobile.png", fullPage: true });

  await page.goto("/member/orders");
  await expect(page.getByText("待繳費").first()).toBeVisible();
  await page.getByRole("link", { name: "繳費資訊" }).first().click();
  await expect(info).toBeVisible();
  expect((await notify(request, paid(sent[0], "VACC"))).status()).toBe(200);
  await page.reload();
  await expect(page.getByRole("heading", { name: "付款成功！" })).toBeVisible();
});

test("付款失敗：說明未收款，並可改用其他方式", async ({ page, context, request }) => {
  const sent = await fakeGateway(context);
  await order(page, "e2e-card");
  expect((await notify(request, seal({ ...base(sent[0]), PaymentType: "CREDIT" }, "MPG03009"))).status()).toBe(200);
  await page.getByRole("link", { name: "返回商店" }).click();
  await expect(page.getByRole("heading", { name: "付款未完成" })).toBeVisible();
  await expect(page.getByText("ATM 轉帳")).toBeVisible();
  await expect(page.getByRole("button", { name: "前往付款" })).toBeEnabled();
  await page.screenshot({ path: "test-results/failed-desktop.png", fullPage: true });
});
