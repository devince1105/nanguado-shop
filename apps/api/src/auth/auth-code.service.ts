import { Inject, Injectable } from "@nestjs/common";
import { authCodes, getDb } from "@repo/db";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { createHmac, randomInt, randomUUID, timingSafeEqual } from "crypto";
import { APP_CONFIG, type AppConfig } from "../config/app-config";

export type CodePurpose = "register" | "reset" | "mfa";
export const CODE_TTL_MINUTES = 10;
export const CODE_MAX_ATTEMPTS = 5;

/** 一次性驗證碼：安全亂數、只存 HMAC、重寄即作廢舊碼、錯誤上限、單次使用 */
@Injectable()
export class AuthCodeService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private hash(id: string, code: string) {
    return createHmac("sha256", this.config.jwtSecret).update(`code:${id}:${code}`).digest("hex");
  }

  async issue(email: string, purpose: CodePurpose): Promise<string> {
    const id = randomUUID();
    const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
    const values = {
      id,
      codeHash: this.hash(id, code),
      attempts: 0,
      expiresAt: new Date(Date.now() + CODE_TTL_MINUTES * 60_000),
      createdAt: new Date(),
    };
    await getDb()
      .insert(authCodes)
      .values({ ...values, email, purpose })
      .onConflictDoUpdate({ target: [authCodes.email, authCodes.purpose], set: values });
    return code;
  }

  /** 驗證並消耗；先原子地計入嘗試次數再比對，並行猜測也無法超過上限 */
  async consume(email: string, purpose: CodePurpose, code: string): Promise<boolean> {
    const db = getDb();
    const [row] = await db
      .update(authCodes)
      .set({ attempts: sql`${authCodes.attempts} + 1` })
      .where(
        and(
          eq(authCodes.email, email),
          eq(authCodes.purpose, purpose),
          gt(authCodes.expiresAt, sql`now()`),
          lt(authCodes.attempts, CODE_MAX_ATTEMPTS),
        ),
      )
      .returning({ id: authCodes.id, codeHash: authCodes.codeHash });
    if (!row) return false;
    if (!timingSafeEqual(Buffer.from(this.hash(row.id, code)), Buffer.from(row.codeHash))) return false;
    // 刪除成功的那一次才算數，確保單次使用
    const deleted = await db.delete(authCodes).where(eq(authCodes.id, row.id)).returning({ id: authCodes.id });
    return deleted.length === 1;
  }
}
