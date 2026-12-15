import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import { getDb, rateLimits } from "@repo/db";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { createHmac } from "crypto";
import { APP_CONFIG, type AppConfig } from "../config/app-config";

export type Limit = { name: string; subject: string; max: number; windowSec: number };

/**
 * 以資料庫計數的頻率限制：跨重啟與多個執行個體一致，補足只看 IP 的記憶體限制。
 * key 為 HMAC，資料表不會存放 email 或 IP。
 */
@Injectable()
export class RateLimitService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private key(l: Pick<Limit, "name" | "subject">) {
    return createHmac("sha256", this.config.jwtSecret).update(`rl:${l.name}:${l.subject}`).digest("hex");
  }

  private tooMany(): never {
    throw new HttpException("嘗試次數過多，請稍後再試", HttpStatus.TOO_MANY_REQUESTS);
  }

  /** 計數一次；超過上限丟 429 */
  async consume(limit: Limit): Promise<void> {
    const db = getDb();
    const reset = sql`now() + make_interval(secs => ${limit.windowSec})`;
    const [row] = await db
      .insert(rateLimits)
      .values({ key: this.key(limit), count: 1, resetAt: reset as never })
      .onConflictDoUpdate({
        target: rateLimits.key,
        set: {
          count: sql`CASE WHEN ${rateLimits.resetAt} <= now() THEN 1 ELSE ${rateLimits.count} + 1 END`,
          resetAt: sql`CASE WHEN ${rateLimits.resetAt} <= now() THEN ${reset} ELSE ${rateLimits.resetAt} END`,
        },
      })
      .returning({ count: rateLimits.count });
    if (Math.random() < 0.01) await db.delete(rateLimits).where(lt(rateLimits.resetAt, sql`now() - interval '1 day'`));
    if (row.count > limit.max) this.tooMany();
  }

  /** 只檢查不計數 */
  async assertAvailable(limit: Limit): Promise<void> {
    const [row] = await getDb()
      .select({ count: rateLimits.count })
      .from(rateLimits)
      .where(and(eq(rateLimits.key, this.key(limit)), gt(rateLimits.resetAt, sql`now()`)));
    if (row && row.count >= limit.max) this.tooMany();
  }

  /** 目前視窗的計數；沒有紀錄或已過期時為 null */
  async peek(limit: Pick<Limit, "name" | "subject">): Promise<{ count: number; resetAt: Date } | null> {
    const [row] = await getDb()
      .select({ count: rateLimits.count, resetAt: rateLimits.resetAt })
      .from(rateLimits)
      .where(and(eq(rateLimits.key, this.key(limit)), gt(rateLimits.resetAt, sql`now()`)));
    return row ?? null;
  }

  async clear(limit: Pick<Limit, "name" | "subject">): Promise<void> {
    await getDb().delete(rateLimits).where(eq(rateLimits.key, this.key(limit)));
  }
}
