import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { SessionService, type AuthUser } from "./session.service";

const RECENT_MFA = "recent-mfa";
const RECENT_MS = 15 * 60_000;

/** 敏感操作：15 分鐘內必須通過過兩步驟驗證 */
export const RequireRecentMfa = () => SetMetadata(RECENT_MFA, true);

export function assertRecentMfa(user: AuthUser) {
  if (!user.mfaAt || Date.now() - user.mfaAt.getTime() > RECENT_MS) {
    throw new ForbiddenException({ statusCode: 403, code: "MFA_RECENT_REQUIRED", message: "此操作需要重新輸入驗證碼" });
  }
}

/** 管理員守衛：角色以資料庫為準，且此 Session 必須已通過兩步驟驗證 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user = await this.sessions.resolve(request.headers.authorization);
    if (!user) throw new UnauthorizedException("請重新登入");
    if (user.role !== "admin") throw new ForbiddenException("需要管理員權限");
    if (!user.mfaAt) throw new ForbiddenException({ statusCode: 403, code: "MFA_REQUIRED", message: "請先完成兩步驟驗證" });
    if (this.reflector.getAllAndOverride<boolean>(RECENT_MFA, [context.getHandler(), context.getClass()])) assertRecentMfa(user);
    request.user = user;
    // 供 AuditInterceptor 辨識：凡經過此守衛的變更操作都會留下紀錄
    request.isAdminRequest = true;
    return true;
  }
}
