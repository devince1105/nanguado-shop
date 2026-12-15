import { resolve } from "path";
import * as dotenv from "dotenv";

dotenv.config({ path: resolve(__dirname, "../../../.env") });

import * as bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "./index";
import { users } from "./schema";
import { adminPasswordProblem } from "./password-policy";

// 一律由外部設定提供，任何環境都沒有預設值
const email = process.env.ADMIN_EMAIL?.toLowerCase().trim();
const password = process.env.ADMIN_PASSWORD;

async function main() {
  if (!email || !password) {
    throw new Error("必須設定 ADMIN_EMAIL 與 ADMIN_PASSWORD（沒有預設值）");
  }
  const problem = adminPasswordProblem(password, email);
  if (problem) throw new Error(`ADMIN_PASSWORD 不符合安全要求：${problem}`);

  const db = getDb();
  const passwordHash = await bcrypt.hash(password, 12);
  const existing = await db.query.users.findFirst({ where: eq(users.email, email) });
  if (existing) {
    await db
      .update(users)
      .set({ role: "admin", passwordHash, isEmailVerified: true })
      .where(eq(users.id, existing.id));
    console.log("✅ 既有帳號已設為管理員，密碼已重設");
  } else {
    await db.insert(users).values({ email, passwordHash, name: "管理員", role: "admin", isEmailVerified: true });
    console.log("✅ 已建立管理員帳號");
  }
}

main()
  .then(async () => {
    await closeDb();
    process.exit(0);
  })
  .catch((err) => {
    console.error("❌ 建立管理員失敗：", (err as Error).message);
    process.exit(1);
  });
