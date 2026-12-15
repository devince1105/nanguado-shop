import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { adminMfa, getDb, type User, users } from "@repo/db";
import { and, eq, isNotNull, lt, sql } from "drizzle-orm";
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "crypto";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { MailService } from "../mail/mail.service";
import { assertRecentMfa } from "./admin.guard";
import { AuditService } from "./audit.service";
import { AuthCodeService, CODE_TTL_MINUTES } from "./auth-code.service";
import type { RequestMeta } from "./auth.service";
import { RateLimitService } from "./rate-limit.service";
import { SessionService, type AuthUser } from "./session.service";
import { base32, matchStep } from "./totp";

const RECOVERY_CODES = 10;
const ISSUER = "Nanguado Shop";

/** 管理員兩步驟驗證（TOTP） */
@Injectable()
export class MfaService {
  private readonly key: Buffer;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly sessions: SessionService,
    private readonly limits: RateLimitService,
    private readonly codes: AuthCodeService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
  ) {
    this.key = Buffer.from(hkdfSync("sha256", config.jwtSecret, "", "admin-mfa-v1", 32));
  }

  private encrypt(secret: Buffer, userId: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv).setAAD(Buffer.from(userId));
    const data = Buffer.concat([cipher.update(secret), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
  }

  /** JWT_SECRET 更換後無法解密，回傳 null；此時仍可用復原碼登入並重新設定 */
  private decrypt(value: string | null | undefined, userId: string): Buffer | null {
    if (!value) return null;
    try {
      const raw = Buffer.from(value, "base64");
      const decipher = createDecipheriv("aes-256-gcm", this.key, raw.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(userId));
      decipher.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
    } catch {
      return null;
    }
  }

  /** 復原碼本身為 80 bit 亂數，不需慢速雜湊 */
  private hashRecovery(userId: string, code: string) {
    return createHash("sha256").update(`${userId}:${code}`).digest("hex");
  }

  private find(userId: string) {
    return getDb().query.adminMfa.findFirst({ where: eq(adminMfa.userId, userId) });
  }

  private notify(user: Pick<User, "email">, text: string) {
    void this.mail
      .sendMail({ to: user.email, subject: "【南瓜多 本舖】管理員帳號安全通知", html: `<p>${text}</p><p>若非本人操作，請立即變更密碼並通知其他管理員。</p>` })
      .catch(() => undefined);
  }

  private async limitAttempts(userId: string) {
    const limit = { name: "mfa-fail", subject: userId, max: 5, windowSec: 15 * 60 };
    // 先計數再比對，並行猜測也無法超過上限
    await this.limits.consume(limit);
    return limit;
  }

  async enabled(userId: string) {
    return Boolean((await this.find(userId))?.confirmedAt);
  }

  async status(user: AuthUser) {
    const row = await this.find(user.userId);
    return { enabled: Boolean(row?.confirmedAt), verified: Boolean(user.mfaAt), recoveryCodesLeft: user.mfaAt ? (row?.recoveryHashes.length ?? 0) : null };
  }

  /** 已啟用者要更換驗證器，必須先通過驗證；尚未啟用者以信箱驗證碼確認身分 */
  private async assertMayEnroll(user: AuthUser) {
    if (await this.enabled(user.userId)) assertRecentMfa(user);
  }

  async sendSetupCode(user: AuthUser) {
    await this.assertMayEnroll(user);
    await this.limits.consume({ name: "mfa-mail", subject: user.userId, max: 5, windowSec: 3600 });
    const code = await this.codes.issue(user.email, "mfa");
    const { sent } = await this.mail.sendMail({
      to: user.email,
      subject: "【南瓜多 本舖】設定兩步驟驗證",
      html: `<p>設定兩步驟驗證的驗證碼：</p><p><b style="font-size:24px">${code}</b></p><p>${CODE_TTL_MINUTES} 分鐘內有效。若非本人操作，代表有人知道您的密碼，請立即變更。</p>`,
    });
    if (!sent) throw new BadRequestException("驗證信寄送失敗，請稍後再試");
    return { success: true };
  }

  async setup(user: AuthUser, emailCode: string) {
    await this.assertMayEnroll(user);
    if (!(await this.codes.consume(user.email, "mfa", emailCode))) throw new BadRequestException("信箱驗證碼錯誤或已過期");
    const secret = randomBytes(20);
    const pendingSecret = this.encrypt(secret, user.userId);
    await getDb().insert(adminMfa).values({ userId: user.userId, pendingSecret }).onConflictDoUpdate({ target: adminMfa.userId, set: { pendingSecret } });
    const encoded = base32(secret);
    const label = encodeURIComponent(`${ISSUER}:${user.email}`);
    return { secret: encoded, uri: `otpauth://totp/${label}?secret=${encoded}&issuer=${encodeURIComponent(ISSUER)}` };
  }

  /** 以新驗證器的驗證碼確認後啟用，產生新的復原碼並登出其他裝置 */
  async confirm(user: AuthUser, code: string, meta: RequestMeta) {
    await this.assertMayEnroll(user);
    const limit = await this.limitAttempts(user.userId);
    const row = await this.find(user.userId);
    const secret = this.decrypt(row?.pendingSecret, user.userId);
    const step = secret && /^\d{6}$/.test(code) ? matchStep(secret, code) : null;
    if (!row || step === null) throw new BadRequestException("驗證碼錯誤，請確認手機時間正確後再試");

    const recoveryCodes = Array.from({ length: RECOVERY_CODES }, () => base32(randomBytes(10)).match(/.{4}/g)!.join("-"));
    const updated = await getDb().transaction(async (tx) => {
      const done = await tx
        .update(adminMfa)
        .set({
          secret: row.pendingSecret,
          pendingSecret: null,
          confirmedAt: new Date(),
          lastStep: step,
          recoveryHashes: recoveryCodes.map((c) => this.hashRecovery(user.userId, c.replaceAll("-", ""))),
        })
        .where(and(eq(adminMfa.userId, user.userId), eq(adminMfa.pendingSecret, row.pendingSecret!)))
        .returning({ id: adminMfa.userId });
      if (done.length) await this.sessions.revokeAll(user.userId, "mfa_enrolled", undefined, tx);
      return done.length;
    });
    if (!updated) throw new BadRequestException("設定已過期，請重新開始");
    await this.limits.clear(limit);
    await this.audit.record({ actorId: user.userId, action: "auth.mfa_enabled", result: "success", ip: meta.ip });
    this.notify(user, "您的帳號已設定新的兩步驟驗證。");
    return { token: await this.elevate(user, meta), recoveryCodes };
  }

  /** 驗證 TOTP 或復原碼。首次通過時換發新的 Session；之後（敏感操作）只更新驗證時間 */
  async verify(user: AuthUser, input: string, meta: RequestMeta) {
    const limit = await this.limitAttempts(user.userId);
    const code = input.replace(/[\s-]/g, "").toUpperCase();
    const method = /^\d{6}$/.test(code) ? ((await this.useTotp(user.userId, code)) ? "totp" : null) : (await this.useRecovery(user.userId, code)) ? "recovery" : null;
    if (!method) {
      this.audit.recordInBackground({ actorId: user.userId, action: "auth.mfa", result: "failed", ip: meta.ip });
      throw new BadRequestException("驗證碼錯誤或已使用過");
    }
    await this.limits.clear(limit);
    await this.audit.record({ actorId: user.userId, action: "auth.mfa", result: "success", changes: { method }, ip: meta.ip });
    if (method === "recovery") this.notify(user, "有人使用復原碼登入您的管理員帳號，該復原碼已失效。");
    if (user.mfaAt) {
      await this.sessions.markMfa(user.sessionId);
      return { token: null };
    }
    const token = await this.elevate(user, meta);
    await this.sessions.revoke(user.sessionId, "mfa_elevated");
    return { token };
  }

  private elevate(user: AuthUser, meta: RequestMeta) {
    return this.sessions.create({ id: user.userId, role: user.role }, meta.userAgent, new Date());
  }

  private async useTotp(userId: string, code: string) {
    const row = await this.find(userId);
    const secret = row?.confirmedAt ? this.decrypt(row.secret, userId) : null;
    const step = secret && matchStep(secret, code);
    if (!step) return false;
    const used = await getDb()
      .update(adminMfa)
      .set({ lastStep: step })
      .where(and(eq(adminMfa.userId, userId), lt(adminMfa.lastStep, step)))
      .returning({ id: adminMfa.userId });
    return used.length === 1;
  }

  private async useRecovery(userId: string, code: string) {
    const hash = this.hashRecovery(userId, code);
    const used = await getDb()
      .update(adminMfa)
      .set({ recoveryHashes: sql`array_remove(${adminMfa.recoveryHashes}, ${hash})` })
      .where(and(eq(adminMfa.userId, userId), isNotNull(adminMfa.confirmedAt), sql`${hash} = ANY(${adminMfa.recoveryHashes})`))
      .returning({ id: adminMfa.userId });
    return used.length === 1;
  }

  /** 手機與復原碼都遺失時，由另一位管理員或主機指令重設；本人須重新以信箱驗證並設定 */
  async reset(targetUserId: string) {
    const target = await getDb().query.users.findFirst({ where: eq(users.id, targetUserId) });
    if (!target || target.role !== "admin") throw new BadRequestException("找不到此管理員");
    await getDb().transaction(async (tx) => {
      await tx.delete(adminMfa).where(eq(adminMfa.userId, targetUserId));
      await this.sessions.revokeAll(targetUserId, "mfa_reset", undefined, tx);
    });
    this.notify(target, "您的兩步驟驗證已被重設，下次登入時需要重新設定。");
    return { success: true };
  }
}
