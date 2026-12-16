import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config/app-config";
import { EcpayService } from "@repo/ecpay";
import { adminPasswordProblem, passwordProblem } from "@repo/db";

const prod = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://u:p@db.example.com/x",
  JWT_SECRET: "q7Wm2Zk9Lx4Vb8Nc3Rt6Yp1Hs5Dg0FjA",
  API_BASE_URL: "https://api.example.com",
  WEB_BASE_URL: "https://shop.example.com",
  SSR_API_KEY: "test-only-storefront-key-0123456789",
};
const live = { ECPAY_MERCHANT_ID: "9999999", ECPAY_HASH_KEY: "k".repeat(16), ECPAY_HASH_IV: "v".repeat(16) };

describe("正式環境設定", () => {
  it.each(["DATABASE_URL", "JWT_SECRET", "API_BASE_URL", "WEB_BASE_URL", "SSR_API_KEY"])("缺少 %s 時拒絕啟動", (key) => {
    expect(() => loadConfig({ ...prod, [key]: undefined })).toThrow(ConfigError);
  });
  it("拒絕範例 / 過短的 JWT_SECRET，且錯誤訊息不含值", () => {
    for (const bad of ["please-change-this-to-a-long-random-secret", "short"]) {
      try {
        loadConfig({ ...prod, JWT_SECRET: bad });
        expect.unreachable();
      } catch (e) {
        expect((e as Error).message).toContain("JWT_SECRET");
        expect((e as Error).message).not.toContain(bad);
      }
    }
  });
  it("拒絕 http 與 localhost 網址", () => {
    expect(() => loadConfig({ ...prod, WEB_BASE_URL: "http://shop.example.com" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...prod, API_BASE_URL: "https://localhost:4000" })).toThrow(ConfigError);
  });
  it("CORS 白名單不含 localhost", () => {
    expect(loadConfig(prod).webOrigins).toEqual(["https://shop.example.com"]);
  });
  it("缺金流金鑰時停用，而不是退回測試金鑰", () => {
    const { ecpay } = loadConfig(prod);
    expect(Object.values(ecpay).every((s) => !s.enabled)).toBe(true);
  });
  it("公開測試商店或 sandbox 模式一律停用", () => {
    expect(loadConfig({ ...prod, ...live, ECPAY_MERCHANT_ID: "2000132" }).ecpay.payment.enabled).toBe(false);
    expect(loadConfig({ ...prod, ...live, ECPAY_HASH_KEY: "5294y06JbISpM5x9" }).ecpay.payment.enabled).toBe(false);
    expect(loadConfig({ ...prod, ...live, ECPAY_MODE: "sandbox" }).ecpay.payment.enabled).toBe(false);
  });
  it("完整正式金鑰使用正式端點，且三種服務互相獨立", () => {
    const { ecpay } = loadConfig({ ...prod, ...live });
    expect(ecpay.payment).toMatchObject({ enabled: true, baseUrl: "https://payment.ecpay.com.tw" });
    expect(ecpay.logistics.enabled).toBe(false);
  });
  it("缺少寄件人資料時停用超商取貨，避免收款後無法出貨", () => {
    const logistics = { ECPAY_LOGISTICS_MERCHANT_ID: "3999999", ECPAY_LOGISTICS_HASH_KEY: "k".repeat(16), ECPAY_LOGISTICS_HASH_IV: "v".repeat(16) };
    const sender = { LOGISTICS_SENDER_NAME: "寄件人", LOGISTICS_SENDER_PHONE: "0911111111" };
    expect(loadConfig({ ...prod, ...logistics }).ecpay.logistics).toMatchObject({ enabled: false, reason: expect.stringContaining("LOGISTICS_SENDER") });
    expect(loadConfig({ ...prod, ...logistics, ...sender, LOGISTICS_SENDER_PHONE: "02-12345678" }).ecpay.logistics.enabled).toBe(false);
    expect(loadConfig({ ...prod, ...logistics, ...sender })).toMatchObject({ ecpay: { logistics: { enabled: true } }, logisticsSender: { phone: "0911111111" } });
    expect(loadConfig({ ...prod, ...sender, APP_ENV: "staging" }).logisticsSender.phone).toBe("0900000000");
  });
});

it("非正式環境不可連到正式金流；staging 可用 sandbox", () => {
  const dev = { ...prod, NODE_ENV: "development" };
  expect(loadConfig({ ...dev, ECPAY_MODE: "production", ...live }).ecpay.payment.enabled).toBe(false);
  expect(loadConfig({ ...prod, APP_ENV: "staging" }).ecpay.payment).toMatchObject({ enabled: true, mode: "sandbox" });
});

it("EcpayService 沒有預設金鑰，並拒絕非字串欄位", () => {
  expect(() => new EcpayService({} as never)).toThrow();
  const s = new EcpayService({ hashKey: "a".repeat(16), hashIV: "b".repeat(16) });
  const p: Record<string, unknown> = { A: "1" };
  p.CheckMacValue = s.generateCheckMacValue(p);
  expect(s.verifyCheckMacValue(p)).toBe(true);
  expect(s.verifyCheckMacValue({ ...p, A: "2" })).toBe(false);
  expect(s.verifyCheckMacValue({ ...p, A: ["1"] })).toBe(false);
  expect(s.verifyCheckMacValue({ A: "1" })).toBe(false);
});

it("密碼政策", () => {
  expect(adminPasswordProblem("Admin@12345")).not.toBeNull();
  expect(passwordProblem("Password123")).not.toBeNull();
  expect(passwordProblem("alice-likes-tea", "alice@example.com")).not.toBeNull();
  expect(passwordProblem("長".repeat(30))).not.toBeNull();
  expect(passwordProblem("correct horse battery")).toBeNull();
});
