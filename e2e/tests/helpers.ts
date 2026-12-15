import { expect, type Page, test as base } from "@playwright/test";
import { closeDb } from "@repo/db";
import { API, DATABASE_URL, PASSWORD } from "../env";

process.env.DATABASE_URL = DATABASE_URL;

/** 每個測試都檢查：沒有 CSP 違規，也沒有未處理的程式錯誤 */
export const test = base.extend<{ guard: void }>({
  guard: [
    async ({ context }, use) => {
      // 每個測試使用不同 IP，避免互相觸發登入次數限制
      const ip = `10.1.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 254) + 1}`;
      await context.route(`${API}/**`, (route) => route.continue({ headers: { ...route.request().headers(), "x-test-ip": ip } }));
      const problems: string[] = [];
      context.on("console", (m) => /Content Security Policy|Content-Security-Policy/.test(m.text()) && problems.push(m.text()));
      context.on("weberror", (e) => problems.push(String(e.error())));
      await use();
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});
test.afterAll(() => closeDb());
export { expect };

export async function login(page: Page, email: string, redirect = "/") {
  await page.goto(`/login?redirect=${encodeURIComponent(redirect)}`);
  await page.locator("#email-address").fill(email);
  await page.locator("#password").fill(PASSWORD);
  await page.locator("#password").press("Enter");
  await page.waitForURL((url) => url.pathname !== "/login");
}
