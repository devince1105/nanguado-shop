import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { adminAuditLog, getDb, users } from "@repo/db";
import { count, desc, eq, sql } from "drizzle-orm";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { currentRequestId } from "../common/app-logger";
import { paging } from "../common/validation";

export type AuditEntry = Pick<typeof adminAuditLog.$inferInsert, "actorId" | "action" | "targetId" | "result" | "changes" | "ip">;

/** 管理員操作與登入紀錄。程式不提供修改內容或個別刪除的功能，只在逾保存期限後清除；不可寫入密碼、金鑰、驗證碼或客人個資 */
@Injectable()
export class AuditService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuditService.name);
  private timer?: NodeJS.Timeout;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  onModuleInit() {
    if (process.env.NODE_ENV === "test") return;
    this.timer = setInterval(() => void this.purge().catch((err) => this.logger.error("逾期紀錄清除失敗", (err as Error).stack)), 6 * 3600_000);
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** 清除逾保存期限的操作紀錄，以及已失效的登入資料。不含訂單、付款與退款紀錄 */
  async purge() {
    const db = getDb();
    const { rowCount } = await db.execute(sql`DELETE FROM admin_audit_log WHERE created_at < now() - make_interval(days => ${this.config.retention.auditLogDays})`);
    await db.execute(sql`DELETE FROM sessions WHERE expires_at < now() - interval '30 days'`);
    await db.execute(sql`DELETE FROM auth_codes WHERE expires_at < now() - interval '1 day'`);
    await db.execute(sql`DELETE FROM rate_limits WHERE reset_at < now() - interval '1 day'`);
    if (rowCount) this.logger.log(`已清除 ${rowCount} 筆逾期操作紀錄`);
  }

  async record(entry: AuditEntry): Promise<number> {
    const [row] = await getDb()
      .insert(adminAuditLog)
      .values({ ...entry, targetId: entry.targetId?.slice(0, 64), requestId: currentRequestId() })
      .returning({ id: adminAuditLog.id });
    return row.id;
  }

  /** 登入類事件：不等待寫入，避免回應時間洩漏帳號是否為管理員 */
  recordInBackground(entry: AuditEntry) {
    void this.record(entry).catch((err) => this.logger.error("安全紀錄寫入失敗", (err as Error).stack));
  }

  async finish(id: number, set: Pick<AuditEntry, "result" | "changes" | "targetId">) {
    await getDb()
      .update(adminAuditLog)
      .set({ ...set, targetId: set.targetId?.slice(0, 64) })
      .where(eq(adminAuditLog.id, id))
      .catch((err) => this.logger.error(`操作紀錄 ${id} 更新失敗`, (err as Error).stack));
  }

  async list(query: { page?: number; limit?: number }) {
    const { page, limit } = paging(query.page, query.limit, 50, 100);
    const [items, [{ total }]] = await Promise.all([
      getDb()
        .select({
          id: adminAuditLog.id,
          createdAt: adminAuditLog.createdAt,
          actorId: adminAuditLog.actorId,
          actorEmail: users.email,
          action: adminAuditLog.action,
          targetId: adminAuditLog.targetId,
          result: adminAuditLog.result,
          changes: adminAuditLog.changes,
          ip: adminAuditLog.ip,
        })
        .from(adminAuditLog)
        .leftJoin(users, eq(users.id, adminAuditLog.actorId))
        .orderBy(desc(adminAuditLog.id))
        .limit(limit)
        .offset((page - 1) * limit),
      getDb().select({ total: count() }).from(adminAuditLog),
    ]);
    return { items, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
  }
}
