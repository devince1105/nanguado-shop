import { resolve } from "path";
import { defineConfig } from "@playwright/test";
import { API, apiEnv, newebpayEnv } from "./env";

/**
 * 對已部署的 Workers 測試站驗收（不在 CI 執行），步驟見 docs/cloudflare/08-live-acceptance.md。
 * 頁面與標頭來自真實 Workers；瀏覽器呼叫的 API 全部改送本機，不會寫入任何線上環境。
 */
const { LIVE_URL, LIVE_AUTH, LIVE_PROVIDER } = process.env;
if (!LIVE_URL?.startsWith("https://") || !LIVE_AUTH?.includes(":")) throw new Error("請設定 LIVE_URL 與 LIVE_AUTH（帳號:密碼）");
const [username, ...rest] = LIVE_AUTH.split(":");

export default defineConfig({
  testDir: "live",
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: "list",
  use: { baseURL: LIVE_URL, httpCredentials: { username, password: rest.join(":"), origin: LIVE_URL, send: "always" }, channel: "chrome", locale: "zh-TW", trace: "off" },
  webServer: {
    command: `node --require ${resolve(__dirname, "block-network.cjs")} dist/main.js`,
    cwd: resolve(__dirname, "../apps/api"),
    url: `${API}/api/v1/payments/options`,
    env: { ...(LIVE_PROVIDER === "ecpay" ? apiEnv : newebpayEnv), WEB_BASE_URL: LIVE_URL },
    reuseExistingServer: false,
  },
});
