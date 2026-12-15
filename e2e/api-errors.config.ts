import { resolve } from "path";
import { defineConfig } from "@playwright/test";
import { API, SSR_API_KEY, WEB, WEB_PORT } from "./env";

/** API 故障、限流與轉址時的前台行為；以假 API 取代真正的 API */
export default defineConfig({
  testDir: "api-errors",
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: { baseURL: WEB, channel: "chrome", locale: "zh-TW", trace: "off" },
  webServer: [
    { command: "node api-errors/stub-api.mjs", cwd: __dirname, url: `${API}/seen`, reuseExistingServer: false },
    { command: `npx next start -p ${WEB_PORT}`, cwd: resolve(__dirname, "../apps/web"), url: `${WEB}/login`, env: { NODE_ENV: "production", SSR_API_KEY }, reuseExistingServer: false },
  ],
});
