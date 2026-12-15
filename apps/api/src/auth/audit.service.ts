import { Injectable, Logger } from "@nestjs/common";
import { adminAuditLog, getDb, users } from "@repo/db";
import { count, desc, eq } from "drizzle-orm";
import { currentRequestId } from "../common/app-logger";
import { paging } from "../common/validation";

export type AuditEntry = Pick<typeof adminAuditLog.$inferInsert, "actorId" | "action" | "targetId" | "result" | "changes" | "ip">;

/** 管理員操作與登入紀錄。程式不提供修改內容或刪除的功能；不可寫入密碼、金鑰、驗證碼或客人個資 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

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
