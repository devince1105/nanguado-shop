import { expect, test } from "./helpers";
import { BUYER, NEW_ADMIN, SSR_API_KEY } from "../env";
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

test("大量瀏覽時商品頁仍正常，查無商品才顯示不存在", async ({ page, request }) => {
  // 超過一般訪客每分鐘 300 次的額度
  for (let i = 0; i < 16; i++) {
    const pages = await Promise.all(Array.from({ length: 20 }, () => request.get("/products/e2e-mug").then((r) => r.text())));
    expect(pages.every((html) => html.includes("測試馬克杯") && !html.includes("商品不存在"))).toBe(true);
  }
  expect((await page.goto("/categories/no-such-category"))!.status()).toBe(404);
  expect((await page.goto("/products/no-such-product"))!.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "找不到這個頁面" })).toBeVisible();
});

test("前台金鑰不會出現在 HTML、RSC、JS 或 source map", async ({ page, request }) => {
  const scripts = new Set<string>();
  page.on("request", (r) => {
    expect(r.headers()["x-ssr-key"]).toBeUndefined();
    if (r.url().includes("/_next/")) scripts.add(r.url());
  });
  for (const path of ["/", "/products", "/products/e2e-mug", "/categories/e2e", "/pages/privacy", "/checkout", "/admin"]) {
    const res = (await page.goto(path, { waitUntil: "networkidle" }))!;
    const rsc = await request.get(path, { headers: { RSC: "1" } });
    for (const text of [await res.text(), await rsc.text(), JSON.stringify(rsc.headers())]) {
      expect(text.includes(SSR_API_KEY), path).toBe(false);
      expect(/SSR_API_KEY|x-ssr-key/.test(text), path).toBe(false);
    }
  }
  expect(scripts.size).toBeGreaterThan(5);
  for (const url of scripts) {
    expect((await (await request.get(url)).text()).includes(SSR_API_KEY), url).toBe(false);
    if (new URL(url).pathname.endsWith(".js")) expect((await request.get(`${url.split("?")[0]}.map`)).status(), url).toBe(404);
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

test("腳本載入順序不同時，頁面不會被判定不符而重繪", async ({ browser }) => {
  // React 的競爭問題，以 patches/ 內的補丁修正。未修正時，錯誤頁腳本晚 40 ms 到達約有一半機率發生
  const errors: string[] = [];
  for (const path of ["/cart", "/login"]) {
    for (let i = 0; i < 12; i++) {
      const context = await browser.newContext();
      const page = await context.newPage();
      page.on("pageerror", (e) => errors.push(`${path}: ${e.message}`));
      await page.route(/\/chunks\/app\/.*\/error-/, async (route) => {
        await new Promise((done) => setTimeout(done, 40));
        await route.continue();
      });
      await page.goto(path);
      await page.waitForTimeout(150);
      await context.close();
    }
  }
  expect(errors).toEqual([]);
});
