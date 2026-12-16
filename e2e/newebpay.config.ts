import { resolve } from "path";
import { defineConfig } from "@playwright/test";
import { API, newebpayEnv, WEB } from "./env";
import { webServer } from "./web-server";

const root = resolve(__dirname, "..");

export default defineConfig({
  testDir: "newebpay",
  // 測試共用同一個資料庫與購物流程，依序執行
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: "list",
  use: { baseURL: WEB, channel: "chrome", locale: "zh-TW", trace: "off" },
  webServer: [
    { command: `node --require ${resolve(__dirname, "block-network.cjs")} dist/main.js`, cwd: resolve(root, "apps/api"), url: `${API}/api/v1/payments/options`, env: newebpayEnv, reuseExistingServer: false },
    webServer,
  ],
});
