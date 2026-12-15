import { carts, getDb, orders, reviews } from "@repo/db";
import { eq } from "drizzle-orm";
import { randomUUID } from "crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isSafeLink } from "../src/common/validation";
import { detectImage } from "../src/media/image-type";
import { createApp, createProduct, createUser, recipient, store, tokenFor, type TestApp } from "./helpers";

const SCRIPT_URL = ["javascript", "alert(1)"].join(":");
let t: TestApp;
let admin: string;
let a: { id: string; token: string };
let b: { id: string; token: string };
const member = async () => {
  const u = await createUser();
  return { id: u.id, token: await tokenFor(t, u) };
};
beforeAll(async () => {
  t = await createApp();
  admin = await tokenFor(t, await createUser({ role: "admin" }));
  a = await member();
  b = await member();
});
afterAll(() => t.close());

describe("購物車擁有權", () => {
  const add = async (body: object, token?: string) => {
    const res = await t.call("post", "/cart/items", { token, body });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as { id: string; items: { id: string; quantity: number }[] };
  };

  it("不能修改或刪除其他會員的項目，也看不到對方的購物車", async () => {
    const p = await createProduct();
    const sessionId = randomUUID();
    const cart = await add({ sessionId, productId: p.id, quantity: 2 }, a.token);
    const item = `/cart/items/${cart.items[0].id}`;
    for (const token of [b.token, undefined]) {
      // 即使知道對方的 sessionId 也不行
      expect((await t.call("patch", item, { token, body: { quantity: 1, sessionId } })).status).toBe(404);
      expect((await t.call("delete", `${item}?sessionId=${sessionId}`, { token })).status).toBe(404);
      const seen = await t.call("get", `/cart?sessionId=${sessionId}`, { token });
      expect(seen.body.items).toEqual([]);
    }
    expect((await t.call("patch", item, { token: a.token, body: { quantity: 3 } })).body.items[0].quantity).toBe(3);
    expect((await t.call("delete", item, { token: a.token })).status).toBe(200);
  });
  it("訪客必須提供自己的 sessionId", async () => {
    const p = await createProduct();
    const sessionId = randomUUID();
    const cart = await add({ sessionId, productId: p.id });
    const item = `/cart/items/${cart.items[0].id}`;
    expect((await t.call("patch", item, { body: { quantity: 2 } })).status).toBe(404);
    expect((await t.call("patch", item, { body: { quantity: 2, sessionId: randomUUID() } })).status).toBe(404);
    expect((await t.call("patch", item, { body: { quantity: 2, sessionId } })).status).toBe(200);
    expect((await t.call("delete", item)).status).toBe(404);
    expect((await t.call("delete", `${item}?sessionId=${sessionId}`)).status).toBe(200);
  });
  it("登入合併時不會取走其他會員的購物車", async () => {
    const p = await createProduct();
    const owner = await createUser();
    const other = await createUser();
    const sessionId = randomUUID();
    const cart = await add({ sessionId, productId: p.id }, await tokenFor(t, owner));
    const res = await t.call("post", "/auth/login", { body: { email: other.email, password: "correct-horse-battery-9", sessionId } });
    expect(res.status).toBeLessThan(300);
    expect((await getDb().query.carts.findFirst({ where: eq(carts.id, cart.id) }))!.userId).toBe(owner.id);
  });
  it.each([0, -1, 1.5, "2", 1000, null])("拒絕不合法的數量 %s", async (quantity) => {
    const p = await createProduct();
    const body = { sessionId: randomUUID(), productId: p.id, quantity };
    if (quantity !== null) expect((await t.call("post", "/cart/items", { body })).status).toBe(400);
    expect((await t.call("patch", `/cart/items/${randomUUID()}`, { body: { quantity } })).status).toBe(400);
  });
  it("缺少或不合法的 sessionId 不會造成 500", async () => {
    for (const q of ["", "?sessionId=x", `?sessionId=${"a".repeat(500)}`, "?sessionId=aaaaaaaa&sessionId=bbbbbbbb"]) {
      expect((await t.call("get", `/cart${q}`)).status).toBe(400);
      expect((await t.call("get", `/cart${q}`, { token: b.token })).status).toBe(200);
    }
  });
});

describe("訂單", () => {
  const post = async (over: object, token = a.token) => t.call("post", "/orders", { token, body: { ...recipient, ...over } });

  it("不接受未定義欄位，不能指定金額、狀態或他人帳號", async () => {
    const p = await createProduct();
    const items = [{ productId: p.id, quantity: 1 }];
    for (const extra of [{ userId: b.id }, { totalAmount: 1 }, { isPaid: true }, { status: "paid" }])
      expect((await post({ items, ...extra })).status).toBe(400);
    expect((await post({ items: [{ ...items[0], unitPrice: 1 }] })).status).toBe(400);
  });
  it("拒絕不合法的內容", async () => {
    const p = await createProduct();
    const items = [{ productId: p.id, quantity: 1 }];
    const bad = [
      { items: [{ productId: "x", quantity: 1 }] },
      { items: [{ productId: p.id, quantity: -1 }] },
      { items: [{ productId: p.id, quantity: 1, selectedVariant: { a: { b: 1 } } }] },
      { items: "x" },
      { items: Array(101).fill(items[0]) },
      { items, recipientName: "  " },
      { items, recipientName: "長".repeat(51) },
      { items, recipientPhone: "123" },
      { items, recipientEmail: "x" },
      { items, shippingType: "drone" },
      { items, paymentMethod: "free" },
      { items, ...store, cvsSubType: "OTHER" },
      { items, ...store, cvsStoreId: "<script>" },
      { items, invoiceType: "company", companyTaxId: "123", companyTitle: "x" },
    ];
    for (const body of bad) expect((await post(body)).status, JSON.stringify(body).slice(0, 120)).toBe(400);
  });
  it("捨棄與所選方式無關的殘留欄位", async () => {
    const p = await createProduct();
    const res = await post({
      items: [{ productId: p.id, quantity: 1 }],
      invoiceType: "individual", carrierType: "member", carrierNum: "", companyTaxId: "123", donationCode: "1", cvsStoreId: "", cvsSubType: "UNIMARTC2C",
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const row = await getDb().query.orders.findFirst({ where: eq(orders.id, res.body.id) });
    expect(row).toMatchObject({ companyTaxId: null, donationCode: null, cvsSubType: null, carrierType: null, userId: a.id });
  });
  it("不能查看或重新付款他人的訂單", async () => {
    const p = await createProduct();
    const { body } = await post({ items: [{ productId: p.id, quantity: 1 }] });
    expect((await t.call("get", `/orders/${body.id}`, { token: a.token })).status).toBe(200);
    expect((await t.call("get", `/orders/${body.id}`, { token: b.token })).status).toBe(404);
    expect((await t.call("post", `/orders/${body.id}/repay`, { token: b.token })).status).toBe(404);
    expect((await t.call("get", "/orders", { token: b.token })).body.some((o: { id: string }) => o.id === body.id)).toBe(false);
  });
});

describe("後台權限", () => {
  const id = randomUUID();
  const routes: ["get" | "post" | "patch" | "delete", string][] = [
    ["get", "/admin/stats"], ["get", "/admin/environment"],
    ["get", "/admin/products"], ["post", "/admin/products"], ["patch", `/admin/products/${id}`], ["delete", `/admin/products/${id}`],
    ["get", "/admin/categories"], ["post", "/admin/categories"], ["patch", `/admin/categories/${id}`], ["delete", `/admin/categories/${id}`],
    ["get", "/admin/orders"], ["patch", `/admin/orders/${id}/status`], ["patch", `/admin/orders/${id}/void-invoice`], ["get", "/admin/payment-reviews"], ["get", `/admin/orders/${id}/payments`],
    ["get", "/admin/payments"], ["get", "/admin/payments/summary"], ["post", `/admin/payments/${id}/capture`], ["post", `/admin/payments/${id}/reconcile`], ["post", `/admin/orders/${id}/refunds`], ["post", `/admin/refunds/${id}/resolve`], ["post", `/admin/refunds/${id}/sync`],
    ["post", `/admin/orders/${id}/review/resolve`], ["post", `/admin/jobs/${id}/retry`],
    ["get", "/admin/users"], ["get", `/admin/users/${id}/orders`], ["patch", `/admin/users/${id}/role`], ["patch", `/admin/users/${id}/status`], ["delete", `/admin/users/${id}`], ["post", `/admin/users/${id}/reset-mfa`], ["get", "/admin/audit-logs"],
    ["post", `/admin/users/${id}/cod-reset`], ["post", `/admin/orders/${id}/uncollected`],
    ["get", "/admin/media"], ["get", "/admin/media/meta"], ["post", "/admin/media"], ["patch", `/admin/media/${id}`], ["delete", `/admin/media/${id}`],
    ["get", "/admin/banners"], ["post", "/admin/banners"], ["patch", `/admin/banners/${id}`], ["delete", `/admin/banners/${id}`],
    ["get", "/admin/pages"], ["patch", "/admin/pages/about"], ["get", "/admin/settings"], ["patch", "/admin/settings"],
  ];
  it.each(routes)("%s %s 拒絕未登入與一般會員", async (method, path) => {
    expect((await t.call(method, path, { body: {} })).status).toBe(401);
    expect((await t.call(method, path, { body: {}, token: a.token })).status).toBe(403);
  });
  it("清單涵蓋所有後台路由", () => {
    const stack = (t.app.getHttpAdapter().getInstance() as { router: { stack: { route?: { path: string; methods: Record<string, boolean> } }[] } }).router.stack;
    const actual = stack.filter((l) => l.route?.path.startsWith("/api/v1/admin")).map((l) => `${Object.keys(l.route!.methods)[0]} ${l.route!.path.slice(7)}`);
    const listed = routes.map(([m, p]) => `${m} ${p}`);
    const missing = actual.filter((r) => !listed.some((l) => new RegExp(`^${r.replace(/:\w+/g, "[^/]+")}$`).test(l)));
    expect(actual.length).toBeGreaterThan(30);
    expect(missing).toEqual([]);
  });
});

describe("後台輸入驗證", () => {
  const product = () => ({ name: "新品", slug: `s-${randomUUID()}`, price: 100, description: null, compareAtPrice: null, categoryId: null, images: ["https://img.example.com/a.jpg"], variants: [{ name: "尺寸", options: ["S", "M"] }], variantStock: { S: 1, M: 2 }, stock: 3, isActive: true });
  const post = (path: string, body: object) => t.call("post", `/admin${path}`, { token: admin, body });
  const patch = (path: string, body: object) => t.call("patch", `/admin${path}`, { token: admin, body });

  it("接受後台表單的正常內容", async () => {
    const created = await post("/products", product());
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.variants).toEqual([{ name: "尺寸", options: ["S", "M"] }]);
    expect((await patch(`/products/${created.body.id}`, { ...product(), slug: created.body.slug, expectedUpdatedAt: created.body.updatedAt })).status).toBe(200);
    expect((await patch(`/products/${created.body.id}`, { isActive: false })).body).toMatchObject({ isActive: false, name: "新品" });
    const category = await post("/categories", { name: "分類", slug: `c-${randomUUID()}`, description: null, imageUrl: null, icon: "👕", bgColor: "bg-orange-50", isActive: true, sortOrder: 0 });
    expect(category.status, JSON.stringify(category.body)).toBe(201);
    const banner = await post("/banners", { imageUrl: "https://img.example.com/b.jpg", title: "", subtitle: null, linkUrl: "/products", linkLabel: null, sortOrder: 0, isActive: true });
    expect(banner.status, JSON.stringify(banner.body)).toBe(201);
    expect((await patch("/settings", (await t.call("get", "/admin/settings", { token: admin })).body)).status).toBe(200);
    expect((await patch("/pages/about", { title: "關於", content: "# 內容" })).status).toBe(200);
  });
  it("拒絕不合法的商品", async () => {
    const bad = [{ price: -1 }, { price: 1.5 }, { price: "100" }, { stock: -1 }, { stock: null }, { slug: "a b" }, { slug: "../x" }, { images: [SCRIPT_URL] }, { variantStock: { S: -1 } }, { variants: [{ name: "x" }] }, { name: "" }, { name: null }, { id: randomUUID() }, { createdAt: "2020-01-01" }];
    for (const over of bad) expect((await post("/products", { ...product(), ...over })).status, JSON.stringify(over)).toBe(400);
    const p = await createProduct();
    for (const over of bad) expect((await patch(`/products/${p.id}`, over)).status, JSON.stringify(over)).toBe(400);
    expect((await post("/products", { ...product(), slug: p.slug })).status).toBe(400);
  });
  it("拒絕危險連結、未知設定、無效角色與狀態", async () => {
    for (const linkUrl of [SCRIPT_URL, "//evil.example", "/\\evil.example", "http://x.example", "data:text/html,x"])
      expect((await post("/banners", { imageUrl: "https://a.example/x.jpg", linkUrl })).status, linkUrl).toBe(400);
    expect((await patch("/settings", { secret: "x" })).status).toBe(400);
    expect((await patch("/settings", { shopName: { x: 1 } })).status).toBe(400);
    expect((await patch(`/users/${a.id}/role`, { role: "root" })).status).toBe(400);
    expect((await patch(`/orders/${randomUUID()}/status`, { status: "x" })).status).toBe(400);
  });
  it("上傳以實際內容判斷格式", async () => {
    const res = await request(t.server).post("/api/v1/admin/media").set("Authorization", `Bearer ${admin}`).set("x-test-ip", "10.1.1.1")
      .attach("file", Buffer.from("<svg onload=alert(1)>          "), { filename: "a.png", contentType: "image/png" });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("僅接受");
  });
});

describe("公開查詢", () => {
  it("不合法的分頁與重複參數不會造成 500", async () => {
    for (const q of ["page=abc", "page=-1", "page=1e999", "page=99999999999999", "limit=abc", "limit=100000", "limit=0", "page=1.5", "search=%25", "search=a&search=b", "sort=x"]) {
      const res = await t.call("get", `/products?${q}`);
      expect(res.status, q).toBe(200);
      expect(res.body.pagination.limit).toBeLessThanOrEqual(48);
    }
    expect((await t.call("get", "/products?category=a&category=b")).status).toBe(404);
  });
  it("搜尋的 % 與 _ 視為一般文字", async () => {
    await createProduct({ name: "一般商品" });
    const hit = await createProduct({ name: "特價 50%_off" });
    const { body } = await t.call("get", `/products?search=${encodeURIComponent("50%_")}`);
    expect(body.items.map((i: { id: string }) => i.id)).toEqual([hit.id]);
  });
  it("下架商品不公開", async () => {
    const p = await createProduct({ isActive: false });
    expect((await t.call("get", `/products/${p.slug}`)).status).toBe(404);
    expect((await t.call("get", `/products/${p.slug}/reviews`)).status).toBe(404);
  });
  it("拒絕過大的請求", async () => {
    expect((await t.call("post", "/auth/login", { body: { email: "a@example.com", password: "x".repeat(300_000) } })).status).toBe(413);
  });
});

describe("評價", () => {
  it("只有買家可評價；連點只產生一則", async () => {
    const p = await createProduct();
    const path = `/products/${p.slug}/reviews`;
    const body = { rating: 5, content: "很好" };
    expect((await t.call("post", path, { token: a.token, body })).status).toBe(403);
    const order = (await t.call("post", "/orders", { token: a.token, body: { ...recipient, items: [{ productId: p.id, quantity: 1 }] } })).body;
    await getDb().update(orders).set({ isPaid: true }).where(eq(orders.id, order.id));
    for (const bad of [{ rating: 6 }, { rating: 0 }, { rating: "5" }, { content: " " }, { content: "x".repeat(1001) }, { userId: b.id }])
      expect((await t.call("post", path, { token: a.token, body: { ...body, ...bad } })).status).toBe(400);
    expect((await t.call("post", path, { token: b.token, body })).status).toBe(403);
    const rs = await Promise.all([1, 2, 3].map(() => t.call("post", path, { token: a.token, body })));
    expect(rs.map((r) => r.status).sort()).toEqual([201, 400, 400]);
    expect(await getDb().query.reviews.findMany({ where: eq(reviews.productId, p.id) })).toHaveLength(1);
  });
});

it("isSafeLink", () => {
  for (const ok of ["/products", "/products?a=1", "https://example.com/x", "/"]) expect(isSafeLink(ok), ok).toBe(true);
  for (const bad of ["", "//x.com", "/\\x.com", SCRIPT_URL, "http://x.com", "https://u:p@x.com", "/a\n", " /a", 1, null]) expect(isSafeLink(bad), String(bad)).toBe(false);
});
it("detectImage", () => {
  const pad = (b: number[] | string) => Buffer.concat([Buffer.from(b as string, "latin1"), Buffer.alloc(16)]);
  expect(detectImage(pad("\xff\xd8\xff"))?.ext).toBe("jpg");
  expect(detectImage(pad("\x89PNG\r\n\x1a\n"))?.ext).toBe("png");
  expect(detectImage(pad("RIFF\0\0\0\0WEBP"))?.ext).toBe("webp");
  expect(detectImage(pad("\0\0\0\x1cftypavif"))?.ext).toBe("avif");
  expect(detectImage(pad("<html><script>"))).toBeNull();
});
