import { resolve } from "path";
import type { PlaywrightTestConfig } from "@playwright/test";
import { SSR_API_KEY, WEB, WEB_PORT } from "./env";

const cwd = resolve(__dirname, "../apps/web");
const shared = { cwd, url: `${WEB}/login`, reuseExistingServer: false, timeout: 90_000 };

type Server = Exclude<NonNullable<PlaywrightTestConfig["webServer"]>, readonly unknown[]>;

/** E2E_RUNTIME=workers 時，以 Cloudflare Workers 執行環境跑同一套測試（需先執行 cf:build） */
export const webServer: Server =
  process.env.E2E_RUNTIME === "workers"
    ? {
        ...shared,
        command: `npx wrangler dev --port ${WEB_PORT} --var SSR_API_KEY:${SSR_API_KEY}`,
        env: { WRANGLER_SEND_METRICS: "false" },
      }
    : { ...shared, command: `npx next start -p ${WEB_PORT}`, env: { NODE_ENV: "production", SSR_API_KEY } };
