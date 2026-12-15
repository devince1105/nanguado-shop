import { categories, closeDb, getDb, products, users } from "@repo/db";
import { hashSync } from "bcryptjs";
import { sql } from "drizzle-orm";
import { runMigrations } from "../packages/db/src/migrate";
import { ADMIN, assertLocalDatabase, BUYER, DATABASE_URL, MEMBER, NEW_ADMIN, PASSWORD } from "./env";

async function main() {
  assertLocalDatabase();
  process.env.DATABASE_URL = DATABASE_URL;
  const db = getDb();
  await db.execute(sql`DROP SCHEMA public CASCADE`);
  await db.execute(sql`CREATE SCHEMA public`);
  await runMigrations(DATABASE_URL, () => undefined);
  const passwordHash = hashSync(PASSWORD, 10);
  await db.insert(users).values([
    { email: BUYER, passwordHash, name: "測試買家", phone: "0912345678", isEmailVerified: true },
    { email: ADMIN, passwordHash, name: "測試管理員", role: "admin", isEmailVerified: true },
    { email: NEW_ADMIN, passwordHash, name: "尚未設定驗證", role: "admin", isEmailVerified: true },
    { email: MEMBER, passwordHash, name: "測試會員", isEmailVerified: true },
  ]);
  const [category] = await db.insert(categories).values({ name: "測試分類", slug: "e2e" }).returning();
  await db.insert(products).values([
    { name: "測試帆布袋", slug: "e2e-bag", price: 1200, stock: 5, categoryId: category.id },
    { name: "測試馬克杯", slug: "e2e-mug", price: 300, stock: 5, categoryId: category.id },
    { name: "測試明信片", slug: "e2e-card", price: 50, stock: 5, categoryId: category.id },
  ]);
  await closeDb();
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
