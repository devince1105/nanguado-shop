import { resolve } from "path";
import * as dotenv from "dotenv";

dotenv.config({ path: resolve(__dirname, "../../../.env") });

import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { getDb, users } from "@repo/db";
import { eq } from "drizzle-orm";
import { AppModule } from "./app.module";
import { AuditService } from "./auth/audit.service";
import { AuthCodeService } from "./auth/auth-code.service";
import { MfaService } from "./auth/mfa.service";
import { redact } from "./common/redact";

/**
 * 最後手段的復原工具，只有能存取主機環境變數的人可以執行：
 *   pnpm --filter @repo/api admin:mfa reset <email>   清除兩步驟驗證，下次登入重新設定
 *   pnpm --filter @repo/api admin:mfa code <email>    寄信服務故障時，直接取得設定用驗證碼
 */
async function main() {
  const [command, rawEmail] = process.argv.slice(2);
  const email = rawEmail?.toLowerCase().trim();
  if (!["reset", "code"].includes(command) || !email) throw new Error("用法：admin:mfa <reset|code> <email>");
  const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  try {
    const user = await getDb().query.users.findFirst({ where: eq(users.email, email) });
    if (user?.role !== "admin") throw new Error("找不到此管理員");
    await app.get(AuditService).record({ actorId: null, action: `cli.mfa_${command}`, targetId: user.id, result: "success" });
    if (command === "reset") {
      await app.get(MfaService).reset(user.id);
      console.log("✅ 已清除兩步驟驗證並登出所有裝置");
    } else {
      console.log(`設定用驗證碼（10 分鐘內有效）：${await app.get(AuthCodeService).issue(email, "mfa")}`);
    }
  } finally {
    await app.close();
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error("❌", redact((err as Error).message));
    process.exit(1);
  },
);
