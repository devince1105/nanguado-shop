import { test as base, expect, type Page } from "@playwright/test";
import { randomUUID } from "crypto";
import { cartItems, carts, closeDb, getDb, products, users } from "@repo/db";
import { eq } from "drizzle-orm";
import { API, DATABASE_URL, PASSWORD, BUYER } from "../env";

process.env.DATABASE_URL = DATABASE_URL;
/** 測試站建置時使用的 API；瀏覽器送往這裡的請求一律改送本機 */
export const LIVE_API = process.env.LIVE_API ?? "https://nanguado-shop-api.onrender.com";

export const test = base.extend<{ guard: void }>({
  guard: [
    async ({ context, baseURL }, use) => {
      const ip = `10.2.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 254) + 1}`;
      await context.route(`${LIVE_API}/**`, async (route) => {
        const req = route.request();
        const res = await route.fetch({ url: req.url().replace(LIVE_API, API), headers: { ...req.headers(), origin: baseURL!, "x-test-ip": ip } });
        await route.fulfill({ response: res });
      });
      const problems: string[] = [];
      context.on("console", (m) => /Content.Security.Policy/i.test(m.text()) && problems.push(m.text()));
      context.on("weberror", (e) => problems.push(String(e.error())));
      await use();
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});
test.afterAll(() => closeDb());
export { expect };

/** 線上商品可能售完，因此直接把本機測試商品放進會員購物車，再由購物車頁開始 */
export async function checkout(page: Page) {
  const db = getDb();
  const user = (await db.query.users.findFirst({ where: eq(users.email, BUYER) }))!;
  const product = (await db.query.products.findFirst({ where: eq(products.slug, "e2e-bag") }))!;
  await db.delete(carts).where(eq(carts.userId, user.id));
  const [cart] = await db.insert(carts).values({ userId: user.id, sessionId: randomUUID() }).returning();
  await db.insert(cartItems).values({ cartId: cart.id, productId: product.id, quantity: 1 });

  await page.goto("/login?redirect=%2Fcart");
  await page.locator("#email-address").fill(BUYER);
  await page.locator("#password").fill(PASSWORD);
  await page.locator("#password").press("Enter");
  await page.waitForURL("**/cart");
  await expect(page.getByText(product.name).first()).toBeVisible();
  await page.getByRole("link", { name: /結帳/ }).first().click();
  await expect(page.getByRole("heading", { name: "結帳" })).toBeVisible();
}
