import { expect, test } from "@playwright/test";
import { API, SSR_API_KEY } from "../env";

const cases: [string, number][] = [
  ["/products/s-404", 404],
  ["/products/s-400", 404],
  ["/products/s-429", 500],
  ["/products/s-503", 500],
  ["/products/s-302", 500],
  ["/pages/unknown", 404],
  ["/pages/privacy", 500],
  ["/products", 500],
  ["/categories/no-such-category", 404],
  ["/categories/s-429", 500],
  ["/categories/s-503", 500],
  ["/", 200],
];

for (const [path, status] of cases) {
  test(`${path} → ${status}`, async ({ page }) => {
    const res = (await page.goto(path))!;
    expect(res.status()).toBe(status);
    expect(await res.text()).not.toContain(SSR_API_KEY);
    if (status === 404) await expect(page.locator('meta[name="robots"][content*="noindex"]').first()).toBeAttached();
    if (status === 500) await expect(page.getByRole("heading", { name: "頁面暫時無法載入" })).toBeVisible();
    if (path === "/") await expect(page.getByText("商品暫時無法載入")).toBeVisible();
  });
}

test("金鑰只由前台伺服器送到 API，不會隨轉址送到其他網域", async ({ request }) => {
  await request.get("/products/s-302");
  const seen = await (await request.get(`${API}/seen`)).json();
  expect(new Set(seen.server)).toEqual(new Set([SSR_API_KEY]));
  expect(seen.browser.filter(Boolean)).toEqual([]);
  expect(seen.other).toEqual([]);
});
