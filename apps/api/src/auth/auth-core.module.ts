import { Global, Module } from "@nestjs/common";
import { AdminGuard } from "./admin.guard";
import { AuditService } from "./audit.service";
import { AuthCodeService } from "./auth-code.service";
import { AuthGuard } from "./auth.guard";
import { RateLimitService } from "./rate-limit.service";
import { SessionService } from "./session.service";

const providers = [SessionService, RateLimitService, AuthCodeService, AuthGuard, AdminGuard, AuditService];

/** Session、守衛與頻率限制為全域共用，避免各模組自行實作認證 */
@Global()
@Module({ providers, exports: providers })
export class AuthCoreModule {}
