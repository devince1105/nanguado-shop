import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// 刻意不設定 incrementalCache / tagCache / queue：
// 目前所有路由都是每次請求動態 SSR（沒有 SSG / ISR），不需要共用快取。
// 少一層快取，就少一個把某位會員的頁面送給另一位會員的可能。
export default defineCloudflareConfig({});
