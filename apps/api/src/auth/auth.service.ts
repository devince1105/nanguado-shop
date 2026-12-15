import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { adminPasswordProblem, getDb, passwordProblem, users, type User } from "@repo/db";
import { eq } from "drizzle-orm";
import * as bcrypt from "bcryptjs";
import { randomBytes } from "crypto";
import { OAuth2Client } from "google-auth-library";
import { CartService } from "../cart/cart.service";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { MailService } from "../mail/mail.service";
import { assertRecentMfa } from "./admin.guard";
import { AuditService } from "./audit.service";
import { AuthCodeService, CODE_TTL_MINUTES } from "./auth-code.service";
import { ipBucket } from "./client-ip";
import type { ChangePasswordDto, GoogleLoginDto, ResetPasswordDto, UpdateProfileDto } from "./dto/auth-others.dto";
import type { LoginDto } from "./dto/login.dto";
import type { RegisterDto } from "./dto/register.dto";
import { MfaService } from "./mfa.service";
import { RateLimitService } from "./rate-limit.service";
import { SessionService, type AuthUser } from "./session.service";

export type RequestMeta = { ip: string; userAgent?: string };

const BCRYPT_COST = 12;
const MINUTE = 60;
/** 帳號不存在時也執行等量運算，避免以回應時間判斷帳號是否存在 */
const DUMMY_HASH = bcrypt.hashSync(randomBytes(16).toString("hex"), BCRYPT_COST);
const CODE_SENT = "若此 Email 可使用，驗證碼已寄出，請查收信箱";
const BAD_CODE = "驗證碼錯誤或已過期，請重新取得";

const normalizeEmail = (email: string) => email.toLowerCase().trim();
const publicUser = (u: User) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  phone: u.phone,
  address: u.address,
  role: u.role,
});

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly cartService: CartService,
    private readonly mailService: MailService,
    private readonly sessions: SessionService,
    private readonly limits: RateLimitService,
    private readonly codes: AuthCodeService,
    private readonly audit: AuditService,
    private readonly mfa: MfaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private async startSession(user: User, cartSessionId: string | undefined, meta: RequestMeta) {
    if (cartSessionId) {
      await this.cartService
        .mergeCart(cartSessionId, user.id)
        .catch((err) => this.logger.error("合併購物車失敗", (err as Error).stack));
    }
    this.auditAdmin(user, "auth.login", "success", meta);
    return { token: await this.sessions.create(user, meta.userAgent), user: publicUser(user) };
  }

  private auditAdmin(user: Pick<User, "id" | "role"> | undefined, action: string, result: "success" | "failed", meta?: RequestMeta) {
    if (user?.role === "admin") this.audit.recordInBackground({ actorId: user.id, action, result, ip: meta?.ip });
  }

  private assertPassword(password: string, email: string, role = "customer") {
    const problem = role === "admin" ? adminPasswordProblem(password, email) : passwordProblem(password, email);
    if (problem) throw new BadRequestException(`密碼不符合安全要求：${problem}`);
  }

  /** 寄送驗證碼的帳號與全域限制；不論帳號是否存在都相同計數，因此不會洩漏帳號狀態 */
  private async limitCodeSending(email: string, purpose: string) {
    await this.limits.consume({ name: `code-${purpose}-hour`, subject: email, max: 5, windowSec: 60 * MINUTE });
    await this.limits.consume({ name: "code-day", subject: email, max: 15, windowSec: 24 * 60 * MINUTE });
    await this.limits.consume({
      name: "code-global-hour",
      subject: "all",
      max: Number(process.env.AUTH_CODE_GLOBAL_HOURLY_LIMIT) || 500,
      windowSec: 60 * MINUTE,
    });
  }

  private sendInBackground(to: string, subject: string, title: string, body: string) {
    void this.mailService
      .sendMail({
        to,
        subject,
        html: `<div style="font-family:sans-serif;padding:20px;max-width:600px;border:1px solid #eee;border-radius:8px;">
          <h2 style="color:#ea580c;border-bottom:2px solid #ea580c;padding-bottom:10px;">🎃 ${title}</h2>${body}
          <p style="color:#999;font-size:12px;text-align:center;">南瓜多 本舖 團隊 敬上</p></div>`,
      })
      .catch((err) => this.logger.error("驗證信寄送失敗", (err as Error).stack));
  }

  private codeHtml(code: string, note: string) {
    return `<div style="background-color:#fff7ed;border:1px dashed #fdba74;padding:15px;text-align:center;margin:20px 0;">
      <span style="font-size:24px;font-weight:bold;letter-spacing:4px;color:#c2410c;">${code}</span></div>
      <p style="color:#666;font-size:14px;">驗證碼 ${CODE_TTL_MINUTES} 分鐘內有效，重新寄送後舊碼即失效。${note}請勿將驗證碼告訴任何人。</p>`;
  }

  async sendVerificationCode(rawEmail: string) {
    const email = normalizeEmail(rawEmail);
    await this.limitCodeSending(email, "register");
    const existing = await getDb().query.users.findFirst({ where: eq(users.email, email), columns: { id: true } });
    const code = await this.codes.issue(email, "register");
    if (existing) {
      // 對外回應一致；只有信箱擁有者會知道帳號已存在
      this.sendInBackground(
        email,
        "【南瓜多 本舖】您已經是會員",
        "您已經是會員",
        "<p>有人以此 Email 申請註冊，但此信箱已有帳號。您可以直接登入，或使用「忘記密碼」重設。若非本人操作請忽略。</p>",
      );
    } else {
      this.sendInBackground(email, "【南瓜多 本舖】會員註冊驗證信", "會員註冊", this.codeHtml(code, "若非本人操作請忽略。"));
    }
    return { success: true, message: CODE_SENT };
  }

  async register(dto: RegisterDto, meta: RequestMeta) {
    const email = normalizeEmail(dto.email);
    this.assertPassword(dto.password, email);
    if (!(await this.codes.consume(email, "register", dto.code))) throw new BadRequestException(BAD_CODE);

    const [user] = await getDb()
      .insert(users)
      .values({
        email,
        passwordHash: await bcrypt.hash(dto.password, BCRYPT_COST),
        name: dto.name.trim(),
        phone: dto.phone?.trim() || null,
        address: dto.address?.trim() || null,
        isEmailVerified: true,
      })
      .onConflictDoNothing({ target: users.email })
      .returning();
    if (!user) throw new BadRequestException(BAD_CODE);
    return this.startSession(user, dto.sessionId, meta);
  }

  async sendPasswordResetCode(rawEmail: string) {
    const email = normalizeEmail(rawEmail);
    await this.limitCodeSending(email, "reset");
    const user = await getDb().query.users.findFirst({ where: eq(users.email, email) });
    const code = await this.codes.issue(email, "reset");
    if (user && !user.disabledAt) {
      this.sendInBackground(
        email,
        "【南瓜多 本舖】密碼重設驗證碼",
        "密碼重設",
        this.codeHtml(code, "若您並未申請，請忽略此信，密碼不會變更。"),
      );
    }
    return { success: true, message: CODE_SENT };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const email = normalizeEmail(dto.email);
    // 先以一般標準檢查（不透露是否為管理員），通過驗證碼後再套用管理員標準
    this.assertPassword(dto.newPassword, email);
    if (!(await this.codes.consume(email, "reset", dto.code))) throw new BadRequestException(BAD_CODE);
    const user = await getDb().query.users.findFirst({ where: eq(users.email, email) });
    if (!user || user.disabledAt) throw new BadRequestException(BAD_CODE);
    this.assertPassword(dto.newPassword, email, user.role);

    const passwordHash = await bcrypt.hash(dto.newPassword, BCRYPT_COST);
    await getDb().transaction(async (tx) => {
      await tx.update(users).set({ passwordHash, isEmailVerified: true }).where(eq(users.id, user.id));
      await this.sessions.revokeAll(user.id, "password_reset", undefined, tx);
    });
    this.auditAdmin(user, "auth.password_reset", "success");
    this.notifyPasswordChanged(email);
    return { success: true, message: "密碼已重設，請以新密碼登入" };
  }

  private notifyPasswordChanged(email: string) {
    this.sendInBackground(
      email,
      "【南瓜多 本舖】您的密碼已變更",
      "密碼已變更",
      "<p>您的帳號密碼剛剛已變更，其他裝置已登出。若非本人操作，請立即使用「忘記密碼」重設並聯絡客服。</p>",
    );
  }

  async login(dto: LoginDto, meta: RequestMeta) {
    const email = normalizeEmail(dto.email);
    const byAccountIp = { name: "login-fail-ip", subject: `${email}|${ipBucket(meta.ip)}`, max: 5, windowSec: 15 * MINUTE };
    const byAccount = { name: "login-fail", subject: email, max: 50, windowSec: 60 * MINUTE };
    await this.limits.assertAvailable(byAccountIp);
    await this.limits.assertAvailable(byAccount);

    const user = await getDb().query.users.findFirst({ where: eq(users.email, email) });
    const matches = await bcrypt.compare(dto.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !matches || user.disabledAt) {
      this.auditAdmin(user, "auth.login", "failed", meta);
      await Promise.allSettled([this.limits.consume(byAccountIp), this.limits.consume(byAccount)]);
      throw new UnauthorizedException("電子郵件或密碼錯誤");
    }
    await this.limits.clear(byAccountIp);
    return this.startSession(user, dto.sessionId, meta);
  }

  /** Google 第三方登入：驗證 ID Token，找不到會員則建立 */
  async googleLogin(dto: GoogleLoginDto, meta: RequestMeta) {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) throw new ServiceUnavailableException("Google 登入目前無法使用");
    const payload = await this.verifyGoogleToken(dto.credential, clientId);
    const email = payload?.email && normalizeEmail(payload.email);
    if (!email || !payload?.email_verified) throw new UnauthorizedException("Google 驗證失敗");

    const db = getDb();
    await db
      .insert(users)
      .values({
        email,
        name: (payload.name ?? email.split("@")[0]).slice(0, 120),
        // 無密碼帳號：以隨機值占位，使用者可透過「忘記密碼」自行設定
        passwordHash: await bcrypt.hash(randomBytes(32).toString("hex"), BCRYPT_COST),
        role: "customer",
        isEmailVerified: true,
      })
      .onConflictDoNothing({ target: users.email });
    const user = await db.query.users.findFirst({ where: eq(users.email, email) });
    if (!user || user.disabledAt) throw new UnauthorizedException("Google 驗證失敗");
    if (!user.isEmailVerified) await db.update(users).set({ isEmailVerified: true }).where(eq(users.id, user.id));
    return this.startSession(user, dto.sessionId, meta);
  }

  /** 獨立方法以便測試替換 */
  async verifyGoogleToken(credential: string, clientId: string) {
    try {
      const ticket = await new OAuth2Client(clientId).verifyIdToken({ idToken: credential, audience: clientId });
      return ticket.getPayload();
    } catch {
      throw new UnauthorizedException("Google 驗證失敗");
    }
  }

  async logout(user: AuthUser) {
    await this.sessions.revoke(user.sessionId, "logout");
    return { success: true };
  }

  async logoutAll(user: AuthUser) {
    await this.sessions.revokeAll(user.userId, "logout_all");
    return { success: true };
  }

  async getMe(userId: string) {
    const user = await getDb().query.users.findFirst({ where: eq(users.id, userId) });
    if (!user) throw new UnauthorizedException("請重新登入");
    return publicUser(user);
  }

  async changePassword(current: AuthUser, dto: ChangePasswordDto) {
    if (current.role === "admin" && (await this.mfa.enabled(current.userId))) assertRecentMfa(current);
    const limit = { name: "change-password-fail", subject: current.userId, max: 5, windowSec: 15 * MINUTE };
    await this.limits.assertAvailable(limit);
    const user = await getDb().query.users.findFirst({ where: eq(users.id, current.userId) });
    if (!user) throw new UnauthorizedException("請重新登入");
    if (!(await bcrypt.compare(dto.oldPassword, user.passwordHash))) {
      await this.limits.consume(limit);
      throw new BadRequestException("目前的密碼不正確");
    }
    if (dto.oldPassword === dto.newPassword) throw new BadRequestException("新密碼不可與目前密碼相同");
    this.assertPassword(dto.newPassword, user.email, user.role);

    const passwordHash = await bcrypt.hash(dto.newPassword, BCRYPT_COST);
    await getDb().transaction(async (tx) => {
      await tx.update(users).set({ passwordHash }).where(eq(users.id, user.id));
      await this.sessions.revokeAll(user.id, "password_change", current.sessionId, tx);
    });
    this.auditAdmin(user, "auth.password_change", "success");
    this.notifyPasswordChanged(user.email);
    return { success: true };
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    const [updated] = await getDb()
      .update(users)
      .set({ name: dto.name.trim(), phone: dto.phone?.trim() || null, address: dto.address?.trim() || null })
      .where(eq(users.id, userId))
      .returning();
    if (!updated) throw new UnauthorizedException("請重新登入");
    return publicUser(updated);
  }
}
