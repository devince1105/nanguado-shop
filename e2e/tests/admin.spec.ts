import { execFileSync } from "child_process";
import { createHmac } from "crypto";
import { resolve } from "path";
import { adminMfa, getDb, orders, paymentAttempts, products, sessions, users } from "@repo/db";
import { eq, isNotNull } from "drizzle-orm";
import { ADMIN, apiEnv, MEMBER } from "../env";
import { expect, login, test } from "./helpers";

/** 與主程式分開實作，等同使用一般的驗證器 App */
function authenticator(secret: string) {
  const bits = [...secret].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeUInt32BE(Math.floor(Date.now() / 30_000), 4);
  const mac = createHmac("sha1", key).update(counter).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
}

test("設定兩步驟驗證、敏感操作重新驗證、留下操作紀錄", async ({ page }) => {
  await login(page, ADMIN, "/admin/users");
  const output = execFileSync("node", ["dist/admin-mfa.cli.js", "code", ADMIN], { cwd: resolve(__dirname, "../../apps/api"), env: { ...process.env, ...apiEnv }, encoding: "utf8" });
  await page.getByRole("button", { name: "已有驗證碼，直接輸入" }).click();
  await page.getByLabel("輸入 6 位數設定驗證碼").fill(output.match(/\d{6}\s*$/)![0].trim());
  await page.getByRole("button", { name: "下一步" }).click();
  const secret = (await page.getByText(/^[A-Z2-7]{32}$/).textContent())!;
  await page.getByLabel(/驗證器 App 顯示/).fill(authenticator(secret));
  await page.getByRole("button", { name: "下一步" }).click();
  await expect(page.getByText("請立即保存復原碼")).toBeVisible();
  await page.getByRole("button", { name: "我已保存，繼續" }).click();
  await expect(page.getByRole("heading", { name: "會員管理" })).toBeVisible();

  // 模擬距上次驗證已超過 15 分鐘
  await getDb().update(sessions).set({ mfaAt: new Date(Date.now() - 20 * 60_000) }).where(isNotNull(sessions.mfaAt));
  await getDb().update(adminMfa).set({ lastStep: 0 });
  page.on("dialog", (d) => d.accept());
  await page.getByRole("row", { name: new RegExp(MEMBER) }).getByRole("button", { name: "升為管理員" }).click();
  const dialog = page.getByRole("dialog", { name: "請再次驗證身分" });
  await expect(dialog).toBeVisible();
  const member = () => getDb().query.users.findFirst({ where: eq(users.email, MEMBER) });
  expect((await member())!.role).toBe("customer");
  await dialog.getByRole("textbox").fill(authenticator(secret));
  await dialog.getByRole("button", { name: "驗證" }).click();
  await expect(page.getByText("已升級為管理員")).toBeVisible();
  expect((await member())!.role).toBe("admin");

  await page.goto("/admin/products");
  await page.getByRole("row", { name: /測試明信片/ }).getByRole("button", { name: /編輯/ }).click();
  await page.locator('input[type="number"]').first().fill("45");
  await page.getByRole("button", { name: /儲存/ }).click();
  await expect.poll(async () => (await getDb().query.products.findFirst({ where: eq(products.slug, "e2e-card") }))!.price).toBe(45);

  // 付款對帳：收款、請款、撥款分開顯示
  const [order] = await getDb().insert(orders).values({ merchantTradeNo: "E2EPAY1", totalAmount: 500, status: "paid", isPaid: true, recipientName: "測", recipientPhone: "0911111111", recipientEmail: "x@example.com", recipientAddress: "測試" }).returning();
  await getDb().insert(paymentAttempts).values({
    orderId: order.id, merchantTradeNo: "E2EPAY1", provider: "newebpay", mode: "sandbox", method: "credit", amount: 500, status: "paid", providerTradeNo: "26121500000001", paidAt: new Date(),
    settlement: { voided: false, capture: "done", capturedAmount: 500, refund: "done", refundable: 200, fundDate: "2026-12-25", checkedAt: new Date().toISOString() },
  });
  await page.goto("/admin/payments");
  await page.getByRole("button", { name: /待處理/ }).click();
  await expect(page.getByRole("row", { name: /E2EPAY1.*藍新（測試）・信用卡一次付清.*請款完成.*預計 2026-12-25.*與金流商紀錄不符/ })).toBeVisible();
  await page.screenshot({ path: "test-results/admin-payments.png" });

  await page.goto("/admin/audit");
  await expect(page.getByRole("row", { name: /變更會員角色.*customer → admin/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /修改商品.*50 → 45/ })).toBeVisible();
});
