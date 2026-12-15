import { BUYER, MEMBER, WEB } from "../env";
import { expect, login, test } from "./helpers";

const SITE = "https://shop.nanguado.com";

test("canonical、sitemap 與 robots", async ({ page, request }) => {
  for (const [path, canonical] of [
    ["/", "/"],
    ["/products?sort=price_asc", "/products"],
    ["/products?page=2", "/products?page=2"],
    ["/products/e2e-mug?utm_source=x", "/products/e2e-mug"],
    ["/categories/e2e", "/categories/e2e"],
    ["/pages/privacy", "/pages/privacy"],
  ]) {
    await page.goto(path);
    const href = await page.locator('link[rel="canonical"]').getAttribute("href");
    expect(new URL(href!).href, path).toBe(new URL(canonical, SITE).href);
  }
  const robots = await (await request.get("/robots.txt")).text();
  expect(robots).toContain(`Sitemap: ${SITE}/sitemap.xml`);
  const sitemap = await (await request.get("/sitemap.xml")).text();
  for (const path of ["/products/e2e-bag", "/categories/e2e", "/pages/returns"]) expect(sitemap).toContain(`<loc>${SITE}${path}</loc>`);
  expect(sitemap).not.toMatch(/shop\.nanguado\.com\/(admin|member|checkout|login)/);
});

test("個人頁面不收錄也不快取，且伺服器回應不含會員資料", async ({ browser, request }) => {
  const paths = ["/cart", "/checkout", "/member/orders", "/orders/x/success", "/admin", "/admin/orders", "/login"];
  for (const path of paths) {
    const h = (await request.get(path)).headers();
    expect(h["x-robots-tag"], path).toContain("noindex");
    expect(h["cache-control"], path).toContain("no-store");
  }
  // 兩位會員與訪客交錯瀏覽，伺服器產生的內容不得帶有任何人的資料，也不得來自快取
  const pages = await Promise.all([BUYER, MEMBER].map(async (email) => {
    const page = await (await browser.newContext({ baseURL: WEB })).newPage();
    await login(page, email);
    return page;
  }));
  for (let round = 0; round < 5; round++) {
    for (const path of ["/", "/products/e2e-mug", ...paths]) {
      const all = await Promise.all([...pages.map((p) => p.request.get(path)), request.get(path), request.get(path, { headers: { RSC: "1" } })]);
      for (const res of all) {
        const text = await res.text();
        expect(text.includes(BUYER) || text.includes(MEMBER) || text.includes("0912345678"), path).toBe(false);
        expect(res.headers()["cache-control"], path).toMatch(/no-store/);
        expect(res.headers()["x-nextjs-cache"] ?? res.headers()["cf-cache-status"] ?? "", path).not.toMatch(/HIT/);
        expect(res.headers()["set-cookie"], path).toBeUndefined();
      }
    }
  }
  await Promise.all(pages.map((p) => p.context().close()));
});

test("靜態檔可長期快取並帶有安全標頭", async ({ page, request }) => {
  await page.goto("/");
  const src = await page.locator('script[src*="/_next/static/"]').first().getAttribute("src");
  const h = (await request.get(src!)).headers();
  expect(h["cache-control"]).toContain("immutable");
  expect(h["x-content-type-options"]).toBe("nosniff");
});

test("CSP nonce 每次不同，且與頁面所有腳本相符", async ({ request }) => {
  const seen = new Set<string>();
  for (const path of ["/", "/", "/cart", "/login", "/admin"]) {
    const res = await request.get(path);
    const nonce = /'nonce-([^']+)'/.exec(res.headers()["content-security-policy"])![1];
    const scripts = (await res.text()).match(/<script\b[^>]*>/g)!;
    expect(scripts.length).toBeGreaterThan(5);
    expect(scripts.filter((tag) => !tag.includes(`nonce="${nonce}"`)), path).toEqual([]);
    seen.add(nonce);
  }
  expect(seen.size).toBe(5);
});
