import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createApp, type TestApp } from "./helpers";

const KEY = "storefront-test-key-0123456789-abcdef";
let t: TestApp;
beforeAll(async () => {
  vi.stubEnv("SSR_API_KEY", KEY);
  t = await createApp();
});
afterAll(async () => {
  await t.close();
  vi.unstubAllEnvs();
});

const limitOf = async (key?: string, token?: string) => {
  const req = t.call("get", "/categories", { token });
  return Number((await (key ? req.set("x-ssr-key", key) : req)).headers["x-ratelimit-limit"]);
};

it("前台伺服器有較高額度；錯誤金鑰或帶登入資訊時不適用", async () => {
  expect(await limitOf()).toBe(300);
  expect(await limitOf(KEY)).toBe(6000);
  expect(await limitOf("x".repeat(KEY.length))).toBe(300);
  expect(await limitOf(KEY, "token")).toBe(300);
});

it("金鑰不能放寬登入次數限制", async () => {
  const ip = "10.9.9.9";
  const codes: number[] = [];
  for (let i = 0; i < 8; i++) {
    const res = await t.call("post", "/auth/login", { ip, body: { email: "nobody@example.com", password: "wrong-password-1" } }).set("x-ssr-key", KEY);
    codes.push(res.status);
  }
  expect(codes).toContain(429);
});
