import { resolve } from "path";
import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

const pkg = (p: string) => resolve(__dirname, "../../packages", p, "src/index.ts");

export default defineConfig({
  plugins: [swc.vite({ module: { type: "es6" } })],
  resolve: { alias: { "@repo/db": pkg("db"), "@repo/ecpay": pkg("ecpay") } },
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/global-setup.ts"],
    setupFiles: ["test/setup.ts"],
    // 整合測試共用同一個測試資料庫
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
