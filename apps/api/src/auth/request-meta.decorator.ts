import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import { resolveClientIp } from "./client-ip";

/** 取得客戶端 IP 與 User-Agent（供頻率限制與 Session 紀錄） */
export const Meta = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  const req = ctx.switchToHttp().getRequest();
  return {
    ip: resolveClientIp(req, process.env.CLIENT_IP_HEADER?.trim().toLowerCase() || null),
    userAgent: req.headers["user-agent"],
  };
});
