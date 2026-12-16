// Workers 入口：在 OpenNext 產生的 worker 外加上環境檢查與測試站存取保護。
// 用 .mjs 而非 .ts，避免 `next build`（Vercel）型別檢查時找不到 .open-next/。
import openNext from "../.open-next/worker.js";
import { createHandler } from "./handler.mjs";

export default createHandler(openNext);
