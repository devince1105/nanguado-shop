// Workers 入口：在 OpenNext 產生的 worker 外加一層 PoC 存取保護。
// 用 .mjs 而非 .ts，避免 `next build`（Vercel）型別檢查時找不到 .open-next/。
import openNext from "../.open-next/worker.js";
import { checkPocAccess, withNoindex } from "./poc-gate.mjs";

const worker = {
  async fetch(request, env, ctx) {
    if (env.DEPLOY_STAGE === "local" || env.DEPLOY_STAGE === "production") return openNext.fetch(request, env, ctx);

    const denied = await checkPocAccess(request, env.POC_BASIC_AUTH);
    if (denied) return denied;

    // run_worker_first 會讓靜態檔也進到這裡，OpenNext 不處理，需自行轉給 ASSETS
    if (new URL(request.url).pathname.startsWith("/_next/static/")) {
      return withNoindex(await env.ASSETS.fetch(request));
    }

    // 測試站帳密不往 Next.js 傳
    const headers = new Headers(request.headers);
    headers.delete("authorization");
    const res = await openNext.fetch(new Request(request, { headers }), env, ctx);
    return withNoindex(res);
  },
};

export default worker;
