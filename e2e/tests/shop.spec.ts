import { expect, test } from "./helpers";
import { BUYER, NEW_ADMIN } from "../env";
import { login } from "./helpers";

test("公開頁面可瀏覽且帶有安全標頭", async ({ page }) => {
  for (const path of ["/", "/products", "/products/e2e-bag", "/pages/privacy", "/login"]) {
    const res = (await page.goto(path))!;
    expect(res.status(), path).toBe(200);
    const h = res.headers();
    expect(h["content-security-policy"], path).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
    expect(h["content-security-policy"]).not.toMatch(/script-src[^;]*unsafe/);
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["strict-transport-security"]).toBeTruthy();
    expect(h["x-powered-by"]).toBeUndefined();
  }
});

test("登入後不會被導向外部網站", async ({ page }) => {
  await login(page, BUYER, "/.//evil.example");
  expect(new URL(page.url()).host).toBe("localhost:3000");
});

test("一般會員與訪客不能進入後台", async ({ page }) => {
  await page.goto("/admin");
  await page.waitForURL(/\/login/);
  await login(page, BUYER, "/admin");
  await page.waitForURL("http://localhost:3000/");
});

test("管理員只有密碼時看不到後台內容", async ({ page }) => {
  await login(page, NEW_ADMIN, "/admin/orders");
  await expect(page.getByRole("heading", { name: "設定兩步驟驗證" })).toBeVisible();
  await expect(page.getByText("訂單管理")).toHaveCount(0);
});
