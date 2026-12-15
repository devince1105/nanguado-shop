import { Body, type CanActivate, Controller, type ExecutionContext, ForbiddenException, Get, HttpCode, Injectable, Post, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { IsString, Matches, MaxLength } from "class-validator";
import { AuthGuard } from "./auth.guard";
import type { RequestMeta } from "./auth.service";
import { CurrentUser } from "./current-user.decorator";
import { MfaService } from "./mfa.service";
import { Meta } from "./request-meta.decorator";
import type { AuthUser } from "./session.service";

class SixDigitsDto {
  @Matches(/^\d{6}$/, { message: "驗證碼為 6 位數字" })
  code!: string;
}
class MfaCodeDto {
  @IsString()
  @MaxLength(30)
  code!: string;
}

/** 已登入但可能尚未通過兩步驟驗證的管理員 */
@Injectable()
export class AdminRoleGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    if (context.switchToHttp().getRequest().user?.role !== "admin") throw new ForbiddenException("需要管理員權限");
    return true;
  }
}

@ApiTags("Auth - MFA")
@ApiBearerAuth()
@Controller("auth/mfa")
@UseGuards(AuthGuard, AdminRoleGuard)
@Throttle({ default: { limit: 20, ttl: 60000 } })
export class MfaController {
  constructor(private readonly mfa: MfaService) {}

  @Get()
  status(@CurrentUser() user: AuthUser) {
    return this.mfa.status(user);
  }

  @Post("setup-code")
  @HttpCode(200)
  setupCode(@CurrentUser() user: AuthUser) {
    return this.mfa.sendSetupCode(user);
  }

  @Post("setup")
  @HttpCode(200)
  setup(@CurrentUser() user: AuthUser, @Body() body: SixDigitsDto) {
    return this.mfa.setup(user, body.code);
  }

  @Post("confirm")
  @HttpCode(200)
  confirm(@CurrentUser() user: AuthUser, @Body() body: SixDigitsDto, @Meta() meta: RequestMeta) {
    return this.mfa.confirm(user, body.code, meta);
  }

  @Post("verify")
  @HttpCode(200)
  verify(@CurrentUser() user: AuthUser, @Body() body: MfaCodeDto, @Meta() meta: RequestMeta) {
    return this.mfa.verify(user, body.code, meta);
  }
}
