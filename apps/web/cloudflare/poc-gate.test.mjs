import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPocAccess, withNoindex } from "./poc-gate.mjs";

const req = (auth) =>
  new Request("https://poc.test/", { headers: auth ? { authorization: auth } : {} });

test("未設定密鑰時一律拒絕（fail closed）", async () => {
  const res = await checkPocAccess(req("Basic " + btoa("undefined")), undefined);
  assert.equal(res.status, 503);
});

test("沒帶或帶錯帳密回 401 且 noindex", async () => {
  for (const auth of [undefined, "Basic " + btoa("a:wrong"), "Bearer x"]) {
    const res = await checkPocAccess(req(auth), "a:b");
    assert.equal(res.status, 401);
    assert.match(res.headers.get("x-robots-tag"), /noindex/);
  }
});

test("帳密正確才放行", async () => {
  assert.equal(await checkPocAccess(req("Basic " + btoa("a:b")), "a:b"), null);
});

test("放行後的回應覆寫成不可快取", () => {
  const res = withNoindex(
    new Response("x", { headers: { "Cache-Control": "public, max-age=999" } }),
  );
  assert.equal(res.headers.get("cache-control"), "private, no-store");
});
