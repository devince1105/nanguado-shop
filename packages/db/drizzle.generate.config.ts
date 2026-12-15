import { defineConfig } from "drizzle-kit";
// 只用於離線產生 SQL，不連線任何資料庫
export default defineConfig({ schema: "./src/schema.ts", out: "./.drizzle-tmp", dialect: "postgresql" });
