import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createHandler } from "./handler.mjs";

const KEY = "test-only-storefront-key-0123456789";
let seen;
const app = { fetch: async (req) => ((seen = req), new Response("page", { headers: { "Cache-Control": "public, max-age=60" } })) };
const ASSETS = { fetch: async () => new Response("js", { headers: { "Cache-Control": "public, max-age=999" } }) };
const call = (env, { auth, path = "/" } = {}) => {
  seen = undefined;
  return createHandler(app).fetch(new Request(`https://shop.test${path}`, { headers: auth ? { authorization: auth } : {} }), { ASSETS, ...env });
};
const basic = "Basic " + btoa("a:b");
const quiet = (t) => t.mock.method(console, "error", () => {});

test("正式站：公開、可收錄、不改快取標頭，並保留會員的 Authorization", async () => {
  const res = await call({ DEPLOY_STAGE: "production", SSR_API_KEY: KEY }, { auth: "Bearer member" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-robots-tag"), null);
  assert.equal(res.headers.get("cache-control"), "public, max-age=60");
  assert.equal(seen.headers.get("authorization"), "Bearer member");
});

test("測試站與未知環境：需要帳密、一律 noindex，帳密不傳給前台程式", async () => {
  for (const DEPLOY_STAGE of ["poc", "prod", "Production", "", undefined]) {
    const env = { DEPLOY_STAGE, SSR_API_KEY: KEY, POC_BASIC_AUTH: "a:b" };
    assert.equal((await call(env)).status, 401);
    assert.equal(seen, undefined);
    for (const path of ["/", "/robots.txt", "/_next/static/a.js"]) {
      const res = await call(env, { auth: basic, path });
      assert.equal(res.status, 200);
      assert.match(res.headers.get("x-robots-tag"), /noindex/);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      assert.equal(seen?.headers.get("authorization") ?? null, null);
    }
  }
});

test("缺少或過短的 SSR_API_KEY：正式站與測試站都回 503 並留下錯誤紀錄，不洩漏原因", async (t) => {
  const log = quiet(t);
  for (const DEPLOY_STAGE of ["production", "poc"]) {
    for (const SSR_API_KEY of [undefined, "", "short-key"]) {
      const res = await call({ DEPLOY_STAGE, SSR_API_KEY, POC_BASIC_AUTH: "a:b" }, { auth: basic });
      assert.equal(res.status, 503);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      assert.doesNotMatch(await res.text(), /SSR|KEY/);
      assert.equal(seen, undefined);
      assert.match(log.mock.calls.at(-1).arguments[0], /SSR_API_KEY/);
    }
  }
});

test("wrangler 設定：必要金鑰缺少時無法部署，正式站與測試站設定分開", () => {
  const raw = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const { env, workers_dev } = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ""));
  assert.deepEqual(env.production.secrets.required, ["SSR_API_KEY"]);
  assert.deepEqual(env.poc.secrets.required, ["SSR_API_KEY", "POC_BASIC_AUTH"]);
  assert.equal(env.production.vars.DEPLOY_STAGE, "production");
  assert.notEqual(env.production.name, env.poc.name);
  assert.equal(workers_dev || env.production.workers_dev || env.production.preview_urls, false);
});
