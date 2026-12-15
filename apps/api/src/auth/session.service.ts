import { Inject, Injectable } from "@nestjs/common";
import { getDb, sessions, users, type DbOrTx, type User } from "@repo/db";
import { and, eq, gt, isNull, lt, ne, sql } from "drizzle-orm";
import * as jwt from "jsonwebtoken";
import { APP_CONFIG, type AppConfig } from "../config/app-config";

export type AuthUser = { userId: string; email: string; role: string; sessionId: string; mfaAt: Date | null };

const ISSUER = "nanguado-shop-api";
const HOUR = 3_600_000;
/** 管理員採較短的有效期與閒置時間 */
const POLICY = {
  customer: { ttl: 7 * 24 * HOUR, idle: 7 * 24 * HOUR },
  admin: { ttl: 8 * HOUR, idle: 1 * HOUR },
};
const policyOf = (role: string) => (role === "admin" ? POLICY.admin : POLICY.customer);

/**
 * 伺服器端 Session。JWT 只是 Session ID 的簽章載體，
 * 是否有效、角色為何一律以資料庫為準，因此可以立即撤銷。
 */
@Injectable()
export class SessionService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async create(user: Pick<User, "id" | "role">, userAgent?: string, mfaAt?: Date): Promise<string> {
    const { ttl } = policyOf(user.role);
    const [row] = await getDb()
      .insert(sessions)
      .values({ userId: user.id, expiresAt: new Date(Date.now() + ttl), userAgent: userAgent?.slice(0, 255), mfaAt })
      .returning({ id: sessions.id });
    await getDb().delete(sessions).where(and(eq(sessions.userId, user.id), lt(sessions.expiresAt, sql`now() - interval '30 days'`)));
    return jwt.sign({ sid: row.id }, this.config.jwtSecret, {
      algorithm: "HS256",
      issuer: ISSUER,
      subject: user.id,
      expiresIn: Math.floor(ttl / 1000),
    });
  }

  /** 有效回傳使用者，否則 null */
  async resolve(authHeader?: string): Promise<AuthUser | null> {
    const token = authHeader?.match(/^Bearer ([\w.-]+)$/)?.[1];
    if (!token) return null;
    let claims: jwt.JwtPayload;
    try {
      claims = jwt.verify(token, this.config.jwtSecret, { algorithms: ["HS256"], issuer: ISSUER }) as jwt.JwtPayload;
    } catch {
      return null;
    }
    if (typeof claims.sid !== "string" || typeof claims.sub !== "string") return null;

    const db = getDb();
    const [row] = await db
      .select({ userId: users.id, email: users.email, role: users.role, lastUsedAt: sessions.lastUsedAt, mfaAt: sessions.mfaAt })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(
        and(
          eq(sessions.id, claims.sid),
          eq(sessions.userId, claims.sub),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, sql`now()`),
          isNull(users.disabledAt),
        ),
      );
    if (!row) return null;
    const idle = Date.now() - row.lastUsedAt.getTime();
    if (idle > policyOf(row.role).idle) return null;
    if (idle > 60_000) {
      await db.update(sessions).set({ lastUsedAt: new Date() }).where(eq(sessions.id, claims.sid));
    }
    return { userId: row.userId, email: row.email, role: row.role, sessionId: claims.sid, mfaAt: row.mfaAt };
  }

  async markMfa(sessionId: string) {
    await getDb().update(sessions).set({ mfaAt: new Date() }).where(eq(sessions.id, sessionId));
  }

  async revoke(sessionId: string, reason: string) {
    await getDb()
      .update(sessions)
      .set({ revokedAt: new Date(), revokedReason: reason })
      .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
  }

  /** 撤銷該會員所有 Session；可保留目前這一個。可傳入交易以與帳號變更一起生效 */
  async revokeAll(userId: string, reason: string, exceptSessionId?: string, db: DbOrTx = getDb()) {
    await db
      .update(sessions)
      .set({ revokedAt: new Date(), revokedReason: reason })
      .where(
        and(
          eq(sessions.userId, userId),
          isNull(sessions.revokedAt),
          exceptSessionId ? ne(sessions.id, exceptSessionId) : undefined,
        ),
      );
  }
}
