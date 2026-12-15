import { resolve } from "path";
import { defineConfig } from "@playwright/test";
import { API, newebpayEnv, SSR_API_KEY, WEB, WEB_PORT } from "./env";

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
    { command: `npx next start -p ${WEB_PORT}`, cwd: resolve(root, "apps/web"), url: `${WEB}/login`, env: { NODE_ENV: "production", SSR_API_KEY }, reuseExistingServer: false },
  ],
});
