import { afterAll, beforeAll, expect, it, vi } from "vitest";
import request from "supertest";
import { resolveClientIp } from "../src/auth/client-ip";
import { redact } from "../src/common/redact";
import { loadConfig } from "../src/config/app-config";
import { createApp, type TestApp } from "./helpers";

const KEY = "storefront-test-key-0123456789-abcdef";
const OLD = "previous-storefront-key-9876543210-zyx";
let t: TestApp;
beforeAll(async () => {
  vi.stubEnv("SSR_API_KEY", `${KEY},${OLD}`);
  t = await createApp();
});
afterAll(async () => {
  await t.close();
  vi.unstubAllEnvs();
});

type Opts = { key?: string; token?: string; method?: "get" | "post"; body?: object };
const limitOf = async (path: string, { key, token, method = "get", body }: Opts = {}) => {
  const req = t.call(method, path, { token, body });
  return Number((await (key ? req.set("x-ssr-key", key) : req)).headers["x-ratelimit-limit"]);
};

it("前台所需的公開資料有較高額度，新舊金鑰皆可用", async () => {
  for (const path of ["/products", "/products/none", "/categories", "/pages/privacy", "/banners", "/settings"]) {
    expect(await limitOf(path), path).toBe(300);
    expect(await limitOf(path, { key: KEY }), path).toBe(6000);
    expect(await limitOf(path, { key: OLD }), path).toBe(6000);
  }
});

it("只有正確的金鑰會得到接受回覆，讓前台能發現設定錯誤", async () => {
  const reply = async (key: string) => (await t.call("get", "/products").set("x-ssr-key", key)).headers["x-ssr-key"];
  expect(await reply(KEY)).toBe("accepted");
  expect(await reply("x".repeat(KEY.length))).toBeUndefined();
  expect((await t.call("get", "/products")).headers["x-ssr-key"]).toBeUndefined();
});

it("錯誤、空白、部分相符或重複的金鑰，以及帶登入資訊時都不適用", async () => {
  for (const key of ["x".repeat(KEY.length), KEY.slice(0, -1), `${KEY}x`, `${KEY},${OLD}`, " "]) {
    expect(await limitOf("/products", { key }), key).toBe(300);
  }
  expect(await limitOf("/products", { key: KEY, token: "token" })).toBe(300);
  const twice = await request(t.server).get("/api/v1/products").set("x-ssr-key", [KEY, KEY] as never);
  expect(Number(twice.headers["x-ratelimit-limit"])).toBe(300);
});

it("認證、訂單、金流與後台端點的額度不受金鑰影響", async () => {
  const paths: [string, Opts][] = [
    ["/auth/login", { method: "post", body: { email: "a@example.com", password: "wrong-password-1" } }],
    ["/auth/forgot-password", { method: "post", body: { email: "a@example.com" } }],
    ["/auth/me", {}],
    ["/orders", {}],
    ["/cart", {}],
    ["/payments/options", {}],
    ["/ecpay/callback", { method: "post", body: {} }],
    ["/admin/orders", {}],
    ["/admin/environment", {}],
    ["/products/none/reviews", {}],
  ];
  for (const [path, opts] of paths) {
    const normal = await limitOf(path, opts);
    expect(await limitOf(path, { ...opts, key: KEY }), path).toEqual(normal);
  }
});

it("金鑰不能放寬登入次數限制", async () => {
  const codes: number[] = [];
  for (let i = 0; i < 8; i++) {
    const res = await t.call("post", "/auth/login", { ip: "10.9.9.9", body: { email: "nobody@example.com", password: "wrong-password-1" } }).set("x-ssr-key", KEY);
    codes.push(res.status);
  }
  expect(codes).toContain(429);
});

it("不信任使用者自行填寫的 IP 標頭", async () => {
  const ipOf = (headers: Record<string, string>, reqIp: string) => resolveClientIp({ headers, ip: reqIp } as never, "cf-connecting-ip");
  expect(ipOf({ "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "1.1.1.1", "x-real-ip": "2.2.2.2" }, "10.0.0.1")).toBe("203.0.113.7");
  // 標頭重複或格式錯誤時退回代理提供的位址
  expect(ipOf({ "cf-connecting-ip": "203.0.113.7, 1.1.1.1" }, "10.0.0.1")).toBe("10.0.0.1");
  expect(ipOf({ "cf-connecting-ip": "evil" }, "10.0.0.1")).toBe("10.0.0.1");
  // 經過一層代理時，使用者先填的 X-Forwarded-For 不影響計數
  const remaining = async (spoof: string) =>
    Number((await request(t.server).get("/api/v1/products").set("x-forwarded-for", `${spoof}, 198.51.100.9`)).headers["x-ratelimit-remaining"]);
  const first = await remaining("1.1.1.1");
  expect(await remaining("2.2.2.2")).toBe(first - 1);
});

it("設定錯誤時拒絕啟動", () => {
  const base = { NODE_ENV: "development", DATABASE_URL: "postgresql://x@localhost/x", JWT_SECRET: "test-only-0123456789-abcdefghijklmnopqrstuv" };
  expect(loadConfig(base).ssrApiKeys).toEqual([]);
  for (const bad of ["short", "a".repeat(40), `${KEY},short`, `${KEY},${OLD},${KEY}1`, base.JWT_SECRET]) {
    expect(() => loadConfig({ ...base, SSR_API_KEY: bad }), bad).toThrow(/SSR_API_KEY/);
  }
  expect(() => loadConfig({ ...base, CLIENT_IP_HEADER: "X-Forwarded-For" })).toThrow(/CLIENT_IP_HEADER/);
});

it("log 不含金鑰", () => {
  expect(JSON.stringify(redact({ headers: { "x-ssr-key": KEY }, SSR_API_KEY: KEY, ssrApiKeys: [KEY] }))).not.toContain(KEY);
});
