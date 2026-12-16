import { checkPocAccess, withNoindex } from "./poc-gate.mjs";

/**
 * 依 DEPLOY_STAGE 分流：
 * - production：對外公開，不加帳密與 noindex
 * - local：本機預覽
 * - 其他值或未設定：視為測試站，一律要求帳密並加上 noindex（fail closed）
 */
export function createHandler(app) {
  return {
    async fetch(request, env, ctx) {
      const { DEPLOY_STAGE: stage } = env;
      if (stage === "local") return app.fetch(request, env, ctx);

      if (stage !== "production") {
        const denied = await checkPocAccess(request, env.POC_BASIC_AUTH);
        if (denied) return denied;
      }
      // 缺少金鑰時 API 只會悄悄改用較低的額度；寧可明確失敗，部署後立刻就會發現
      if (!(env.SSR_API_KEY?.length >= 32)) {
        console.error(`SSR_API_KEY 未設定或少於 32 字元，拒絕服務。請執行 wrangler secret put SSR_API_KEY --env ${stage}`);
        return withNoindex(new Response("Service is not configured", { status: 503 }));
      }
      if (stage === "production") return app.fetch(request, env, ctx);

      // run_worker_first 會讓靜態檔也進到這裡，OpenNext 不處理，需自行轉給 ASSETS
      if (new URL(request.url).pathname.startsWith("/_next/static/")) {
        return withNoindex(await env.ASSETS.fetch(request));
      }
      // 測試站帳密不往 Next.js 傳
      const headers = new Headers(request.headers);
      headers.delete("authorization");
      return withNoindex(await app.fetch(new Request(request, { headers }), env, ctx));
    },
  };
}
