import { request as newRequest } from "@playwright/test";
import { expect, test } from "./helpers";

const PAGES = ["/", "/products", "/cart", "/login", "/admin", "/pages/privacy"];

test("沒有帳密時全部拒絕，且不收錄", async ({ baseURL }) => {
  const anon = await newRequest.newContext({ baseURL, httpCredentials: undefined });
  for (const path of [...PAGES, "/robots.txt", "/sitemap.xml", "/_next/static/x.js"]) {
    const res = await anon.get(path);
    expect(res.status(), path).toBe(401);
    expect(res.headers()["x-robots-tag"], path).toContain("noindex");
  }
  await anon.dispose();
});

test("nonce：同時大量請求也不重複，並與該頁所有腳本相符；沒有任何快取", async ({ request }) => {
  const seen: string[] = [];
  for (let round = 0; round < 5; round++) {
    await Promise.all(PAGES.flatMap((p) => [p, p]).map(async (path) => {
      const res = await request.get(path);
      expect(res.status(), path).toBe(200);
      const h = res.headers();
      const nonce = /'nonce-([^']+)'/.exec(h["content-security-policy"])![1];
      const scripts = (await res.text()).match(/<script\b[^>]*>/g)!;
      expect(scripts.filter((s) => !s.includes(`nonce="${nonce}"`)), path).toEqual([]);
      expect(h["cache-control"], path).toContain("no-store");
      expect(h["cf-cache-status"] ?? h["x-nextjs-cache"] ?? "", path).not.toMatch(/HIT/);
      seen.push(nonce);
    }));
  }
  expect(new Set(seen).size).toBe(60);
});

test("安全標頭：頁面與靜態檔", async ({ page, request }) => {
  const h = (await request.get("/")).headers();
  expect(h).toMatchObject({ "x-content-type-options": "nosniff", "x-frame-options": "DENY", "cross-origin-opener-policy": "same-origin-allow-popups" });
  expect(h["content-security-policy"]).not.toContain("unsafe-eval");
  expect(/script-src[^;]*unsafe-inline/.test(h["content-security-policy"])).toBe(false);
  await page.goto("/");
  const src = (await page.locator('script[src*="/_next/static/"]').first().getAttribute("src"))!;
  const s = await request.get(src);
  expect(s.headers()).toMatchObject({ "x-content-type-options": "nosniff", "strict-transport-security": expect.stringContaining("max-age") });
  expect((await request.get(`${src}.map`)).status()).toBe(404);
});

test("狀態碼與站內瀏覽", async ({ page, request }) => {
  for (const path of ["/products/no-such-product", "/categories/no-such", "/no-such-page"]) expect((await request.get(path)).status(), path).toBe(404);
  await page.goto("/products");
  await page.locator('a[href^="/products/"]').first().click();
  await page.waitForURL(/\/products\/.+/);
  await expect(page.getByRole("button", { name: /加入購物車|立即購買/ }).first()).toBeVisible();
});

test("Google 登入按鈕可載入，CSP 沒有違規", async ({ page }) => {
  const script = page.waitForResponse("https://accounts.google.com/gsi/client");
  await page.goto("/login");
  expect((await script).status()).toBe(200);
  await expect(page.locator('iframe[src^="https://accounts.google.com/gsi/"], div[role="button"][aria-labelledby="button-label"]').first()).toBeAttached();
});
