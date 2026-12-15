import { resolve } from "path";
import { SSR_API_KEY, WEB } from "./env";

const cwd = resolve(__dirname, "../apps/web");
const shared = { cwd, url: `${WEB}/login`, reuseExistingServer: false, timeout: 90_000 };

/** E2E_RUNTIME=workers 時，以 Cloudflare Workers 執行環境跑同一套測試（需先執行 cf:build） */
export const webServer =
  process.env.E2E_RUNTIME === "workers"
    ? {
        ...shared,
        command: `npx wrangler dev --port 3000 --var SSR_API_KEY:${SSR_API_KEY}`,
        env: { WRANGLER_SEND_METRICS: "false" },
      }
    : { ...shared, command: "npx next start -p 3000", env: { NODE_ENV: "production", SSR_API_KEY } };
