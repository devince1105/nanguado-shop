import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from "@nestjs/common";
import { SessionService } from "./session.service";

/** 管理員守衛：角色以資料庫為準 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user = await this.sessions.resolve(request.headers.authorization);
    if (!user) throw new UnauthorizedException("請重新登入");
    if (user.role !== "admin") throw new ForbiddenException("需要管理員權限");
    request.user = user;
    return true;
  }
}
