import type { BrowserContext } from "@playwright/test";
import { getDb, orders } from "@repo/db";
import { desc } from "drizzle-orm";
import { decryptTradeInfo, encryptTradeInfo, tradeSha } from "../../apps/api/src/payments/newebpay-crypto";
import { API, NEWEBPAY } from "../env";
import { checkout, expect, LIVE_API, test } from "./helpers";

const ECPAY = process.env.LIVE_PROVIDER === "ecpay";
const latest = async () => (await getDb().query.orders.findFirst({ orderBy: desc(orders.createdAt) }))!;

/** 門市地圖以假頁面取代，選好後 POST 回 API */
const fakeMap = (context: BrowserContext) =>
  context.route("https://logistics-stage.ecpay.com.tw/**", (route) => {
    const sent = new URLSearchParams(route.request().postData() ?? "");
    const fields = { MerchantID: sent.get("MerchantID") ?? "", LogisticsSubType: sent.get("LogisticsSubType") ?? "", CVSStoreID: "131386", CVSStoreName: "測試門市", CVSAddress: "台北市門市路 2 號" };
    const inputs = Object.entries(fields).map(([k, v]) => `<input name="${k}" value="${v}">`).join("");
    // 前台只接受來自 API 網域的門市資料，因此經由線上 API 網址（會改送本機）回傳
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<form method="post" action="${sent.get("ServerReplyURL")!.replace(API, LIVE_API)}">${inputs}</form><script>document.forms[0].submit()</script>` });
  });

test("選門市彈窗、跨站付款表單與返回訂單頁", async ({ page, context, request }) => {
  await fakeMap(context);
  const sent: URLSearchParams[] = [];
  await context.route(/https:\/\/(ccore\.newebpay\.com|payment-stage\.ecpay\.com\.tw)\//, (route) => {
    sent.push(new URLSearchParams(route.request().postData() ?? ""));
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: "<h1>測試付款頁</h1>" });
  });
  await checkout(page);
  await page.getByText("超商取貨", { exact: true }).click();
  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: /選擇超商門市/ }).click();
  await popup;
  await expect(page.getByText("測試門市 (131386)")).toBeVisible();
  await page.getByRole("button", { name: "確認付款" }).click();
  await expect(page.getByRole("heading", { name: "測試付款頁" })).toBeVisible();
  const order = await latest();
  expect(order).toMatchObject({ isPaid: false, cvsStoreId: "131386" });
  if (ECPAY) {
    expect(sent[0].get("TotalAmount")).toBe(String(order.totalAmount));
    return;
  }

  // 藍新：返回不等於付款；偽造通知被拒；重複通知只入帳一次
  const form = Object.fromEntries(new URLSearchParams(decryptTradeInfo(sent[0].get("TradeInfo")!, NEWEBPAY)));
  const TradeInfo = encryptTradeInfo(JSON.stringify({ Status: "SUCCESS", Message: "測試", Result: { MerchantID: NEWEBPAY.merchantId, MerchantOrderNo: form.MerchantOrderNo, Amt: Number(form.Amt), TradeNo: "N2612160001", PaymentType: "CREDIT", PayTime: "2026-12-16 10:00:00" } }), NEWEBPAY);
  const reply = { Status: "SUCCESS", MerchantID: NEWEBPAY.merchantId, Version: "2.3", TradeInfo, TradeSha: tradeSha(TradeInfo, NEWEBPAY) };
  const inputs = Object.entries(reply).map(([k, v]) => `<input type="hidden" name="${k}" value="${v}">`).join("");
  await page.setContent(`<form method="post" action="${form.ReturnURL}">${inputs}<button>完成</button></form>`);
  await page.getByRole("button", { name: "完成" }).click();
  await page.waitForURL("**/orders/*/success");
  await expect(page.getByRole("heading", { name: "付款結果確認中" })).toBeVisible();
  expect((await latest()).isPaid).toBe(false);
  const notify = (f: Record<string, string>) => request.post(`${API}/api/v1/payments/newebpay/notify`, { form: f });
  expect((await notify({ ...reply, TradeSha: "0".repeat(64) })).status()).toBe(400);
  expect((await latest()).isPaid).toBe(false);
  for (let i = 0; i < 2; i++) expect((await notify(reply)).status()).toBe(200);
  await expect(page.getByRole("heading", { name: "付款成功！" })).toBeVisible();
  expect(await latest()).toMatchObject({ status: "paid", isPaid: true });
});
