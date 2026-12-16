import { afterEach, beforeEach, expect, it, vi } from "vitest";

const KEY = "test-only-storefront-key-0123456789";
let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", "production");
  error = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const load = async (key: string, reply: Record<string, string> = {}) => {
  vi.stubEnv("SSR_API_KEY", key);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { headers: reply })));
  return import("./api");
};

it("API 接受金鑰時不記錄錯誤", async () => {
  await (await load(KEY, { "x-ssr-key": "accepted" })).getCategories();
  expect(error).not.toHaveBeenCalled();
});

it("缺少金鑰或 API 不接受時留下錯誤，不含金鑰內容，且不重複洗版", async () => {
  for (const [key, text] of [["", "未設定"], [KEY, "未被 API 接受"]]) {
    vi.resetModules();
    error.mockClear();
    const api = await load(key);
    await api.getCategories();
    await api.getCategories();
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toContain(text);
    expect(error.mock.calls[0][0]).not.toContain(KEY);
  }
});
